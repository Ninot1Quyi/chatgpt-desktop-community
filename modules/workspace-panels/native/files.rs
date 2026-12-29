use super::*;

pub fn file_icon(name: &str, size: f32, dark: bool) -> Glyph {
  let name = name.rsplit(['/', '\\']).next().unwrap_or(name).to_lowercase();
  let map = &strings()["fileIcons"];
  let ext = name.rsplit_once('.').filter(|(stem, _)| !stem.is_empty()).map_or("", |(_, ext)| ext);
  let token = map["exact"][&name].as_str().or_else(|| map["ext"][ext].as_str()).unwrap_or("default");
  let info = map["palette"].get(token).unwrap_or(&map["palette"]["default"]);
  icon(info["key"].text(), size)
    .text_color(rgb(info["colors"][dark as usize].as_u64().unwrap_or(0x84848a) as u32))
}
use crate::conversations::image_source;
use std::{
  collections::{HashMap, HashSet},
  path::{Component, PathBuf},
  time::Duration,
};

#[derive(Default)]
struct Document {
  path: String,
  generation: u64,
  saved: Option<String>,
  pending: Option<String>,
  error: String,
  crlf: bool,
  bom: bool,
}
impl Document {
  fn select(&mut self, path: &str) {
    *self = Self { path: path.to_string(), generation: self.generation + 1, ..Default::default() };
  }
  fn accept(&mut self, id: u64, bytes: Vec<u8>) -> Result<Option<String>, ()> {
    if id != self.generation {
      return Ok(None);
    }
    if bytes.len() > 8 * 1024 * 1024 || bytes.contains(&0) {
      return Err(());
    }
    let text = String::from_utf8(bytes).map_err(|_| ())?;
    self.bom = text.starts_with('\u{feff}');
    let text = text.strip_prefix('\u{feff}').unwrap_or(&text);
    self.crlf = text.contains("\r\n") && !text.replace("\r\n", "").contains('\n');
    let text = if self.crlf { text.replace("\r\n", "\n") } else { text.to_owned() };
    self.saved = Some(text.clone());
    Ok(Some(text))
  }
  fn begin_save(&mut self, text: &str) -> Option<String> {
    if self.saved.as_deref().is_none_or(|s| s == text) || self.pending.is_some() {
      return None;
    }
    self.pending = Some(text.to_owned());
    let mut bytes =
      if self.crlf { text.replace("\r\n", "\n").replace('\n', "\r\n") } else { text.to_owned() };
    if self.bom {
      bytes.insert(0, '\u{feff}');
    }
    Some(bytes)
  }
  fn complete_save(&mut self, id: u64, success: bool) -> bool {
    if id != self.generation {
      return false;
    }
    let Some(snapshot) = self.pending.take() else {
      return false;
    };
    if success {
      self.saved = Some(snapshot);
    }
    success
  }
  fn markdown(&self) -> bool {
    matches!(extension(&self.path).as_str(), "md" | "markdown" | "mdx")
  }
}

#[derive(Default)]
struct Directory {
  pending: u64,
  rows: Vec<(String, bool)>,
  error: String,
}
pub struct Files {
  pub slot: u64,
  pub editor: Entity<EditorState>,
  pub filter: Entity<InputState>,
  pub tree_ratio: f32,
  pub drag: Option<(f32, f32)>,
  doc: Document,
  dirs: HashMap<String, Directory>,
  expanded: HashSet<String>,
  query: String,
  matches: Vec<String>,
  sequence: u64,
  search_id: u64,
  root: String,
  tree_open: bool,
  source: bool,
}
fn extension(s: &str) -> String {
  Path::new(s).extension().unwrap_or_default().to_string_lossy().to_lowercase()
}
fn language(s: &str) -> &'static str {
  match extension(s).as_str() {
    "rs" => "rust",
    "jsx" | "js" | "mjs" | "cjs" => "javascript",
    "tsx" => "tsx",
    "ts" => "typescript",
    "json" | "jsonc" => "json",
    "html" | "htm" => "html",
    "py" => "python",
    "sh" => "bash",
    "css" => "css",
    "toml" => "toml",
    "go" => "go",
    "cpp" | "cc" => "cpp",
    "c" => "c",
    "java" => "java",
    "md" | "mdx" => "markdown",
    "yaml" | "yml" => "yaml",
    _ => "plaintext",
  }
}

