use super::*;
use serde::{Deserialize, Serialize};

#[derive(Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub(super) struct Tab {
  pub id: u64,
  pub kind: String,
  #[serde(default, skip_serializing_if = "String::is_empty")]
  pub file_path: String,
}

#[derive(Default)]
pub(super) struct Tabs {
  pub items: Vec<Tab>,
  pub active: u64,
  next: u64,
  restored: bool,
  drag: Option<(u64, f32)>,
}

fn multiple(kind: &str) -> bool {
  matches!(kind, "files" | "terminal")
}
impl Tabs {
  fn restore(value: &Value) -> Self {
    let mut tabs = Self { restored: true, ..Default::default() };
    for raw in value["tabs"].list() {
      let Ok(mut tab) = serde_json::from_value::<Tab>(raw.clone()) else {
        continue;
      };
      if tab.id == 0
        || tab.id > i32::MAX as u64
        || !KINDS.iter().any(|(k, _, _)| *k == tab.kind)
        || tabs.items.iter().any(|it| it.id == tab.id || !multiple(&tab.kind) && tab.kind == it.kind)
      {
        continue;
      }
      if tab.kind != "files" || !Path::new(&tab.file_path).is_absolute() {
        tab.file_path.clear();
      }
      tabs.next = tabs.next.max(tab.id);
      tabs.items.push(tab);
    }
    tabs.active = value["activeId"]
      .as_u64()
      .filter(|id| tabs.items.iter().any(|t| t.id == *id))
      .or_else(|| tabs.items.first().map(|t| t.id))
      .unwrap_or(0);
    tabs
  }
  fn open(&mut self, key: &str) -> u64 {
    if !multiple(key)
      && let Some(tab) = self.items.iter().find(|t| t.kind == key)
    {
      return tab.id;
    }
    self.next += 1;
    self.items.push(Tab { id: self.next, kind: key.to_string(), ..Default::default() });
    self.next
  }
  fn close(&mut self, id: u64) {
    if let Some(i) = self.items.iter().position(|t| t.id == id) {
      self.items.remove(i);
      if self.active == id {
        self.active = self.items.get(i.saturating_sub(1)).map_or(0, |t| t.id);
      }
    }
  }
  fn reorder(&mut self, from: u64, to: u64) -> bool {
    if from == to {
      return false;
    }
    let Some(i) = self.items.iter().position(|t| t.id == from) else {
      return false;
    };
    let tab = self.items.remove(i);
    let j = self.items.iter().position(|t| t.id == to).unwrap_or(self.items.len());
    self.items.insert(j, tab);
    i != j
  }
}

