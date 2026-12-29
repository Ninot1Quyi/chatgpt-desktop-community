use crate::{desktop::*, terminal::Terminal};
use base64::{Engine, engine::general_purpose::STANDARD};
use gpui_component::input::{Editor, EditorState};
use std::{path::Path, rc::Rc};

mod annotations;
mod browser;
mod files;
pub use files::file_icon;
mod review;
mod summary;
mod tabs;

pub const KINDS: &[(&str, &str, &str)] = &[
  ("review", "Review", "IconReview"),
  ("files", "Files", "IconPanelFiles"),
  ("sidechat", "Side chat", "IconSideChat"),
  ("browser", "Browser", "IconPanelBrowser"),
  ("terminal", "Terminal", "IconPanelTerminal"),
  ("output", "Output", "List"),
  ("context", "Context", "BookOpen"),
];

#[cfg(test)]
pub fn decode(value: &Value) -> String {
  if let Some(bytes) = value["dataBase64"].as_str().and_then(|text| STANDARD.decode(text).ok()) {
    return String::from_utf8_lossy(&bytes).into_owned();
  }
  value
    .as_str()
    .or_else(|| value["content"].as_str())
    .or_else(|| value["data"].as_str())
    .unwrap_or_default()
    .into()
}

pub struct Panels {
  tabs: tabs::Tabs,
  hidden_files: std::collections::HashMap<u64, files::Files>,
  pub current: String,
  pub terminals: std::collections::HashMap<u64, Terminal>,
  pub browser: Option<Rc<browser::Browser>>,
  pub address: Entity<InputState>,
  pub web: annotations::Tools,
  pub files: files::Files,
  pub review: review::Review,
  pub width: f32,
  sending: Option<String>,
  pub side: Entity<TextareaState>,
  pub instructions: Entity<TextareaState>,
}
impl Panels {
  pub fn active_tab(&self) -> u64 {
    self.tabs.active
  }
  pub fn new(window: &mut Window, cx: &mut Cx) -> Self {
    let address = cx.new(|cx| InputState::new(window, cx).placeholder("https://"));
    let side = cx.new(|cx| TextareaState::new(window, cx).auto_grow(2, 6).submit_on_enter(true));
    let files = files::Files::new(window, cx);
    cx.subscribe_in(&address, window, |app, field, event: &InputEvent, win, cx| {
      if matches!(event, InputEvent::PressEnter { .. }) {
        let address = field.read(cx).value().to_string();
        app.browse(&address, win, cx);
      }
    })
    .detach();
    cx.subscribe_in(&side, window, |app, _, event: &InputEvent, win, cx| {
      if matches!(event, InputEvent::PressEnter { shift: false, .. }) {
        app.send_side(win, cx);
      }
    })
    .detach();
    let instructions = cx.new(|cx| TextareaState::new(window, cx).rows(8));
    Self {
      tabs: Default::default(),
      hidden_files: Default::default(),
      current: String::new(),
      terminals: Default::default(),
      browser: None,
      address,
      web: annotations::Tools::new(window, cx),
      side,
      files,
      review: Default::default(),
      instructions,
      width: 360.,
      sending: None,
    }
  }
}
impl Desktop {
  pub fn check_workspace(&mut self, window: &mut Window, cx: &mut Cx) {
    self.results.remove("git");
    if self.state["draftProject"].is_string() || !self.active().is_empty() {
      self.client.call("workspaceGit", json!([self.cwd(), self.active().is_empty()]), "git");
    }
    if self.ui()["rightOpen"].flag() {
      match self.panels.current.as_str() {
        "review" => self.review(),
        "files" => self.files_root(window, cx, false),
        _ => {}
      }
    }
  }
  fn send_side(&mut self, _: &mut Window, cx: &mut Cx) {
    let text = self.panels.side.read(cx).value().to_string();
    if text.trim().is_empty() || self.panels.sending.is_some() {
      return;
    }
    self.client.call("sendSide", json!([text.trim()]), "side-sent");
    self.panels.sending = Some(text);
    cx.notify();
  }
  pub fn toggle_bottom(&self) -> Intent {
    set(json!({"bottomOpen":!self.ui()["bottomOpen"].flag()}))
  }
  pub fn panel_command(&mut self, key: &str, v: &Value, win: &mut Window, cx: &mut Cx) -> bool {
    match key {
      "right" => {
        if self.ui()["rightOpen"].flag() {
          self.act("ui", json!([{"rightOpen":false}]));
        } else if self.panels.tabs.active != 0 {
          self.select_tab(self.panels.tabs.active, win, cx);
        } else {
          self.act("ui", json!([{"rightOpen":true}]));
        }
      }
      "switch-panel" => self.select_tab(v.as_u64().unwrap_or_default(), win, cx),
      "close-tab" => self.close_tab(win, cx),
      "restart-terminal" => self.start_terminal(v.as_u64().unwrap_or_default(), win, cx),
      "side-send" => self.send_side(win, cx),
      "review" => self.review(),
      "browser-go" => {
        let addr = self.panels.address.read(cx).value().to_string();
        self.browse(&addr, win, cx);
      }
      "browser-zoom" => {
        let zoom = if v == 0 {
          100
        } else {
          (self.panels.web.zoom as i64 + v.as_i64().unwrap_or_default()).clamp(25, 200) as u16
        };
        if let Some(b) = &self.panels.browser {
          match b.view.zoom(zoom as f64 / 100.) {
            Ok(()) => self.panels.web.zoom = zoom,
            Err(e) => self.notice = e.to_string(),
          }
        }
      }
      "browser-back" | "browser-forward" | "browser-reload" => {
        if key == "browser-reload" && self.panels.web.loading {
          if let Some(b) = &self.panels.browser {
            let _ = crate::browser_host::stop(&b.view);
          }
          self.panels.web.loading = false;
          return true;
        }
        if let Some(b) = &self.panels.browser {
          let result = match key {
            "browser-back" => b.view.go_back(),
            "browser-forward" => b.view.go_forward(),
            _ => b.view.reload(),
          };
          if let Err(e) = result {
            self.notice = e.to_string();
          }
        }
      }
      _ => {
        return self.file_command(key, v, win, cx)
          || self.review_command(key, v, win, cx)
          || self.annotation_command(key, v, win, cx);
      }
    }
    true
  }
  pub fn panel_reply(&mut self, key: &str, success: bool, win: &mut Window, cx: &mut Cx) {
    if key == "side-sent" {
      let sent = self.panels.sending.take();
      if success && sent.as_deref() == Some(self.panels.side.read(cx).value().as_ref()) {
        self.panels.side.update(cx, |s, cx| s.set_value("", win, cx));
      }
    }
  }

