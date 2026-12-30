use super::*;
use std::{path::Component, time::Duration};

// GPUI's truncate() prevents wrapping, but still lays out explicit line breaks.
// Flatten just the heading so details and Copy keep the original script.
fn activity_label(text: &str) -> String {
  let mut line = String::with_capacity(text.len());
  for part in text.split(['\r', '\n', '\t', '\x0b', '\x0c', '\u{85}', '\u{2028}', '\u{2029}']) {
    let part = part.trim();
    if part.is_empty() {
      continue;
    }
    if !line.is_empty() {
      line.push(' ');
    }
    line.push_str(part);
  }
  line
}

fn timestamp(value: &Value) -> Option<String> {
  let n = value.as_f64().or_else(|| value.text().parse::<f64>().ok())?;
  if !n.is_finite() || n <= 0. {
    return None;
  }
  let millis = if n > 1e12 { n } else { n * 1000. };
  let local = chrono::DateTime::from_timestamp_millis(millis as i64)?.with_timezone(&chrono::Local);
  Some(local.format("%A %-I:%M %p").to_string())
}

fn changed_path(cwd: &str, raw: &str) -> Option<String> {
  if raw.is_empty() || raw.contains('\0') || raw.starts_with("//") || raw.starts_with(r"\\") {
    return None;
  }
  let path = Path::new(raw);
  if path.components().any(|c| matches!(c, Component::ParentDir)) {
    return None;
  }
  let full = Path::new(cwd).join(path);
  full.is_absolute().then(|| full.to_string_lossy().into_owned())
}

impl Desktop {
  fn pulse(&self, view: Div, running: bool, cx: &Cx) -> AnyElement {
    if !running || self.reduce_motion(cx) {
      return view.into_any_element();
    }
    view
      .with_animation("activity", Animation::new(Duration::from_millis(1600)).repeat(), |el, delta| {
        el.opacity(0.75 + 0.25 * (delta * std::f32::consts::TAU).cos())
      })
      .into_any_element()
  }
  // CLI startup has no percentage. Sweep a half-width highlight over the
  // original 5rem track, or leave a full-width gradient for reduced motion.
  fn handoff_track(&self, cx: &Cx) -> Div {
    let c = self.colors;
    let track = div()
      .relative()
      .flex_none()
      .w(ui_size(80.))
      .h(ui_size(3.))
      .rounded_full()
      .overflow_hidden()
      .bg(c.accent_soft);
    let half = |from, to| {
      div().flex_1().h_full().bg(linear_gradient(
        90.,
        linear_color_stop(from, 0.),
        linear_color_stop(to, 1.),
      ))
    };
    let edge = c.accent.opacity(0.);
    let highlight =
      row().absolute().top_0().h_full().child(half(edge, c.accent)).child(half(c.accent, edge));
    if self.reduce_motion(cx) {
      return track.child(highlight.left_0().w_full());
    }
    let sweep = Animation::new(Duration::from_millis(1200))
      .repeat()
      .with_easing(|t| cubic_bezier(t, [0.42, 0., 0.58, 1.]));
    track.child(
      highlight
        .w(relative(0.5))
        .with_animation("handoff-sweep", sweep, |bar, t| bar.left(relative(1.5 * t - 0.5))),
    )
  }

