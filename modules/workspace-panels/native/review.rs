use super::*;
use std::collections::HashSet;
use std::path::Component;

#[derive(Clone, Copy)]
enum Line {
  Group(&'static str),
  File(&'static str, usize),
  Hunk(&'static str, usize, usize),
  Change(&'static str, usize, usize, Cell, Cell),
}
#[derive(Clone, Copy, Debug, PartialEq)]
struct Cell {
  index: usize,
  number: usize,
}
const EMPTY: Cell = Cell { index: usize::MAX, number: 0 };
const GROUPS: [&str; 5] = ["last", "unstaged", "staged", "untracked", "chat"];
const REVIEW_PROMPT: &str = concat!(
  "Review the current workspace changes. Focus on correctness, regressions, and user-visible issues. ",
  "Do not expose hidden reasoning; summarize only actionable findings.",
);
#[derive(Default)]
pub struct Review {
  data: Value,
  sequence: u64,
  split: bool,
  folded: HashSet<(&'static str, usize)>,
  rows: Vec<Line>,
  waiting: bool,
  applying: bool,
  confirm: Option<Value>,
  scroll: UniformListScrollHandle,
}
fn change_rows(lines: &[Value], mut old: usize, mut new: usize, split: bool) -> Vec<(Cell, Cell)> {
  let mut rows = vec![];
  let mut i = 0;
  while i < lines.len() {
    match lines[i]["type"].text() {
      "del" | "add" => {
        let mut left = vec![];
        let mut right = vec![];
        while i < lines.len() && matches!(lines[i]["type"].text(), "del" | "add") {
          let delete = lines[i]["type"] == "del";
          let cell = Cell { index: i, number: if delete { old } else { new } };
          if delete {
            old += 1;
            left.push(cell);
          } else {
            new += 1;
            right.push(cell);
          }
          if !split {
            rows.push(if delete { (cell, EMPTY) } else { (EMPTY, cell) });
          }
          i += 1;
        }
        if split {
          left.resize(left.len().max(right.len()), EMPTY);
          right.resize(left.len(), EMPTY);
          rows.extend(left.into_iter().zip(right));
        }
      }
      _ => {
        rows.push((Cell { index: i, number: old }, Cell { index: i, number: new }));
        if lines[i]["type"] != "meta" {
          old += 1;
          new += 1;
        }
        i += 1;
      }
    }
  }
  rows
}

impl Review {
  fn rebuild(&mut self) {
    self.rows.clear();
    for group in GROUPS {
      let files = self.data[group].list();
      if files.is_empty() {
        continue;
      }
      self.rows.push(Line::Group(group));
      for (index, file) in files.iter().enumerate() {
        self.rows.push(Line::File(group, index));
        if self.folded.contains(&(group, index)) {
          continue;
        }
        for (hunk, h) in file["hunks"].list().iter().enumerate() {
          self.rows.push(Line::Hunk(group, index, hunk));
          let old = h["oldStart"].as_u64().unwrap_or(0) as usize;
          let new = h["newStart"].as_u64().unwrap_or(0) as usize;
          for (left, right) in change_rows(h["lines"].list(), old, new, self.split) {
            self.rows.push(Line::Change(group, index, hunk, left, right));
          }
        }
      }
    }
  }
  fn set(&mut self, data: Value) {
    self.data = data;
    self.folded.clear();
    self.confirm = None;
    for group in GROUPS {
      let len = self.data[group].list().len();
      if len > 3 {
        self.folded.extend((0..len).map(|i| (group, i)));
      }
    }
    self.rebuild();
  }
}

// Arguments are selected locally. Filenames from git are passed as literal
// pathspecs, independently of shell metacharacters, leading dashes and globs.
fn git_command(action: &str, path: &str) -> Option<Vec<String>> {
  let safe = !path.is_empty()
    && !path.contains('\0')
    && Path::new(path).components().all(|c| matches!(c, Component::Normal(_)));
  let args: &[&str] = match action {
    "init" => &["init"],
    "stage-all" => &["add", "-A"],
    "unstage-all" => &["restore", "--staged", "--", "."],
    "revert-all" => &["restore", "--", "."],
    "stage" if safe => &["add", "--", path],
    "unstage" if safe => &["restore", "--staged", "--", path],
    "revert" if safe => &["restore", "--", path],
    _ => return None,
  };
  Some(
    ["git", "--literal-pathspecs"].into_iter().chain(args.iter().copied()).map(str::to_string).collect(),
  )
}

impl Desktop {
  pub(super) fn review(&mut self) {
    let review = &mut self.panels.review;
    review.sequence += 1;
    review.waiting = true;
    review.confirm = None;
    self.client.call("review", json!([]), &format!("review:{}", review.sequence));
  }
  pub fn review_reply(&mut self, key: &str, mut msg: Value) {
    let review = &mut self.panels.review;
    if key == "apply" {
      review.applying = false;
      let err = msg["error"].as_str().or_else(|| {
        if msg["value"]["exitCode"].as_i64().is_some_and(|v| v != 0) {
          Some(msg["value"]["stderr"].as_str().unwrap_or("Git failed"))
        } else {
          None
        }
      });
      if let Some(e) = err {
        self.notice = e.trim().to_owned();
      }
      self.review();
      return;
    }
    if key.parse::<u64>().ok() != Some(review.sequence) {
      return;
    }
    review.waiting = false;
    if let Some(err) = msg["error"].as_str() {
      review.set(json!({"status":"error","error":err}));
      return;
    }
    review.set(msg["value"].take());
  }
  pub fn review_command(&mut self, key: &str, v: &Value, win: &mut Window, cx: &mut Cx) -> bool {
    let root = self.cwd().to_string();
    let r = &mut self.panels.review;
    match key {
      "review-split" => {
        r.split = !r.split;
        r.rebuild();
      }
      "review-top" => r.scroll.scroll_to_item(0, ScrollStrategy::Top),
      "fold-file" => {
        if let Some(group) = GROUPS.into_iter().find(|id| *id == v[0].text()) {
          let index = v[1].as_u64().unwrap_or(0) as usize;
          if !r.folded.remove(&(group, index)) {
            r.folded.insert((group, index));
          }
          r.rebuild();
        }
      }
      "fold-all" => {
        let close = r.rows.iter().any(|row| matches!(row, Line::Hunk(..)));
        r.folded.clear();
        if close {
          for group in GROUPS {
            r.folded.extend((0..r.data[group].list().len()).map(|i| (group, i)));
          }
        }
        r.rebuild();
      }
      "review-open" => {
        let path = Path::new(&root).join(v.text());
        self.select_file_tab(&path.to_string_lossy(), win, cx);
      }
      "review-cancel" => r.confirm = None,
      "review-confirm" | "review-action" => {
        if r.applying || r.waiting || root.is_empty() || r.data["cwd"] != root {
          return true;
        }
        let Some(choice) = (if key == "review-confirm" { r.confirm.take() } else { Some(v.clone()) })
        else {
          return true;
        };
        let action = choice[0].text();
        let path = choice[1].text();
        if r.data["status"] != if action == "init" { "nogit" } else { "ready" } {
          return true;
        }
        if key == "review-action" && matches!(action, "revert" | "revert-all" | "init") {
          r.confirm = Some(choice);
          return true;
        }
        if let Some(args) = git_command(action, path) {
          r.applying = true;
          self.rpc("command/exec", json!({"command":args,"cwd":root,"timeoutMs":20000}), "review:apply");
        }
      }
      "ask-review" => self.act("sendSide", json!([REVIEW_PROMPT])),
      _ => return false,
    }
    cx.notify();
    true
  }
  fn diff_cell(&self, lines: &[Value], left: Cell, right: Cell, split: bool) -> Div {
    let c = self.colors;
    let cell = if left == EMPTY { right } else { left };
    let line = lines.get(cell.index).unwrap_or(&Value::Null);
    let (color, prefix) = match line["type"].text() {
      "add" => (c.success, "+"),
      "del" => (c.danger, "-"),
      _ => (c.sub, " "),
    };
    let number = |n: Cell| {
      div()
        .w(ui_size(32.))
        .flex_none()
        .pr(ui_size(6.))
        .text_right()
        .text_color(c.muted)
        .text_size(ui_size(10.))
        .child(if n == EMPTY { String::new() } else { n.number.to_string() })
    };
    let mut row = row()
      .flex_1()
      .h_full()
      .min_w_0()
      .overflow_hidden()
      .text_color(color)
      .bg(color.opacity(if prefix == " " { 0. } else { 0.095 }))
      .font_family(shell::MONO)
      .text_size(ui_size(12.));
    if split {
      row = row.border_r_1().border_color(c.light).child(number(cell));
    } else {
      row = row.child(number(left)).child(number(right));
    }
    row
      .child(div().w(ui_size(13.)).flex_none().child(prefix))
      .child(label(line["text"].text().replace('\t', "  ")).flex_1())
  }

  fn review_row(&self, index: usize, cx: &Cx) -> Div {
    let review = &self.panels.review;
    let c = self.colors;
    let mut line = row().w_full().h(ui_size(26.)).overflow_hidden().text_size(ui_size(12.));
    let Some(item) = review.rows.get(index) else {
      return line;
    };
    let button = |name: &str, intent: Intent, text: String| {
      self
        .button(format!("review-{index}-{name}"), intent, cx)
        .h(ui_size(22.))
        .px(ui_size(5.))
        .rounded(ui_size(6.))
        .text_size(ui_size(11.))
        .text_color(c.sub)
        .child(text)
    };
    let action = |name: &str, path: &str, label: String| {
      button(name, command("review-action", json!([name, path])), label)
    };
    match *item {
      Line::Group(id) => {
        let title = match id {
          "last" => self.tr("Last Turn", "上一轮"),
          "unstaged" => self.tr("Unstaged", "未暂存"),
          "staged" => self.tr("Staged", "已暂存"),
          "untracked" => self.tr("Untracked", "未跟踪"),
          _ => self.tr("Changes this chat", "本次对话中的更改"),
        };
        line = line.px(ui_size(10.)).gap(ui_size(4.)).bg(c.under).child(
          label(format!("{title}  {}", review.data[id].list().len()))
            .flex_1()
            .font_weight(FontWeight::MEDIUM),
        );
        if matches!(id, "unstaged" | "untracked") {
          line = line.child(action("stage-all", "", self.tr("Stage all", "全部暂存")));
        }
        if id == "staged" {
          line = line.child(action("unstage-all", "", self.tr("Unstage all", "全部取消暂存")));
        }
        if id == "unstaged" {
          line =
            line.child(action("revert-all", "", self.tr("Revert all", "全部还原")).text_color(c.danger));
        }
      }
      Line::File(id, i) => {
        let file = &review.data[id][i];
        let path = file["path"].text();
        let folded = review.folded.contains(&(id, i));
        let tracked = !file["hunks"].list().is_empty();
        let toggle = if tracked {
          command("fold-file", json!([id, i]))
        } else {
          command("review-open", json!(path))
        };
        line = line.gap(ui_size(2.)).px(ui_size(5.)).child(
          self
            .button(format!("diff-heading-{index}"), toggle, cx)
            .h(ui_size(25.))
            .px(ui_size(2.))
            .min_w_0()
            .flex_1()
            .justify_start()
            .text_size(ui_size(12.))
            .child(icon(
              if !tracked {
                "File"
              } else if folded {
                "ChevronRight"
              } else {
                "ChevronDown"
              },
              12.,
            ))
            .child(label(path.to_string()).flex_1().font_weight(FontWeight::MEDIUM))
            .when(tracked, |b| {
              b.child(div().text_color(c.success).child(format!("+{}", file["added"])))
                .child(div().text_color(c.danger).child(format!("-{}", file["deleted"])))
            }),
        );
        if file["isDeleted"] != true {
          line = line.child(button("open", command("review-open", json!(path)), self.t("Open")));
        }
        if matches!(id, "untracked" | "unstaged") {
          line = line.child(action("stage", path, self.tr("Stage", "暂存")));
        }
        if id == "staged" {
          line = line.child(action("unstage", path, self.tr("Unstage", "取消暂存")));
        }
        if id == "unstaged" {
          line = line.child(action("revert", path, self.tr("Revert", "还原")).text_color(c.danger));
        }
      }
      Line::Hunk(group, i, j) => {
        let h = &review.data[group][i]["hunks"][j];
        line = line
          .px(ui_size(10.))
          .text_color(c.accent)
          .font_family(shell::MONO)
          .bg(c.accent.opacity(0.055))
          .child(label(format!("@@ -{} +{} @@ {}", h["oldStart"], h["newStart"], h["context"].text())));
      }
      Line::Change(group, i, j, a, b) => {
        let lines = review.data[group][i]["hunks"][j]["lines"].list();
        if review.split {
          line = line
            .child(self.diff_cell(lines, a, EMPTY, true))
            .child(self.diff_cell(lines, EMPTY, b, true));
        } else {
          line = line.child(self.diff_cell(lines, a, b, false));
        }
      }
    }
    line
  }
  pub(super) fn review_view(&self, cx: &Cx) -> Div {
    let c = self.colors;
    let review = &self.panels.review;
    let data = &review.data;
    let mut panel = column().flex_1().min_h_0().gap(ui_size(4.));
    let mut added = 0;
    let mut deleted = 0;
    for file in data["unstaged"].list().iter().chain(data["staged"].list()) {
      added += file["added"].as_u64().unwrap_or_default();
      deleted += file["deleted"].as_u64().unwrap_or_default();
    }
    let narrow = self.panels.width < 390.;
    let mut bar = row()
      .h(ui_size(36.))
      .px(ui_size(7.))
      .flex_none()
      .gap(ui_size(2.))
      .text_size(ui_size(12.))
      .child(
        self
          .button("branch", command("copy", data["branch"].clone()), cx)
          .px(ui_size(3.))
          .min_w_0()
          .flex_shrink(1.)
          .child(icon("GitBranch", 14.))
          .child(label(data["branch"].text().to_owned()).text_size(ui_size(12.))),
      )
      .child(div().text_color(c.success).child(format!("+{added}")))
      .child(div().text_color(c.danger).child(format!(" -{deleted}")))
      .child(space());
    if !narrow {
      bar = bar.child(self.tool("jump-first", "FileSearch", cmd("review-top"), cx));
    }
    bar = bar
      .child(self.tool("fold-all", "ListCollapse", cmd("fold-all"), cx))
      .child(
        self.tool("split", "Columns2", cmd("review-split"), cx).when(review.split, |el| el.bg(c.hover)),
      )
      .child(self.tool("refresh-review", "RefreshCw", cmd("review"), cx));
    if data["status"] == "ready" {
      bar = bar.child(
        self
          .button("request-review", cmd("ask-review"), cx)
          .h(ui_size(25.))
          .px(ui_size(8.))
          .bg(c.under)
          .text_size(ui_size(12.))
          .child(self.tr("Review", "审查")),
      );
    }
    panel = panel.child(bar);
    if let Some(choice) = &review.confirm {
      let init = choice[0] == "init";
      let title = if init {
        self.tr("Initialize a Git repository here?", "在此初始化 Git 仓库？")
      } else if choice[1].text().is_empty() {
        self.tr("Discard all unstaged changes to tracked files?", "放弃已跟踪文件中所有未暂存的更改？")
      } else {
        format!(
          "{} {}",
          self.tr("Discard unstaged changes to", "放弃此文件的未暂存更改"),
          choice[1].text()
        )
      };
      panel = panel.child(
        column()
          .m(ui_size(8.))
          .p(ui_size(12.))
          .rounded(ui_size(12.))
          .gap(ui_size(10.))
          .bg(c.under)
          .text_size(ui_size(13.))
          .child(title)
          .child(
            row()
              .justify_end()
              .gap(ui_size(6.))
              .child(self.button("dismiss-restore", cmd("review-cancel"), cx).child(self.t("Cancel")))
              .child(
                self
                  .solid_button("commit-restore", cmd("review-confirm"), cx)
                  .bg(if init { c.accent } else { c.danger })
                  .text_color(white())
                  .child(if init {
                    self.tr("Initialize", "初始化")
                  } else {
                    self.tr("Discard changes", "放弃更改")
                  }),
              ),
          ),
      );
    }
    if data["status"] == "error" {
      let error = data["error"].text();
      let reason = if error.to_lowercase().contains("windows sandbox") {
        self.tr(
          "Windows sandbox setup failed. Check sandbox setup in Codex and retry.",
          "Windows 沙箱初始化失败，请在 Codex 中检查沙箱设置后重试。",
        )
      } else {
        error.chars().take(400).collect()
      };
      panel = panel.child(
        column()
          .p(ui_size(16.))
          .gap(ui_size(8.))
          .text_color(c.muted)
          .child(self.tr("Could not read Git status", "无法读取 Git 状态"))
          .child(div().text_size(ui_size(12.)).child(reason))
          .child(self.button("retry-status", cmd("review"), cx).bg(c.under).child(self.t("Retry"))),
      );
      if review.rows.is_empty() {
        return panel;
      }
    } else if data["status"] == "nogit" {
      panel = panel.child(
        column()
          .p(ui_size(16.))
          .gap(ui_size(10.))
          .text_color(c.muted)
          .child(self.tr("No Git repository", "没有 Git 仓库"))
          .child(
            self
              .button("init-repo", command("review-action", json!(["init", ""])), cx)
              .bg(c.under)
              .child(self.tr("Create Git repository", "创建 Git 仓库")),
          ),
      );
    }
    if review.rows.is_empty() {
      return panel.child(
        column()
          .items_center()
          .justify_center()
          .flex_1()
          .gap(ui_size(10.))
          .text_color(c.muted)
          .child(icon("Files", 26.))
          .child(if review.waiting || review.applying {
            self.t("Loading…")
          } else if data["status"] == "empty" {
            self.tr("Open a chat to review its changes", "打开对话以查看更改")
          } else {
            self.tr("No changes", "没有更改")
          }),
      );
    }
    let view = cx.weak_entity();
    panel.child(
      uniform_list("diff-rows", review.rows.len(), move |range, _, cx| {
        view
          .update(cx, |app, cx| range.map(|i| app.review_row(i, cx)).collect::<Vec<_>>())
          .unwrap_or_default()
      })
      .track_scroll(&review.scroll)
      .min_h_0()
      .flex_1(),
    )
  }
}

#[cfg(test)]
mod tests {
  use super::{EMPTY, change_rows, git_command, json};
  #[test]
  fn split_hunks_preserve_both_line_counters() {
    let data = [
      json!({"type":"ctx"}),
      json!({"type":"del"}),
      json!({"type":"add"}),
      json!({"type":"add"}),
      json!({"type":"ctx"}),
    ];
    let split = change_rows(&data, 12, 15, true);
    assert_eq!(split.len(), 4);
    assert_eq!(split[1].0.number, 13);
    assert_eq!(split[1].1.number, 16);
    assert_eq!(split[2].0, EMPTY);
    assert_eq!(split[3].1.number, 18);
    assert_eq!(change_rows(&data, 12, 15, false).len(), 5);
  }
  #[test]
  fn paths_are_literal_and_bound_to_the_workspace() {
    assert_eq!(
      git_command("stage", "-a/新 [x].js").unwrap(),
      ["git", "--literal-pathspecs", "add", "--", "-a/新 [x].js"]
    );
    assert!(git_command("revert", "../example").is_none());
    assert!(git_command("other", "a").is_none());
    assert!(git_command("revert", ".").is_none());
  }
}