fn child_of(root: &str, child: &str) -> Option<PathBuf> {
  let path = Path::new(child);
  if child.is_empty()
    || path
      .components()
      .any(|c| matches!(c, Component::ParentDir | Component::Prefix(_) | Component::RootDir))
  {
    return None;
  }
  Some(Path::new(root).join(path))
}
fn directory_rows(value: &Value) -> Vec<(String, bool)> {
  let mut rows = if value.is_array() { value.list() } else { value["entries"].list() }
    .iter()
    .filter_map(|f| {
      let name = f["fileName"].as_str().or(f["name"].as_str())?;
      if name.contains(['\\', '/', '\0']) || matches!(name, "." | ".." | "") {
        return None;
      }
      Some((name.to_owned(), f["isDirectory"].flag() || f["type"] == "directory"))
    })
    .collect::<Vec<_>>();
  rows.sort_by_cached_key(|(name, dir)| (!*dir, name.to_lowercase()));
  rows
}

fn editor_for(path: &str, text: String, window: &mut Window, cx: &mut Cx) -> Entity<EditorState> {
  let editor = cx.new(|cx| EditorState::new(window, cx).language(language(path)).default_value(text));
  cx.subscribe_in(&editor, window, |_, _, event: &InputEvent, _, cx| {
    if matches!(event, InputEvent::Change) {
      cx.notify();
    }
  })
  .detach();
  editor
}
impl Files {
  pub fn new(window: &mut Window, cx: &mut Cx) -> Self {
    let prompt = "Search files";
    let filter = cx.new(|cx| InputState::new(window, cx).placeholder(prompt));
    cx.subscribe_in(&filter, window, |app, field, event: &InputEvent, window, cx| {
      if matches!(event, InputEvent::Change) {
        let query = field.read(cx).value().trim().to_owned();
        app.file_search(query, window, cx);
      }
    })
    .detach();
    Self {
      slot: 0,
      filter,
      editor: editor_for("", String::new(), window, cx),
      doc: Default::default(),
      dirs: Default::default(),
      expanded: Default::default(),
      query: String::new(),
      matches: vec![],
      sequence: 0,
      search_id: 0,
      root: String::new(),
      tree_open: true,
      source: false,
      tree_ratio: 0.46,
      drag: None,
    }
  }
  pub fn path(&self) -> &str {
    &self.doc.path
  }
  pub fn dirty(&self, cx: &App) -> bool {
    self.doc.pending.is_some()
      || self.doc.saved.as_ref().is_some_and(|s| s.as_str() != self.editor.read(cx).value().as_ref())
  }
  fn next(&mut self) -> u64 {
    self.sequence += 1;
    self.sequence
  }
}