  pub(super) fn waiting_view(&self, cx: &Cx) -> Div {
    let c = self.colors;
    let wait = &self.state["waiting"];
    let area = column().w_full().max_w(ui_size(768.)).px(ui_size(16.)).pt(ui_size(12.));
    if wait["type"] == "work" {
      return area.child(self.work_group(wait, "rollout", false, cx));
    }
    let runtime = wait["runtime"].as_str().unwrap_or(self.state["runtime"].text());
    let chat = &self.state["chat"];
    let text = match wait["phase"].text() {
      _ if chat["syncStage"] == "rollback" => self.t("Rolling back sync…"),
      "fork" => self.t("Fork · Creating local history for {agent}…"),
      "pull" => self.t("Pull · Updating the existing {agent} chat…"),
      "" => self.t("Thinking…"),
      _ => self.t("Preparing context"),
    }
    .replace("{agent}", agent_name(runtime));
    if !wait["phase"].text().is_empty() {
      return area.child(
        row()
          .id("handoff-progress")
          .group("handoff-progress")
          .max_w_full()
          .gap(ui_size(8.))
          .text_color(c.sub)
          .text_size(ui_size(14.))
          .h(ui_size(21.))
          .child(self.handoff_track(cx))
          .child(div().min_w_0().truncate().child(text))
          .when(chat["syncStage"] == "ready", |line| {
            line.child(
              self
                .tool(
                  "cancel-history",
                  "X",
                  run("cancelHistorySync", json!([self.active(), chat["activeTurnId"]])),
                  cx,
                )
                .size(ui_size(20.))
                .rounded_full()
                .opacity(0.)
                .group_hover("handoff-progress", |button| button.opacity(1.)),
            )
          }),
      );
    }
    area.child(
      self.pulse(
        row()
          .gap(ui_size(7.))
          .text_color(c.muted)
          .text_size(ui_size(14.))
          .h(ui_size(22.))
          .child(agent_icon(runtime, 16., c.sub))
          .child(text),
        true,
        cx,
      ),
    )
  }
  fn user_item(&self, item: &Value, id: &str, found: bool, cx: &Cx) -> Stateful<Div> {
    let c = self.colors;
    let mut area =
      column().id(SharedString::from(id.to_owned())).group("user").w_full().items_end().gap(ui_size(4.));
    let mut bubble = column()
      .max_w(relative(0.77))
      .gap(ui_size(4.))
      .bg(if found { c.accent.opacity(0.2) } else { c.bubble })
      .px(ui_size(12.))
      .py(ui_size(8.))
      .rounded(ui_size(20.));
    let mut images = row().id("images").max_w_full().overflow_x_scroll().gap(ui_size(8.));
    let mut notices = row().gap(ui_size(6.)).flex_wrap();
    let mut count = 0;
    let mut mentions = 0;
    for (j, part) in item["content"].list().iter().enumerate() {
      if matches!(part["type"].text(), "mention" | "skill") {
        mentions += 1;
        notices = notices.child(
          div()
            .rounded(ui_size(6.))
            .bg(c.accent_soft)
            .px(ui_size(6.))
            .py(ui_size(2.))
            .text_color(c.accent)
            .text_size(ui_size(12.))
            .child(format!("@{}", part["name"].text())),
        );
      } else {
        let src = part["path"].as_str().unwrap_or(part["url"].text());
        if let Some(source) = image_source(src) {
          images = images.child(
            self
              .button(format!("image-{j}"), command("preview-image", json!(src)), cx)
              .h_auto()
              .p_0()
              .rounded(ui_size(11.))
              .overflow_hidden()
              .child(
                img(source).max_w(ui_size(260.)).max_h(ui_size(200.)).object_fit(ObjectFit::Contain),
              ),
          );
          count += 1;
        }
      }
    }
    if count > 0 {
      area = area.child(images);
    }
    if item["type"] == "hookPrompt" {
      bubble =
        bubble.child(div().text_size(ui_size(12.)).text_color(c.muted).child(self.t("Hook feedback")));
    }
    if mentions > 0 {
      bubble = bubble.child(notices);
    }
    let text = item["text"].text();
    if !text.is_empty() {
      bubble =
        bubble.child(div().text_size(ui_size(14.)).line_height(ui_size(22.)).child(text.to_owned()));
    }
    if mentions > 0 || !text.is_empty() {
      area = area.child(bubble).child(
        row()
          .h(ui_size(26.))
          .opacity(0.)
          .group_hover("user", |b| b.opacity(1.))
          .child(self.tool("copy-user", "Copy", command("copy", json!(text)), cx).size(ui_size(24.))),
      );
    }
    area
  }
  fn work_group(&self, row_data: &Value, id: &str, found: bool, cx: &Cx) -> Div {
    let c = self.colors;
    let key = format!("{}:{id}", self.active());
    let has_details = ["output", "command"].iter().any(|k| !row_data[*k].text().is_empty())
      || !row_data["entries"].list().is_empty()
      || !row_data["changes"].list().is_empty();
    let open = has_details && (self.expanded.contains(&key) || found);
    let running = row_data["running"].flag();
    let label_row = row()
      .gap(ui_size(6.))
      .min_w_0()
      .text_size(ui_size(14.))
      .line_height(ui_size(21.))
      .text_color(c.fg)
      .child(icon(row_data["icon"].text(), 16.))
      .child(label(activity_label(row_data["label"].text())))
      .when(row_data["failed"].flag(), |s| {
        s.child(div().text_color(c.danger).text_size(ui_size(12.)).child(self.t("Failed")))
      });
    let mut section = column().gap(ui_size(5.)).when(found, |s| s.rounded(ui_size(6.)).bg(c.accent_soft));
    if !has_details {
      return section.child(self.pulse(label_row, running, cx));
    }
    let heading = self
      .button(key.clone(), command("expand", json!(&key)), cx)
      .group("activity")
      .justify_start()
      .max_w_full()
      .h(ui_size(22.))
      .px_0()
      .child(self.pulse(label_row, running, cx))
      .child(
        div()
          .text_color(c.muted)
          .opacity(if open { 1. } else { 0. })
          .group_hover("activity", |e| e.opacity(1.))
          .child(icon(if open { "ChevronDown" } else { "IconGoalChevron" }, 14.)),
      );
    section = section.child(heading);
    if !open {
      return section;
    }
    let mut content = column().pl(ui_size(16.)).gap(ui_size(5.));
    for (j, child) in row_data["entries"].list().iter().enumerate() {
      content = content.child(self.work_group(child, &format!("{id}-{j}"), found, cx));
    }
    if !row_data["changes"].list().is_empty() {
      content = content.child(self.change_rows(&row_data["changes"], id, cx));
    }
    let cmd = row_data["command"].text();
    let output = row_data["output"].text();
    if !cmd.is_empty() || !output.is_empty() {
      let mut details = column()
        .id(SharedString::from(format!("detail-{id}")))
        .gap(ui_size(4.))
        .max_h(ui_size(240.))
        .overflow_y_scroll()
        .bg(c.under)
        .border_1()
        .border_color(c.light)
        .rounded(ui_size(8.))
        .py(ui_size(8.))
        .px(ui_size(12.))
        .text_color(c.sub)
        .font_family(self.mono_font())
        .text_size(ui_size(12.))
        .line_height(ui_size(20.));
      if !cmd.is_empty() {
        details = details.child(
          row()
            .items_start()
            .gap(ui_size(4.))
            .child(div().flex_1().min_w_0().text_color(c.fg).child(cmd.to_owned()))
            .child(
              self
                .button(format!("copy-{id}"), command("copy", json!(cmd)), cx)
                .size(ui_size(20.))
                .px_0()
                .child(icon("Copy", 13.)),
            ),
        );
      }
      if !output.is_empty() {
        details = details.child(output.to_owned());
      }
      content = content.child(details);
    }
    if found || self.reduce_motion(cx) {
      return section.child(content);
    }
    section.child(content.with_animation(
      SharedString::from(format!("details-{key}")),
      Animation::new(Duration::from_millis(150)),
      |el, progress| el.opacity(progress),
    ))
  }