impl Desktop {
  pub(super) fn save_tabs(&self) {
    let t = &self.panels.tabs;
    self.act("preference", json!(["panel.tabs.v2",{"activeId":t.active,"tabs":t.items}]));
  }
  pub fn stop_tab_drag(&mut self) {
    self.panels.tabs.drag = None;
  }
  pub fn sync_panel_selection(&mut self, win: &mut Window, cx: &mut Cx) {
    if self.surface != Surface::Main || !self.ready() {
      return;
    }
    if !self.panels.tabs.restored {
      self.panels.tabs = Tabs::restore(&self.state["preferences"]["panel.tabs.v2"]);
    }
    let active = self.panels.tabs.active;
    if self.ui()["rightOpen"].flag() && active != 0 && self.panels.current.is_empty() {
      self.select_tab(active, win, cx);
    }
    if self.ui()["bottomOpen"].flag() {
      if !self.panels.terminals.contains_key(&0) {
        self.start_terminal(0, win, cx);
      }
    } else {
      self.close_terminal(0);
    }
  }
  pub fn open_panel(&mut self, key: &str, window: &mut Window, cx: &mut Cx) {
    if !KINDS.iter().any(|(id, _, _)| *id == key) {
      return;
    }
    let id = self.panels.tabs.open(key);
    self.select_tab(id, window, cx);
  }
  pub(super) fn select_tab(&mut self, id: u64, window: &mut Window, cx: &mut Cx) {
    self.select_tab_with_url(id, None, window, cx);
  }
  pub fn open_preview_url(&mut self, url: &str, win: &mut Window, cx: &mut Cx) {
    let id = self.panels.tabs.open("browser");
    self.select_tab_with_url(id, Some(url), win, cx);
  }
  fn select_tab_with_url(&mut self, id: u64, url: Option<&str>, window: &mut Window, cx: &mut Cx) {
    let Some(tab) = self.panels.tabs.items.iter().find(|t| t.id == id).cloned() else {
      return;
    };
    self.panels.tabs.active = id;
    self.panels.current = tab.kind.clone();
    self.act("selectPanel", json!([tab.kind]));
    self.save_tabs();
    match tab.kind.as_str() {
      "terminal" => {
        if !self.results.contains_key("terminal-title") {
          self.results.insert("terminal-title".into(), Value::Null);
          self.rpc(
            "command/exec",
            json!({"command":strings()["shellTitleCommand"],"timeoutMs":5000}),
            "terminal-title",
          );
        }
        if let Some(term) = self.panels.terminals.get(&id) {
          term.focus.focus(window, cx);
        } else {
          self.start_terminal(id, window, cx);
        }
      }
      "browser" => {
        if let Some(address) = url {
          self.browse(address, window, cx);
        } else if self.panels.browser.is_none() {
          let url = self.state["preferences"]["browser.url"].text().to_owned();
          if !url.is_empty() {
            self.browse(&url, window, cx);
          }
        }
        self.panels.address.update(cx, |s, cx| s.focus(window, cx));
      }
      "sidechat" => self.panels.side.update(cx, |s, cx| s.focus(window, cx)),
      "files" => {
        if self.panels.files.slot != id {
          let mut next =
            self.panels.hidden_files.remove(&id).unwrap_or_else(|| files::Files::new(window, cx));
          next.slot = id;
          let old = std::mem::replace(&mut self.panels.files, next);
          if old.slot != 0 {
            self.panels.hidden_files.insert(old.slot, old);
          }
        }
        self.files_root(window, cx, false);
        if !tab.file_path.is_empty() && self.panels.files.path().is_empty() {
          self.read_file_in_tab(&tab.file_path, window, cx);
        }
      }
      "review" => self.review(),
      _ => {}
    }
    cx.notify();
  }
  pub(super) fn select_file_tab(&mut self, path: &str, window: &mut Window, cx: &mut Cx) {
    let tabs = &self.panels.tabs;
    let mut files = tabs.items.iter().filter(|t| t.kind == "files");
    let existing = files
      .clone()
      .find(|t| t.file_path == path)
      .or_else(|| if files.clone().count() == 1 && !self.editor_dirty(cx) { files.next() } else { None });
    if let Some(tab) = existing {
      self.select_tab(tab.id, window, cx);
    } else {
      self.open_panel("files", window, cx);
    }
    self.read_file_in_tab(path, window, cx);
  }
  pub(super) fn close_tab(&mut self, win: &mut Window, cx: &mut Cx) {
    let id = self.panels.tabs.active;
    match self.panels.current.as_str() {
      "files" => {
        if !self.can_leave("close-tab", "", win, cx) {
          return;
        }
        self.panels.files = files::Files::new(win, cx);
      }
      "terminal" => self.close_terminal(id),
      "browser" => {
        self.panels.browser = None;
        self.panels.web.url.clear();
        self.panels.web.title.clear();
        self.panels.web.reset();
        self.panels.web.zoom = 100;
        self.panels.web.loading = false;
      }
      _ => {}
    }
    self.panels.tabs.close(id);
    let next = self.panels.tabs.active;
    self.panels.current.clear();
    if next == 0 {
      self.save_tabs();
      self.act("ui", json!([{"rightOpen":false,"rightExpanded":false}]));
    } else {
      self.select_tab(next, win, cx);
    }
  }
  pub(super) fn tabs_view(&self, cx: &Cx) -> Stateful<Div> {
    let c = self.colors;
    let mut strip = row().id("tabs").h_full().min_w_0().flex_1().overflow_x_scroll().gap(ui_size(3.));
    for tab in &self.panels.tabs.items {
      let Some((_, name, glyph)) = KINDS.iter().find(|(key, _, _)| tab.kind == *key) else {
        continue;
      };
      let id = tab.id;
      let selected = id == self.panels.tabs.active;
      let title = match tab.kind.as_str() {
        "files" => Path::new(&tab.file_path)
          .file_name()
          .and_then(|s| s.to_str())
          .map(str::to_owned)
          .unwrap_or_else(|| self.t("Open file")),
        "browser" if self.panels.web.title.is_empty() => self.t("New tab"),
        "browser" => self.panels.web.title.clone(),
        "terminal" => {
          let output = self.data("terminal-title");
          output["stdout"]
            .as_str()
            .or_else(|| output["output"].as_str())
            .map(str::trim)
            .filter(|v| !v.is_empty())
            .map(str::to_owned)
            .unwrap_or_else(|| self.t(name))
        }
        _ => self.t(name),
      };
      let tooltip = title.clone();
      let dirty = if self.panels.files.slot == id {
        self.editor_dirty(cx)
      } else {
        self.panels.hidden_files.get(&id).is_some_and(|f| f.dirty(cx))
      };
      strip = strip.child(
        self
          .button(format!("panel-tab-{id}"), command("switch-panel", json!(id)), cx)
          .tooltip(move |win, cx| gpui_component::tooltip::Tooltip::new(tooltip.clone()).build(win, cx))
          .on_mouse_down(
            MouseButton::Left,
            cx.listener(move |app, e: &MouseDownEvent, _, _| {
              app.panels.tabs.drag = Some((id, f32::from(e.position.x)))
            }),
          )
          .on_mouse_up(
            MouseButton::Left,
            cx.listener(move |app, e: &MouseUpEvent, _, cx| {
              if let Some((from, x)) = app.panels.tabs.drag.take()
                && (x - f32::from(e.position.x)).abs() > 4.
                && app.panels.tabs.reorder(from, id)
              {
                app.save_tabs();
                cx.notify();
              }
            }),
          )
          .child(if tab.kind == "files" && !tab.file_path.is_empty() {
            file_icon(&title, 14., c.dark)
          } else {
            icon(glyph, 14.)
          })
          .text_size(ui_size(12.))
          .when(dirty, |b| b.child(div().rounded_full().size(ui_size(5.)).bg(c.accent)))
          .when(selected, |s| {
            s.bg(c.hover)
              .child(label(title).max_w(ui_size(125.)))
              .child(self.tool("close-tab", "X", cmd("close-tab"), cx).size(ui_size(18.)))
          }),
      );
    }
    // Only the unused part of the tab strip is a window drag target.
    strip.child(crate::layout::drag_surface()).on_mouse_up(
      MouseButton::Left,
      cx.listener(move |app, _, _, cx| {
        if let Some((from, _)) = app.panels.tabs.drag.take()
          && app.panels.tabs.reorder(from, 0)
        {
          app.save_tabs();
          cx.notify();
        }
      }),
    )
  }
}

#[cfg(test)]
mod tests {
  use super::{Tabs, json};
  #[test]
  fn independent_files_and_terminals_survive_reordering_and_restore() {
    let mut tabs = Tabs::default();
    let files = tabs.open("files");
    let term = tabs.open("terminal");
    let second = tabs.open("files");
    let review = tabs.open("review");
    assert_eq!(tabs.open("review"), review);
    assert_ne!(tabs.open("terminal"), term);
    assert!(tabs.reorder(second, files));
    tabs.active = files;
    tabs.close(files);
    assert_eq!(tabs.active, second);
    let next = Tabs::restore(&json!({"activeId":tabs.active,"tabs":tabs.items}));
    assert_eq!(next.items.len(), 4);
    assert_eq!(next.active, second);
    assert_eq!(next.items[0].id, second);
  }
}