impl Desktop {
  pub fn editor_dirty(&self, cx: &App) -> bool {
    self.panels.files.dirty(cx)
  }
  pub fn workspace_dirty(&self, cx: &App) -> bool {
    self.editor_dirty(cx) || self.panels.hidden_files.values().any(|f| f.dirty(cx))
  }
  pub fn leave_workspace(&mut self, win: &mut Window, cx: &mut Cx) -> bool {
    self.can_leave("close", "", win, cx)
  }
  pub(super) fn can_leave(&mut self, action: &str, path: &str, win: &mut Window, cx: &mut Cx) -> bool {
    let all = action == "close";
    let f = &self.panels.files;
    if f.doc.pending.is_some()
      || (all && self.panels.hidden_files.values().any(|other| other.doc.pending.is_some()))
    {
      self.notice = self.tr("Wait for the file to finish saving.", "请等待文件保存完成。");
      cx.notify();
      return false;
    }
    if !(if all { self.workspace_dirty(cx) } else { self.editor_dirty(cx) }) {
      return true;
    }
    let next = json!({"action":action,"path":path,"slot":f.slot,"generation":f.doc.generation});
    self.present("discard", next, win, cx);
    false
  }
  pub fn discard_changes(&mut self, next: &Value, win: &mut Window, cx: &mut Cx) {
    let f = &mut self.panels.files;
    if f.doc.pending.is_some() || next["slot"] != f.slot || next["generation"] != f.doc.generation {
      return;
    }
    match next["action"].text() {
      "close" => {
        if !self.panels.hidden_files.values().any(|other| other.doc.pending.is_some()) {
          self.surface.hide(win, cx);
        }
      }
      "read" if !next["path"].text().is_empty() => {
        f.doc.saved = None;
        self.read_file_in_tab(next["path"].text(), win, cx);
      }
      "close-tab" if self.panels.tabs.active == f.slot && self.panels.current == "files" => {
        f.doc.saved = None;
        self.close_tab(win, cx);
      }
      _ => {}
    }
  }
  pub(super) fn files_root(&mut self, win: &mut Window, cx: &mut Cx, refresh: bool) {
    let root = self.cwd().to_owned();
    let dirty = self.editor_dirty(cx);
    let f = &mut self.panels.files;
    if root != f.root {
      if !dirty && f.doc.path.is_empty() {
        f.doc.select("");
      }
      let text = if self.zh { "搜索文件" } else { "Search files" };
      f.filter.update(cx, |field, cx| field.set_placeholder(text, win, cx));
      f.root = root.clone();
      f.dirs.clear();
      f.expanded.clear();
      f.query.clear();
      f.search_id = f.next();
      f.filter.update(cx, |field, cx| field.set_value("", win, cx));
    }
    if root.is_empty() {
      return;
    }
    if refresh || !self.panels.files.dirs.contains_key(&root) {
      self.read_directory(&root);
      for path in self.panels.files.expanded.clone() {
        self.read_directory(&path);
      }
      self.rpc(
        "command/exec",
        json!({"command":["git","status","--porcelain=v1","-uall"],"cwd":root,"timeoutMs":10000}),
        "files-git",
      );
    }
  }
  fn read_directory(&mut self, path: &str) {
    let f = &mut self.panels.files;
    let id = f.next();
    f.dirs.entry(path.to_owned()).or_default().pending = id;
    let slot = f.slot;
    self.rpc("fs/readDirectory", json!({"path":path}), &format!("files:{slot}:dir:{id}"));
  }
  fn file_search(&mut self, query: String, win: &mut Window, cx: &mut Cx) {
    let f = &mut self.panels.files;
    f.query = query;
    f.matches.clear();
    let id = f.next();
    let slot = f.slot;
    f.search_id = id;
    cx.notify();
    if f.query.is_empty() || f.root.is_empty() {
      return;
    }
    cx.spawn_in(win, async move |this, cx| {
      cx.background_executor().timer(Duration::from_millis(160)).await;
      let _ = this.update(cx, |app, _| {
        let f = &app.panels.files;
        if f.slot == slot && f.search_id == id {
          app.rpc(
            "fuzzyFileSearch",
            json!({"query":f.query,"roots":[f.root]}),
            &format!("files:{slot}:search:{id}"),
          );
        }
      });
    })
    .detach();
  }
  pub(super) fn read_file_in_tab(&mut self, path: &str, win: &mut Window, cx: &mut Cx) {
    if path.is_empty() {
      return;
    }
    if self.panels.files.doc.path == path && self.panels.files.doc.error.is_empty() {
      return;
    }
    if !self.can_leave("read", path, win, cx) {
      return;
    }
    let files = &mut self.panels.files;
    files.doc.select(path);
    files.source = false;
    let id = files.doc.generation;
    let slot = files.slot;
    if let Some(tab) = self.panels.tabs.items.iter_mut().find(|t| t.id == slot) {
      tab.file_path = path.to_owned();
    }
    self.save_tabs();
    if image_source(path).is_none() {
      self.rpc("fs/readFile", json!({"path":path}), &format!("files:{slot}:read:{id}"));
    }
  }
  pub fn file_command(&mut self, key: &str, v: &Value, win: &mut Window, cx: &mut Cx) -> bool {
    let f = &mut self.panels.files;
    match key {
      "file-refresh" => self.files_root(win, cx, true),
      "file-tree" => f.tree_open = !f.tree_open,
      "file-source" => f.source = !f.source,
      "file-toggle" => {
        let path = v.text();
        if !f.expanded.remove(path) {
          f.expanded.insert(path.to_owned());
          self.read_directory(path);
        }
      }
      "read" => self.read_file_in_tab(v.text(), win, cx),
      "read-in-panel" => self.select_file_tab(v.text(), win, cx),
      "save" => {
        let doc = &mut f.doc;
        let Some(text) = doc.begin_save(f.editor.read(cx).value().as_ref()) else {
          return true;
        };
        let key = format!("files:{}:write:{}", f.slot, doc.generation);
        let params =
          json!({"path":doc.path,"content":text,"dataBase64":STANDARD.encode(text.as_bytes())});
        self.rpc("fs/writeFile", params, &key);
      }
      _ => return false,
    }
    cx.notify();
    true
  }
  pub fn file_reply(&mut self, key: &str, message: &Value, window: &mut Window, cx: &mut Cx) {
    let Some((slot, key)) = key.split_once(':') else {
      return;
    };
    let Ok(slot) = slot.parse::<u64>() else {
      return;
    };
    let Some((action, id)) = key.split_once(':') else {
      return;
    };
    let Ok(id) = id.parse::<u64>() else {
      return;
    };
    let f = if slot == self.panels.files.slot {
      &mut self.panels.files
    } else if let Some(hidden) = self.panels.hidden_files.get_mut(&slot) {
      hidden
    } else {
      return;
    };
    let data = &message["value"];
    let err = message["error"].text();
    match action {
      "dir" => {
        let Some(dir) = f.dirs.values_mut().find(|d| d.pending == id) else {
          return;
        };
        dir.pending = 0;
        dir.rows = directory_rows(data);
        dir.error = err.to_owned();
      }
      "search" if id == f.search_id => {
        f.matches = data["files"]
          .list()
          .iter()
          .filter_map(|file| {
            let path = file["path"].text();
            child_of(&f.root, path).map(|p| p.to_string_lossy().into_owned())
          })
          .collect();
        if !err.is_empty() {
          self.notice = err.to_owned();
        }
      }
      "read" if id == f.doc.generation => {
        if !err.is_empty() {
          f.doc.error = err.to_owned();
          return;
        }
        let bytes = if let Some(encoded) = data["dataBase64"].as_str() {
          STANDARD.decode(encoded).ok()
        } else {
          data
            .as_str()
            .or(data["content"].as_str())
            .or(data["data"].as_str())
            .map(|s| s.as_bytes().to_vec())
        };
        match bytes.ok_or(()).and_then(|bytes| f.doc.accept(id, bytes)) {
          Ok(Some(text)) => {
            f.editor = editor_for(&f.doc.path, text, window, cx);
          }
          Ok(None) => {}
          Err(()) => {
            f.doc.error = if self.zh {
              "二进制、非 UTF-8 或过大文件，请使用外部编辑器打开。"
            } else {
              "Binary, non-UTF-8 or very large file. Open in an external editor."
            }
            .into();
          }
        }
      }
      "write" if id == f.doc.generation => {
        self.notice = if f.doc.complete_save(id, err.is_empty()) {
          self.tr("Saved", "已保存")
        } else {
          err.to_owned()
        };
      }
      _ => {}
    }
    cx.notify();
  }