  fn change_rows(&self, changes: &Value, key: &str, cx: &Cx) -> Div {
    let c = self.colors;
    let mut area = column().gap(ui_size(2.));
    for (n, change) in changes.list().iter().enumerate() {
      let path = change["path"].text();
      let action = changed_path(self.cwd(), path)
        .map_or(Intent::Panel("review"), |p| command("read-in-panel", json!(p)));
      area = area.child(
        self
          .button(format!("{key}-file-{n}"), action, cx)
          .w_full()
          .justify_start()
          .gap(ui_size(8.))
          .text_size(ui_size(13.))
          .child(icon("File", 14.).text_color(c.muted))
          .child(label(path.to_owned()).flex_1())
          .child(div().text_color(c.success).child(format!("+{}", change["added"])))
          .child(div().text_color(c.danger).child(format!("-{}", change["deleted"]))),
      );
    }
    area
  }
  fn diff_card(&self, turn: &Value, cx: &Cx) -> Div {
    let c = self.colors;
    let changes = &turn["changes"];
    let count = changes.list().len();
    let key = format!("turn-diff-{}-{}", self.active(), turn["index"]);
    let open = self.expanded.contains(&key);
    let sum = |k: &str| changes.list().iter().filter_map(|item| item[k].as_u64()).sum::<u64>();
    let summary = if self.zh {
      format!("已更改 {count} 个文件")
    } else {
      format!("{count} file{} changed", if count == 1 { "" } else { "s" })
    };
    column()
      .rounded(ui_size(13.))
      .border_1()
      .border_color(c.border)
      .p(ui_size(7.))
      .gap(ui_size(4.))
      .text_size(ui_size(13.))
      .child(
        row()
          .gap(ui_size(6.))
          .child(
            self
              .button("turn-file-list", command("expand", json!(key)), cx)
              .justify_start()
              .min_w_0()
              .flex_1()
              .gap(ui_size(7.))
              .child(icon("IconEditFiles", 16.))
              .child(label(summary))
              .child(div().text_color(c.success).child(format!("+{}", sum("added"))))
              .child(div().text_color(c.danger).child(format!("-{}", sum("deleted"))))
              .child(icon(if open { "ChevronDown" } else { "ChevronRight" }, 14.)),
          )
          .child(
            self
              .button("turn-review", Intent::Panel("review"), cx)
              .bg(c.hover)
              .rounded(ui_size(14.))
              .child(self.t("Review")),
          ),
      )
      .when(open, |d| d.child(self.change_rows(changes, "turn-diff", cx)))
  }
  fn turn_actions(&self, i: usize, turn: &Value, cx: &Cx) -> Div {
    let c = self.colors;
    let action =
      |id, glyph| self.tool(id, glyph, command(id, json!(i)), cx).size(ui_size(22.)).text_color(c.muted);
    let mut actions = row()
      .gap(ui_size(2.))
      .opacity(0.)
      .group_hover("turn", |d| d.opacity(1.))
      .child(action("copy-reply", "Copy"));
    if !self.state["chat"]["readOnly"].flag() {
      actions = actions.child(action("thumbs_up", "ThumbsUp")).child(action("thumbs_down", "ThumbsDown"));
      if self.state["chat"]["activeTurnId"].is_null() {
        actions = actions.child(action("branch", "IconCmdFork"));
        if turn["canPull"].flag() {
          actions = actions.child(action("pull", "IconUndo"));
        }
      }
    }
    if !turn["citations"].list().is_empty() {
      actions = actions.child(
        self
          .tool("memory", "NotebookPen", command("citations", turn["citations"].clone()), cx)
          .size(ui_size(22.)),
      );
    }
    if let Some(answer) = turn["items"].list().iter().rev().find(|it| it["type"] == "agentMessage") {
      actions = actions.child(
        self
          .tool(
            "more-message",
            "Ellipsis",
            Intent::Menu("message", json!({"index":i,"text":answer["text"]})),
            cx,
          )
          .size(ui_size(22.)),
      );
    }
    row()
      .h(ui_size(20.))
      .gap(ui_size(6.))
      .child(actions)
      .when_some(timestamp(&turn["timestamp"]), |row, time| {
        row.child(div().text_size(ui_size(12.)).text_color(c.muted).child(time))
      })
  }
  pub(super) fn turn_view(&self, i: usize, turn: &Value, window: &Window, cx: &Cx) -> Stateful<Div> {
    let c = self.colors;
    let mut group = column()
      .id(("turn", i))
      .group("turn")
      .flex_none()
      .max_w(ui_size(768.))
      .w_full()
      .px(ui_size(16.))
      .pt(ui_size(16.))
      .gap(ui_size(12.));
    for (j, item) in turn["items"].list().iter().enumerate() {
      let id = format!("item-{i}-{j}");
      let found = self.find.open && self.find.matches.get(self.find.current) == Some(&(i, j));
      let text = item["text"].text();
      match item["type"].text() {
        "userMessage" | "hookPrompt" => group = group.child(self.user_item(item, &id, found, cx)),
        "agentMessage" | "plan" if !text.is_empty() => {
          let key: SharedString = format!("{}:{id}:{}", self.active(), turn["id"]).into();
          let content = column()
            .gap(ui_size(4.))
            .w_full()
            .when(item["phase"] == "commentary", |d| d.text_color(c.sub))
            .when(found, |d| d.bg(c.accent_soft).rounded(ui_size(6.)))
            .child(self.markdown(key, text, window));
          group = if item["type"] == "plan" {
            group.child(
              column()
                .p(ui_size(12.))
                .rounded(ui_size(13.))
                .bg(c.under)
                .border_1()
                .border_color(c.light)
                .gap(ui_size(4.))
                .child(div().text_color(c.muted).text_size(ui_size(12.)).child(self.t("Plan")))
                .child(content),
            )
          } else {
            group.child(content)
          };
        }
        "work" => group = group.child(self.work_group(item, &id, found, cx)),
        "agents" => {
          let mut line = row().flex_wrap().gap(ui_size(4.)).text_color(c.sub);
          let agents = item["agents"].list();
          for (index, agent) in agents.iter().take(3).enumerate() {
            if agent["id"].is_string() {
              line = line.child(
                self
                  .button(format!("{id}-agent{index}"), run("openThread", json!([agent["id"]])), cx)
                  .h(ui_size(22.))
                  .text_color(c.fg)
                  .child(icon("IconSparkle", 14.))
                  .child(label(agent["name"].text().to_owned())),
              );
            } else {
              line = line.child(label(agent["name"].text().to_owned()));
            }
          }
          if agents.len() > 3 {
            line = line.child(format!("+{}", agents.len() - 3));
          }
          group = group.child(line.child(match item["kind"].text() {
            "started" => self.tr("started working", "已开始工作"),
            "interrupted" => self.tr("interrupted", "已中断"),
            _ => self.tr("updated", "已更新"),
          }));
        }
        "reasoning" => {
          let key = format!("{}-{id}", self.active());
          let open = found || self.expanded.contains(&key);
          let live = item["live"].flag();
          group = group.child(
            self
              .button(key.clone(), command("expand", json!(key)), cx)
              .px_0()
              .justify_start()
              .text_color(c.sub)
              .child(self.pulse(
                div().child(self.t(if live { "Thinking…" } else { "Thought" })),
                live,
                cx,
              ))
              .child(icon(if open { "ChevronDown" } else { "ChevronRight" }, 14.)),
          );
          if open {
            group = group.child(
              div()
                .pl(ui_size(12.))
                .border_l_1()
                .border_color(c.border)
                .text_color(c.sub)
                .text_size(ui_size(14.))
                .child(text.to_owned()),
            );
          }
        }
        "imageView" | "imageGeneration" => {
          let src = item["path"].text();
          if let Some(source) = image_source(src) {
            group = group.child(
              row()
                .child(
                  self
                    .button(id, command("preview-image", json!(src)), cx)
                    .p_0()
                    .max_w_full()
                    .h_auto()
                    .rounded(ui_size(12.))
                    .overflow_hidden()
                    .child(
                      img(source)
                        .object_fit(ObjectFit::Contain)
                        .max_w(ui_size(360.))
                        .max_h(ui_size(340.)),
                    ),
                )
                .child(self.tool(
                  "reveal-file",
                  "FolderOpen",
                  run("api", json!(["showItemInFolder", src])),
                  cx,
                )),
            );
          } else if item["live"].flag() {
            group = group.child(self.tr("Generating image…", "正在生成图片…"));
          }
        }
        "contextCompaction" | "enteredReviewMode" | "exitedReviewMode" => {
          let text = match item["type"].text() {
            "enteredReviewMode" => self.tr("Entered review mode", "已进入审查模式"),
            "exitedReviewMode" => self.tr("Exited review mode", "已退出审查模式"),
            _ => self.t(if item["live"].flag() { "Compacting context…" } else { "Context compacted" }),
          };
          group = group.child(self.divider(text));
        }
        _ => {}
      }
    }
    if let Some(url) = turn["url"].as_str() {
      group = group.child(
        self
          .button("preview", command("web-preview", json!(url)), cx)
          .justify_start()
          .w_full()
          .gap(ui_size(8.))
          .h(ui_size(56.))
          .px(ui_size(16.))
          .rounded(ui_size(12.))
          .border_1()
          .border_color(c.border)
          .child(icon("Globe", 18.))
          .child(
            column()
              .min_w_0()
              .flex_1()
              .child(self.tr("Web preview", "网页预览"))
              .child(label(url.to_owned()).text_color(c.muted).text_size(ui_size(12.))),
          )
          .child(icon("ArrowUpRight", 16.)),
      );
    }
    if !turn["changes"].list().is_empty() {
      group = group.child(self.diff_card(turn, cx));
    }
    if turn["response"].flag() {
      group = group.child(self.turn_actions(i, turn, cx));
    }
    if let Some(err) = turn["error"].as_str() {
      group = group.child(
        div()
          .rounded(ui_size(12.))
          .px(ui_size(12.))
          .py(ui_size(8.))
          .border_1()
          .border_color(c.danger)
          .bg(c.danger.opacity(0.08))
          .text_size(ui_size(13.))
          .text_color(c.danger)
          .child(self.t(err)),
      );
    }
    if turn["status"] == "interrupted" {
      let time = turn["duration"].text();
      let text = if time.is_empty() {
        self.tr("You stopped", "你已停止生成")
      } else if self.zh {
        format!("你在 {time} 后停止了生成")
      } else {
        format!("You stopped after {time}")
      };
      group = group.child(self.divider(text));
    }
    group
  }
  fn divider(&self, text: String) -> Div {
    let line = || space().h(ui_size(1.)).bg(self.colors.light);
    row()
      .gap(ui_size(12.))
      .py(ui_size(4.))
      .text_size(ui_size(12.))
      .text_color(self.colors.muted)
      .child(line())
      .child(text)
      .child(line())
  }
}

#[cfg(test)]
mod tests {
  use super::{Value, activity_label, changed_path, json, timestamp};

  #[test]
  fn activity_headings_fit_one_line_without_rewriting_quoted_spaces() {
    let script = "Ran $dir = 'a  b'\r\n  \r\n\tGet-Item $dir\n";
    assert_eq!(activity_label(script), "Ran $dir = 'a  b' Get-Item $dir");
    assert_eq!(activity_label("正在运行 a\rb\u{85}c\u{2028}d\u{2029}e"), "正在运行 a b c d e");
    assert_eq!(activity_label("Ran 3 commands"), "Ran 3 commands");
  }

  #[test]
  fn file_cards_and_times() {
    let path = std::env::temp_dir();
    let root = path.to_string_lossy();
    assert!(changed_path(&root, "docs/changes.md").is_some());
    assert!(changed_path(&root, "../outside").is_none());
    assert!(changed_path(&root, "//network/a").is_none());
    assert_eq!(timestamp(&json!(1731000000)), timestamp(&json!(1731000000000_i64)));
    assert!(timestamp(&Value::Null).is_none());
  }
}