  pub fn bottom_view(&self, _: &mut Window, cx: &Cx) -> Div {
    let c = self.colors;
    column()
      .h(ui_size(280.))
      .flex_none()
      .border_t_1()
      .border_color(c.light)
      .child(
        row()
          .h(ui_size(37.))
          .px(ui_size(12.))
          .gap(ui_size(6.))
          .text_size(ui_size(13.))
          .child(icon("SquareTerminal", 16.))
          .child(strings()["shellLabel"].text().to_string())
          .child(space())
          .child(self.tool("new-terminal", "Plus", Intent::Panel("terminal"), cx))
          .child(self.tool("close-bottom", "X", set(json!({"bottomOpen":false})), cx)),
      )
      .child(self.terminal_view(0, cx))
  }
  pub fn panel_header(&self, cx: &Cx) -> Div {
    row()
      .h(ui_size(46.))
      .px(ui_size(8.))
      .flex_none()
      .gap(ui_size(3.))
      .child(self.tabs_view(cx))
      .child(self.tool("add-tab", "Plus", menu("tabs"), cx))
      .child(self.tool(
        "resize-panel",
        if self.ui()["rightExpanded"].flag() { "Minimize2" } else { "Maximize2" },
        set(json!({"rightExpanded":!self.ui()["rightExpanded"].flag()})),
        cx,
      ))
      .child(self.header_panels(cx))
  }
  pub fn panel_view(&self, window: &mut Window, cx: &Cx) -> Div {
    let mut panel = column().min_h_0().flex_1().min_w_0().overflow_hidden();
    panel = match self.panels.current.as_str() {
      "terminal" => panel.child(self.terminal_view(self.panels.tabs.active, cx)),
      "browser" => panel.child(self.browser_view(cx)),
      "review" => panel.child(self.review_view(cx)),
      "files" => panel.child(self.file_view(window, cx)),
      "sidechat" => panel.child(self.side_chat_view(cx)),
      "context" | "output" => panel.child(self.context_view(cx)),
      _ => {
        let ink = if self.colors.dark { self.colors.fg } else { black() };
        let c = self.colors;
        let mut list = column()
          .w_full()
          .max_w(ui_size(576.))
          .p(ui_size(20.))
          .gap(ui_size(4.))
          .my_auto()
          .mx_auto()
          .flex_none();
        for action in self.state["panelActions"]["empty"].list() {
          let Some(&(id, name, glyph)) = KINDS.iter().find(|(id, _, _)| action["kind"] == *id) else {
            continue;
          };
          list = list.child(
            self
              .control(format!("new-{id}"), Intent::Panel(id), cx)
              .justify_start()
              .h(ui_size(40.))
              .gap(ui_size(8.))
              .px(ui_size(10.))
              .text_size(ui_size(13.))
              .rounded(ui_size(10.))
              .bg(ink.opacity(0.03))
              .hover(move |d| d.bg(ink.opacity(0.08)))
              .child(icon(glyph, 16.).text_color(c.sub))
              .child(label(self.t(name)).flex_1())
              .when_some(action["hint"].as_str().filter(|s| !s.is_empty()), |b, hint| {
                b.child(
                  label(hint.to_owned())
                    .text_size(ui_size(12.))
                    .line_height(ui_size(12.))
                    .text_color(c.sub)
                    .bg(ink.opacity(0.065))
                    .rounded(ui_size(10.))
                    .px(ui_size(6.))
                    .py(ui_size(2.)),
                )
              }),
          );
        }
        panel.child(column().id("new-panel").overflow_y_scroll().size_full().p(ui_size(8.)).child(list))
      }
    };
    panel
  }
}