  fn tree_rows(&self, parent: &str, depth: usize, rows: &mut Vec<(String, String, usize, bool)>) {
    let f = &self.panels.files;
    let Some(dir) = f.dirs.get(parent) else {
      return;
    };
    if depth > 128 {
      return;
    }
    for (name, is_dir) in &dir.rows {
      let Some(path) = child_of(parent, name) else {
        continue;
      };
      let path = path.to_string_lossy().into_owned();
      rows.push((name.clone(), path.clone(), depth, *is_dir));
      if *is_dir && f.expanded.contains(&path) {
        self.tree_rows(&path, depth + 1, rows);
      }
    }
  }
  fn file_tree(&self, cx: &Cx) -> Div {
    let f = &self.panels.files;
    let c = self.colors;
    let mut tree = column().h_full().min_w_0().border_l_1().border_color(c.light).child(
      row()
        .h(ui_size(40.))
        .px(ui_size(6.))
        .flex_none()
        .child(div().min_w_0().flex_1().child(Input::new(&f.filter).appearance(false)))
        .child(self.tool("refresh-dir", "RefreshCw", cmd("file-refresh"), cx).size(ui_size(24.))),
    );
    let mut rows = vec![];
    if f.query.is_empty() {
      self.tree_rows(&f.root, 0, &mut rows);
    } else {
      for path in &f.matches {
        let short = Path::new(path).strip_prefix(&f.root).unwrap_or(Path::new(path)).to_string_lossy();
        rows.push((short.to_string(), path.clone(), 0, false));
      }
    }
    let git = self.data("files-git")["stdout"]
      .text()
      .lines()
      .filter_map(|s| Some((s.get(3..)?.trim_matches('"'), s.get(..2)?.trim())))
      .collect::<HashMap<_, _>>();
    if rows.is_empty() {
      let error = f.dirs.get(&f.root).map(|d| d.error.as_str()).unwrap_or_default();
      let msg = if !error.is_empty() {
        error.into()
      } else if !f.query.is_empty() {
        self.t("No results")
      } else {
        self.tr("No files", "没有文件")
      };
      return tree.child(div().p(ui_size(12.)).text_size(ui_size(12.)).text_color(c.muted).child(msg));
    }
    let mut items = Vec::with_capacity(rows.len());
    for (name, path, depth, folder) in rows {
      let rel = Path::new(&path)
        .strip_prefix(&f.root)
        .unwrap_or(Path::new(&path))
        .to_string_lossy()
        .replace('\\', "/");
      let code = git.get(rel.as_str()).copied().unwrap_or("");
      let open = f.expanded.contains(&path);
      let selected = path == f.doc.path;
      let color = match code {
        "A" | "??" => c.success,
        "D" => c.danger,
        "" => c.sub,
        _ => c.accent,
      };
      let detail = f.dirs.get(&path).filter(|_| open).map(|d| d.error.clone()).unwrap_or_default();
      items.push((name, path, depth, folder, open, selected, color, code.to_owned(), detail));
    }
    let view = cx.weak_entity();
    let list = uniform_list("file-tree-list", items.len(), move |range, _, cx| {
      let Ok(result) = view.update(cx, |app, cx| {
        range
          .map(|i| {
            let (name, path, depth, folder, open, selected, color, code, error) = &items[i];
            app
              .button(
                format!("file-{i}"),
                command(if *folder { "file-toggle" } else { "read" }, json!(path)),
                cx,
              )
              .w_full()
              .min_w_0()
              .h(ui_size(26.))
              .gap(ui_size(4.))
              .pl(ui_size(6. + *depth as f32 * 12.))
              .pr(ui_size(5.))
              .when(*selected, |d| d.bg(c.hover))
              .when(*folder, |d| {
                d.child(icon(if *open { "ChevronDown" } else { "ChevronRight" }, 11.).text_color(c.muted))
              })
              .when(!*folder, |d| d.child(div().w(ui_size(11.)).flex_none()))
              .child(if *folder {
                icon(if *open { "FolderOpen" } else { "Folder" }, 14.).text_color(if error.is_empty() {
                  *color
                } else {
                  c.danger
                })
              } else {
                file_icon(name, 14., c.dark)
              })
              .child(label(name.clone()).flex_1().text_color(*color).text_size(ui_size(12.)).text_left())
              .when(!code.is_empty(), |d| {
                d.child(div().text_color(*color).text_size(ui_size(10.)).child(code.clone()))
              })
          })
          .collect::<Vec<_>>()
      }) else {
        return vec![];
      };
      result
    })
    .min_h_0()
    .flex_1();
    tree = tree.child(list);
    tree
  }
  pub(super) fn file_view(&self, win: &Window, cx: &Cx) -> Div {
    let f = &self.panels.files;
    let c = self.colors;
    let path = Path::new(&f.doc.path);
    let title = if f.doc.path.is_empty() {
      "/".into()
    } else {
      path.strip_prefix(&f.root).unwrap_or(path).to_string_lossy().replace(['\\', '/'], " / ")
    };
    let mut top = row()
      .h(ui_size(39.))
      .flex_none()
      .px(ui_size(8.))
      .gap(ui_size(4.))
      .border_b_1()
      .border_color(c.light)
      .child(label(title).flex_1().text_size(ui_size(12.)).text_color(c.sub));
    if f.doc.markdown() && f.doc.saved.is_some() {
      top = top.child(
        self
          .button("source", cmd("file-source"), cx)
          .border_1()
          .border_color(c.light)
          .text_size(ui_size(12.))
          .child(if f.source {
            self.tr("View rendered", "查看预览")
          } else {
            self.tr("View source", "查看源码")
          }),
      );
    }
    if self.editor_dirty(cx) {
      top = top.child(
        self
          .solid_button("save", cmd("save"), cx)
          .bg(c.fg)
          .text_color(c.surface)
          .child(self.t(if f.doc.pending.is_some() { "Saving…" } else { "Save" })),
      );
    }
    top = top.child(
      self.tool("toggle-tree", "ListTree", cmd("file-tree"), cx).when(f.tree_open, |d| d.bg(c.hover)),
    );
    if !f.doc.path.is_empty() {
      top = top
        .child(self.tool(
          "reveal-file",
          "FolderOpen",
          run("api", json!(["showItemInFolder", f.doc.path])),
          cx,
        ))
        .child(self.tool("open-file", "ArrowUpRight", run("api", json!(["openPath", f.doc.path])), cx));
    }
    let mut pane = column().flex_1().min_w_0().h_full().overflow_hidden();
    if f.doc.path.is_empty() {
      pane = pane
        .items_center()
        .justify_center()
        .text_color(c.muted)
        .gap(ui_size(10.))
        .child(icon("Folder", 30.))
        .child(div().font_weight(FontWeight::MEDIUM).text_color(c.fg).child(self.t("Open file")))
        .child(
          div()
            .max_w(ui_size(130.))
            .text_center()
            .text_size(ui_size(13.))
            .child(self.tr("Select a file from the workspace tree", "从工作区目录树中选择文件")),
        );
    } else if !f.doc.error.is_empty() {
      pane = pane.p(ui_size(16.)).text_color(c.danger).child(f.doc.error.clone());
    } else if let Some(source) = image_source(&f.doc.path) {
      pane = pane.child(
        self
          .button("preview-file", command("preview-image", json!(f.doc.path)), cx)
          .size_full()
          .child(img(source).size_full().object_fit(ObjectFit::Contain)),
      );
    } else if f.doc.saved.is_none() {
      pane = pane.p(ui_size(18.)).text_color(c.muted).child(self.t("Loading…"));
    } else if !f.source && f.doc.markdown() {
      let text = f.editor.read(cx).value();
      pane = pane.child(
        div().id("rendered-md").overflow_y_scroll().size_full().p(ui_size(15.)).child(self.markdown(
          format!("preview-{}", f.doc.generation).into(),
          text.as_ref(),
          win,
        )),
      );
    } else {
      pane = pane
        .font_family(shell::MONO)
        .text_size(ui_size(13.))
        .child(Editor::new(&f.editor).appearance(false).size_full());
    }
    let mut body = row().items_stretch().flex_1().min_h_0().child(pane);
    if f.tree_open {
      body = body
        .child(div().id("tree-resizer").w(ui_size(4.)).flex_none().cursor_col_resize().on_mouse_down(
          MouseButton::Left,
          cx.listener(|app, event: &MouseDownEvent, _, cx| {
            app.panels.files.drag = Some((f32::from(event.position.x), app.panels.files.tree_ratio));
            cx.stop_propagation();
          }),
        ))
        .child(self.file_tree(cx).w(relative(f.tree_ratio)).flex_none());
    }
    column().flex_1().min_h_0().child(top).child(body)
  }
}

#[cfg(test)]
mod tests {
  use super::{Document, child_of, directory_rows, json};
  #[test]
  fn only_the_visible_file_accepts_completed_reads_and_writes() {
    let mut file = Document::default();
    file.select("old.rs");
    let first = file.generation;
    file.select("next.rs");
    let id = file.generation;
    assert_eq!(file.accept(first, b"lost".to_vec()), Ok(None));
    assert_eq!(file.accept(id, b"\xef\xbb\xbfline\r\n".to_vec()), Ok(Some("line\n".into())));
    assert_eq!(file.begin_save("two\n"), Some("\u{feff}two\r\n".into()));
    assert!(file.begin_save("three").is_none());
    assert!(!file.complete_save(first, true));
    assert!(file.complete_save(id, true));
    assert_eq!(file.saved.as_deref(), Some("two\n"));
    assert!(file.begin_save("three").is_some());
    assert!(!file.complete_save(id, false));
    assert_eq!(file.saved.as_deref(), Some("two\n"));
    assert!(file.accept(id, vec![255, 255]).is_err());
    assert!(file.accept(id, vec![0]).is_err());
  }
  #[test]
  fn entries_keep_the_selected_root() {
    let rows = directory_rows(
      &json!({"entries":[{"fileName":"foo"},{"fileName":"../escape"},{"fileName":"bar","isDirectory":true},{"fileName":".."}]}),
    );
    assert_eq!(rows, vec![("bar".into(), true), ("foo".into(), false)]);
    assert!(child_of("here", "../away").is_none());
    assert!(child_of("here", "sub/inside").is_some());
  }
}
