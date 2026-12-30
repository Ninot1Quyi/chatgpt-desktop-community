pub(crate) use crate::{Surface, shell, ui::*};
use crate::{
  host::{Backend, Client},
  workspace_panels::Panels,
};
pub(crate) use gpui::{prelude::*, *};
pub(crate) use gpui_component::input::{Input, InputEvent, InputState, Textarea, TextareaState};
pub(crate) use serde_json::{Value, json};
use std::{
  collections::{HashMap, HashSet},
  sync::Arc,
  time::Instant,
};

pub type Cx<'a> = Context<'a, Desktop>;
pub type Button = Stateful<Div>;

#[derive(Clone)]
pub enum Intent {
  Disabled,
  State(&'static str, Value),
  Command(&'static str, Value),
  Menu(&'static str, Value),
  Panel(&'static str),
}
pub fn run(action: &'static str, args: Value) -> Intent {
  Intent::State(action, args)
}
pub fn cmd(key: &'static str) -> Intent {
  Intent::Command(key, Value::Null)
}
pub fn command(key: &'static str, value: Value) -> Intent {
  Intent::Command(key, value)
}
pub fn menu(key: &'static str) -> Intent {
  Intent::Menu(key, Value::Null)
}
pub fn set(value: Value) -> Intent {
  run("ui", json!([value]))
}

pub struct Popup {
  pub name: &'static str,
  pub value: Value,
  pub point: Point<Pixels>,
  pub flyout: Option<crate::projects_navigation::Flyout>,
}
pub struct Desktop {
  pub surface: Surface,
  pub pinned: bool,
  zoom: u16,
  pub inspector: bool,
  pub shortcuts: crate::shortcuts::Shortcuts,
  pub client: Client,
  pub state: Value,
  pub turns: Vec<Value>,
  pub colors: Colors,
  pub lighting: crate::agent_light::Lighting,
  pub contrast: Entity<gpui_component::slider::SliderState>,
  pub voice: crate::conversations::Voice,
  pub zh: bool,
  pub editor: Entity<TextareaState>,
  pub search: Entity<InputState>,
  pub field: Entity<InputState>,
  pub focus: FocusHandle,
  pub popup: Option<Popup>,
  pub modal: Option<(String, Value)>,
  pub nav: crate::projects_navigation::Navigation,
  pub sidebar_state: crate::projects_navigation::SidebarState,
  pub expanded: HashSet<String>,
  pub results: HashMap<String, Value>,
  pub compose: crate::conversations::Composer,
  pub answers: crate::conversations::Answers,
  pub attachments: Vec<String>,
  pub section: String,
  pub history: crate::settings::History,
  pub panels: Panels,
  pub profile_window: Option<std::rc::Rc<crate::agent_runtimes::ProfileWindow>>,
  pub local_avatar: Option<ImageSource>,
  pub choosing_avatar: bool,
  pub confirm_cli: Option<String>,
  pub notice: String,
  pub scroll: ListState,
  pub find: crate::conversations::Find,
  pub following: bool,
  pub message_press: Option<Point<Pixels>>,
  pub settings_scroll: ScrollHandle,
  pub thread_to_open: Option<String>,
  pub refresh_at: Instant,
  pub layout: crate::layout::Layout,
  pub query: String,
  pub search_open: bool,
}

impl Desktop {
  /// WebView2 pumps native messages while creating a controller. The GPUI
  /// application must not be borrowed during that nested event loop.
  pub fn mount_child(
    &self,
    window: &Window,
    cx: &mut Cx,
    build: impl FnOnce(&raw_window_handle::WindowHandle<'_>) -> wry::Result<wry::WebView> + 'static,
    ready: impl FnOnce(&mut Self, wry::WebView, &mut Window, &mut Cx) + 'static,
  ) {
    use raw_window_handle::HasWindowHandle;
    cx.spawn_in(window, async move |this, cx| {
      let Ok(Some(raw)) = this.update_in(cx, |_, window, _| {
        HasWindowHandle::window_handle(&*window).ok().map(|handle| handle.as_raw())
      }) else {
        return;
      };
      // Still on the UI thread, with no yield between looking up the live
      // parent and handing it to the platform child-view constructor.
      let child = build(&unsafe { raw_window_handle::WindowHandle::borrow_raw(raw) });
      let _ = this.update_in(cx, |app, window, cx| {
        match child {
          Ok(view) => ready(app, view, window, cx),
          Err(e) => app.notice = e.to_string(),
        }
        cx.notify();
      });
    })
    .detach();
  }
  pub fn new(
    backend: Arc<Backend>,
    surface: Surface,
    thread: Option<String>,
    window: &mut Window,
    cx: &mut Cx,
  ) -> Self {
    let (client, rx) = backend.connect(match surface {
      Surface::Main => "main",
      Surface::Quick => "quick",
      Surface::Hotkey => "hotkey",
    });
    let editor = cx.new(|cx| {
      TextareaState::new(window, cx)
        .auto_grow(if surface == Surface::Hotkey { 1 } else { 2 }, 10)
        .submit_on_enter(true)
        .placeholder("Do anything")
    });
    let field = cx.new(|cx| InputState::new(window, cx));
    let search = cx.new(|cx| InputState::new(window, cx).placeholder("Search"));
    cx.subscribe_in(&editor, window, |app, _, event: &InputEvent, win, cx| {
      if let InputEvent::PressEnter { shift: false, .. } = event {
        app.send_message(win, cx);
      }
      if matches!(event, InputEvent::Change) {
        app.composer_changed(cx);
        cx.notify();
      }
    })
    .detach();
    cx.subscribe_in(&search, window, |app, input, event: &InputEvent, _, cx| {
      if matches!(event, InputEvent::Change) {
        app.query = input.read(cx).value().to_string();
        if app.search_open {
          app.act("setSearchTerm", json!([app.query]));
        }
        cx.notify();
      }
    })
    .detach();
    cx.subscribe_in(&field, window, |app, input, event: &InputEvent, win, cx| {
      if matches!(event, InputEvent::PressEnter { .. }) {
        if app.popup.as_ref().is_some_and(|p| p.name == "cwd") {
          app.choose_first_project(win, cx);
        } else {
          app.confirm(win, cx);
        }
      }
      if matches!(event, InputEvent::Change) {
        if app.modal.as_ref().is_some_and(|(key, _)| key == "commands") {
          app.search_commands(input.read(cx).value().as_ref());
        }
        cx.notify();
      }
    })
    .detach();
    cx.spawn_in(window, async move |this, cx| {
      while let Ok(message) = rx.recv().await {
        if this
          .update_in(cx, |app, window, cx| {
            app.receive(message, window, cx);
            for _ in 0..64 {
              if let Ok(msg) = rx.try_recv() {
                app.receive(msg, window, cx);
              } else {
                break;
              }
            }
            cx.notify();
          })
          .is_err()
        {
          break;
        }
      }
    })
    .detach();
    cx.observe_window_activation(window, |app, window, cx| {
      // Offscreen tests drive visibility explicitly. A late focus event
      // from the OS must not override the scenario's foreground state.
      #[cfg(all(feature = "visual-tests", debug_assertions))]
      if crate::visual::enabled() {
        return;
      }
      let active = window.is_window_active();
      if !active && app.surface == Surface::Hotkey && !app.pinned {
        app.surface.hide(window, cx);
      }
      if active {
        app.client.activated();
      }
      app.act("visibility", json!([!active]));
      if active && app.refresh_at.elapsed().as_secs() >= 10 && app.state["status"] == "ready" {
        app.act("refresh", json!([]));
        app.refresh_at = Instant::now();
      }
    })
    .detach();
    let scroll = ListState::new(0, ListAlignment::Top, px(520.));
    scroll.set_follow_mode(FollowMode::Tail);
    let view = cx.weak_entity();
    scroll.set_scroll_handler(move |event, _, cx| {
      let _ = view.update(cx, |app, cx| {
        if app.following != event.is_following_tail {
          app.following = event.is_following_tail;
          cx.notify();
        }
      });
    });
    cx.on_release(|app, _| {
      app.stop_voice();
      app.stop_terminal();
    })
    .detach();
    let focus = cx.focus_handle();
    focus.focus(window, cx);
    Self {
      client,
      surface,
      pinned: surface == Surface::Hotkey,
      zoom: 100,
      inspector: false,
      state: json!({}),
      turns: vec![],
      colors: Colors::from_state(&Value::Null),
      lighting: Default::default(),
      zh: false,
      editor,
      search,
      field,
      focus,
      popup: None,
      modal: None,
      sidebar_state: Default::default(),
      expanded: Default::default(),
      nav: crate::projects_navigation::Navigation::new(window, cx),
      results: Default::default(),
      compose: crate::conversations::Composer::new(window, cx),
      answers: Default::default(),
      attachments: vec![],
      section: "general".into(),
      history: crate::settings::History::new(window, cx),
      panels: Panels::new(window, cx),
      profile_window: None,
      local_avatar: None,
      choosing_avatar: false,
      confirm_cli: None,
      notice: String::new(),
      scroll,
      find: crate::conversations::Find::new(window, cx),
      following: true,
      message_press: None,
      contrast: Self::contrast_slider(cx),
      voice: Default::default(),
      settings_scroll: ScrollHandle::new(),
      thread_to_open: thread,
      refresh_at: Instant::now(),
      layout: Default::default(),
      query: String::new(),
      search_open: false,
      shortcuts: crate::shortcuts::Shortcuts::new(window, cx),
    }
  }

  pub fn t(&self, s: &str) -> String {
    translate(self.zh, s)
  }
  #[cfg(debug_assertions)]
  pub fn sample_badge(&self) -> Div {
    row()
      .flex_none()
      .rounded_full()
      .px(ui_size(9.))
      .h(ui_size(22.))
      .bg(self.colors.under)
      .border_1()
      .border_color(self.colors.border)
      .text_color(self.colors.sub)
      .font_weight(FontWeight::MEDIUM)
      .text_size(ui_size(11.))
      .child(self.tr("Demo · Sample data", "演示模式 · 模拟数据"))
  }
  pub fn tr(&self, en: &str, zh: &str) -> String {
    if self.zh { zh.into() } else { en.into() }
  }
  pub fn ui(&self) -> &Value {
    &self.state["ui"]
  }
  pub fn act(&self, action: &str, args: Value) {
    self.client.action(action, args);
  }
  pub fn api(&self, args: Value, key: &str) {
    self.client.call("api", args, key);
  }
  pub fn rpc(&self, method: &str, params: Value, key: &str) {
    self.api(json!(["rpc", method, params]), key);
  }
  pub fn data(&self, key: &str) -> &Value {
    self.results.get(key).unwrap_or(&Value::Null)
  }
  pub fn active(&self) -> &str {
    self.state["activeThreadId"].text()
  }
  pub fn ui_scale(&self) -> f32 {
    self.zoom as f32 / 100.
  }
  pub fn cwd(&self) -> &str {
    self.state["chat"]["thread"]["cwd"].as_str().unwrap_or(self.state["cwd"].text())
  }
  pub fn title(&self) -> String {
    self.state["sidebarEdits"]["threadNames"][self.active()]
      .as_str()
      .or_else(|| self.state["chat"]["thread"]["name"].as_str())
      .or_else(|| self.state["chat"]["thread"]["preview"].as_str().and_then(|s| s.lines().next()))
      .map(str::to_owned)
      .unwrap_or_else(|| self.t("New chat"))
  }

  fn receive(&mut self, mut message: Value, window: &mut Window, cx: &mut Cx) {
    if message["showMain"].flag() {
      if self.surface == Surface::Main {
        cx.activate(true);
        window.activate_window();
      } else {
        self.execute("show-main", Value::Null, window, cx);
      }
      return;
    }
    if message["quitAfterUpdate"].flag() {
      cx.quit();
      return;
    }
    if message["restoreDraft"].is_object() {
      self.restore_draft(&message["restoreDraft"], window, cx);
      return;
    }
    if message["terminal"].is_object() {
      self.terminal_output(&message["terminal"]);
      return;
    }
    if message["realtime"].is_object() {
      self.realtime(&message["realtime"]);
      return;
    }
    if message["fatal"].is_string() || message["warning"].is_string() {
      self.notice = message["fatal"].as_str().unwrap_or(message["warning"].text()).to_owned();
      eprintln!("Native view error: {}", self.notice);
      return;
    }
    if let Some(tab) = message["panel"].as_str() {
      self.open_panel(tab, window, cx);
    }
    if let Some(reply) = message["reply"].as_str().map(str::to_owned) {
      if matches!(reply.as_str(), "copy-reply" | "copy-markdown")
        && let Some(text) = message["value"].as_str()
      {
        cx.write_to_clipboard(ClipboardItem::new_string(text.to_owned()));
        self.act("toast", json!(["Copied"]));
        return;
      }
      if let Some(key) = reply.strip_prefix("tty:") {
        self.terminal_reply(key, &message, window, cx);
        return;
      }
      if let Some(key) = reply.strip_prefix("review:") {
        self.review_reply(key, message);
        return;
      }
      if let Some(key) = reply.strip_prefix("files:") {
        self.file_reply(key, &message, window, cx);
        return;
      }
      if reply.starts_with("complete:") {
        self.suggestion_reply(&reply, &message, window, cx);
        return;
      }
      if reply.starts_with("voice:") {
        self.voice_reply(&reply, &message, window, cx);
        return;
      }
      if reply.starts_with("goal:") {
        self.goal_reply(&reply, &message, window, cx);
        return;
      }
      if reply == "git" && message["value"]["cwd"] != self.cwd() {
        return;
      }
      if matches!(reply.as_str(), "terminal-title" | "voices") && !message["error"].is_null() {
        return;
      }
      if let Some(error) = message["error"].as_str() {
        self.notice = error.to_owned();
      }
      self.results.insert(reply.clone(), message["value"].take());
      let success = message["error"].is_null();
      self.panel_reply(&reply, success, window, cx);
      if !success {
        return;
      }
      self.settings_reply(&reply, window, cx);
    }
    let Value::Object(mut patch) = message["patch"].take() else {
      return;
    };
    // Decode the small data URL once per change instead of on every animation frame.
    if let Some(photo) = patch.remove("localAvatar") {
      self.local_avatar = crate::conversations::image_source(photo.text());
    }
    let old_theme = self.colors.dark;
    let colors_changed = patch.contains_key("styles") || patch.contains_key("appearance");
    let old_lang = self.zh;
    let was_ready = self.ready();
    let mode = self.state["mode"].clone();
    let before = self.cwd().to_owned();
    if let Some(mut turns) = patch.remove("turns") {
      let reset = turns["reset"].flag();
      if reset {
        self.turns.clear();
      }
      self.turns.resize(turns["length"].as_u64().unwrap_or(0) as usize, Value::Null);
      let count = self.turns.len();
      if reset {
        self.scroll.reset(count);
        self.follow_end();
        self.find.open = false;
        self.find.selected_turn = None;
        self.find.hovered_turn = None;
      } else {
        let old = self.scroll.item_count();
        if old != count {
          self.scroll.splice(old.min(count)..old, count.saturating_sub(old));
        }
      }
      if let Some(changed) = turns["changed"].as_array_mut() {
        for update in changed {
          if let Some(i) = update[0].as_u64().map(|i| i as usize)
            && let Some(slot) = self.turns.get_mut(i)
          {
            *slot = update[1].take();
            if !reset {
              self.scroll.remeasure_items(i..i + 1);
            }
          }
        }
      }
      if self.find.open {
        self.find.reindex(&self.turns);
      }
    }
    if patch.contains_key("waiting") && !self.turns.is_empty() {
      self.scroll.remeasure_items(self.turns.len() - 1..self.turns.len());
    }
    let prefill = patch.get("composerPrefill").filter(|v| v.is_object()).cloned();
    let draft = patch.remove("draft");
    let approvals = patch.contains_key("approvals");
    let opening_settings = !self.ui()["settingsOpen"].flag();
    let settings_request = patch.get("ui").is_some_and(|v| {
      v["settingsOpen"].flag()
        && (opening_settings || self.ui()["settingsSection"] != v["settingsSection"])
    });
    let thread_changed = patch.contains_key("activeThreadId");
    if thread_changed || patch.get("chat").is_some_and(|v| v["plan"]["steps"].list().is_empty()) {
      self.compose.plan_open = false;
    }
    if thread_changed
      || patch
        .get("chat")
        .is_some_and(|v| v["goal"]["objective"] != self.state["chat"]["goal"]["objective"])
    {
      self.compose.goal_open = false;
      self.compose.goal_truncated = false;
    }
    if thread_changed && self.modal.as_ref().is_some_and(|(key, _)| key == "goal") {
      self.modal = None;
    }
    let nav_changed = patch.get("ui").is_some_and(|ui| {
      ui["navView"] != self.ui()["navView"] || ui["pluginsTab"] != self.ui()["pluginsTab"]
    });
    let sidebar_changed =
      thread_changed || patch.contains_key("sidebar") || patch.contains_key("draftProject");
    let newly_connected = self.modal.as_ref().filter(|(k, _)| k == "provider").and_then(|(_, id)| {
      (patch.get("connected")?.list().contains(id) && !self.state["connected"].list().contains(id))
        .then(|| id.text().to_owned())
    });
    self.state.as_object_mut().unwrap().extend(patch);
    if let Some(id) = newly_connected {
      self.refresh_provider(&id, false);
    }
    if sidebar_changed {
      self.sync_sidebar(thread_changed);
    }
    if nav_changed {
      self.nav.reset(window, cx);
    }
    if approvals {
      self.sync_answers(window, cx);
    }
    self.zh = self.ui()["language"] == "zh-CN";
    if nav_changed || old_lang != self.zh {
      self.nav_placeholder(window, cx);
    }
    self.colors = Colors::from_state(&self.state);
    if old_theme != self.colors.dark || colors_changed || (!was_ready && self.ready()) {
      use gpui_component::{Theme, ThemeMode};
      self
        .contrast
        .update(cx, |s, cx| s.set_value(self.state["appearance"]["contrast"].number(50.), window, cx));
      Theme::change(if self.colors.dark { ThemeMode::Dark } else { ThemeMode::Light }, Some(window), cx);
      Theme::update(cx, |theme| {
        theme.colors.muted_foreground = self.colors.fg.opacity(0.32);
        theme.colors.foreground = self.colors.fg;
        theme.colors.background = if shell::BACKGROUND == WindowBackgroundAppearance::Blurred {
          transparent_black()
        } else {
          self.colors.surface
        };
      });
    }
    if settings_request {
      let section = self.ui()["settingsSection"].as_str().unwrap_or("general").to_owned();
      self.select_section(&section, window, cx);
      if opening_settings {
        self.search.update(cx, |s, cx| s.focus(window, cx));
      }
    }
    if old_lang != self.zh || mode != self.state["mode"] || (!was_ready && self.ready()) {
      let prompt = self.t(if self.state["mode"] == "chatgpt" || self.surface == Surface::Hotkey {
        "Message ChatGPT"
      } else {
        "Do anything"
      });
      self.editor.update(cx, |edit, cx| edit.set_placeholder(prompt, window, cx));
      let search_prompt =
        self.t(if self.ui()["settingsOpen"].flag() { "Search settings…" } else { "Search" });
      self.search.update(cx, |edit, cx| edit.set_placeholder(search_prompt, window, cx));
      self
        .panels
        .files
        .filter
        .update(cx, |edit, cx| edit.set_placeholder(self.tr("Search files", "搜索文件"), window, cx));
      self
        .panels
        .side
        .update(cx, |edit, cx| edit.set_placeholder(self.tr("Ask a question…", "提个问题…"), window, cx));
      self.history_placeholder(window, cx);
    }
    if let Some(value) = draft {
      if self.surface == Surface::Hotkey && self.active().is_empty() {
        self.load_draft(&Value::Null, window, cx);
      } else {
        self.load_draft(&value, window, cx);
      }
    }
    if let Some(value) = prefill {
      self.prefill(&value, window, cx);
    }
    if self.ready() && !was_ready {
      if self.surface == Surface::Main {
        self.api(json!(["providerStatus"]), "provider-status");
      }
      if let Some(id) = self.thread_to_open.take() {
        self.act("openThread", json!([id]));
      }
      self.editor.update(cx, |edit, cx| edit.focus(window, cx));
    }
    if self.ui()["updatesOpen"].flag()
      && self.state["updateStatus"]["manualDownload"].flag()
      && self.modal.is_none()
    {
      self.modal = Some(("updates".into(), Value::Null));
      self.focus.focus(window, cx);
      self.api(json!(["providerStatus"]), "provider-status");
    }
    self.sync_panel_selection(window, cx);
    if (before != self.cwd() || thread_changed || (!was_ready && self.ready())) && self.ready() {
      self.check_workspace(window, cx);
    }
  }

  pub fn ready(&self) -> bool {
    self.state["status"] == "ready"
      && self.state["accountChecked"].flag()
      && self.state["externalAuthChecked"].flag()
  }
  pub fn button(&self, id: impl Into<SharedString>, action: Intent, cx: &Cx) -> Button {
    let bg = self.colors.hover;
    let close = matches!(action, Intent::Command("close", _));
    self
      .control(id, action, cx)
      .hover(move |el| if close { el.bg(rgb(0xc42b1c)).text_color(white()) } else { el.bg(bg) })
  }
  pub fn solid_button(&self, id: impl Into<SharedString>, action: Intent, cx: &Cx) -> Button {
    self.control(id, action, cx).hover(|el| el.opacity(0.86))
  }
  pub(crate) fn control(&self, id: impl Into<SharedString>, action: Intent, cx: &Cx) -> Button {
    row()
      .id(id.into())
      .flex_none()
      .justify_center()
      .gap(ui_size(5.))
      .h(ui_size(28.))
      .px(ui_size(7.))
      .rounded(ui_size(8.))
      .when(self.state["preferences"]["appearance.pointerCursors"] != false, |s| s.cursor_pointer())
      .on_click(cx.listener(move |app, ev: &ClickEvent, win, cx| {
        cx.stop_propagation();
        app.trigger(action.clone(), ev.position(), win, cx);
      }))
  }
  pub fn solid_tool(&self, id: &'static str, name: &str, action: Intent, cx: &Cx) -> Button {
    self.icon_control(id, name, self.solid_button(id, action, cx))
  }
  pub fn tool(&self, id: &'static str, name: &str, action: Intent, cx: &Cx) -> Button {
    self.icon_control(id, name, self.button(id, action, cx))
  }
  fn icon_control(&self, id: &str, name: &str, button: Button) -> Button {
    let button = button.size(ui_size(28.)).px_0().text_color(self.colors.sub).child(icon(name, 16.));
    if self.popup.is_some() || self.modal.is_some() {
      return button;
    }
    let command = match id {
      "sidebar" => "toggleSidebar",
      "right" => "toggleSidePanel",
      "bottom" => "toggleBottomPanel",
      "back" | "forward" => id,
      "quick-chat" => "quickChat",
      "new" => "newChat",
      "archive-chat" => "archiveChat",
      "close" => "closeWindow",
      _ => "",
    };
    let hint = if !command.is_empty() {
      let Some(row) = strings()["COMMANDS"].list().iter().find(|key| key[0] == command) else {
        return button;
      };
      let binding = self.state["bindings"][command].as_str().unwrap_or(row[2].text());
      let title = self.t(row[1].text());
      if binding.is_empty() { title } else { format!("{title}   {binding}") }
    } else {
      self.t(match id {
        "add" => "Add files and more",
        "add-folder" => "New project…",
        "add-tab" => "Open side panel tab",
        "browser-back" => "Back",
        "browser-forward" => "Forward",
        "browser-go" => "Go",
        "browser-menu" | "more-message" | "plugin-options" => "More actions",
        "browser-reload" | "refresh-dir" | "reload" | "refresh-provider" | "usage-refresh"
        | "refresh-review" => "Refresh",
        "cancel-markup" | "cancel-profile" => "Cancel",
        "cancel-history" => "Cancel sync",
        "chat-here" => "New chat",
        "check-providers" => "Check for updates",
        "clear-goal" => "Clear goal",
        "conversation" | "thread-actions" => "Chat actions",
        "copy-user" => "Copy",
        "edit-goal" => "Edit goal",
        "pause-goal" if name == "IconGoalResume" => "Resume goal",
        "pause-goal" => "Pause goal",
        "external-page" => "Open in browser",
        "filter-status" => "Filter by status",
        "fold-all" => "Collapse all",
        "help" => "Help",
        "latest" => "Scroll to bottom",
        "manage" => "Manage",
        "memory" => "Memory",
        "min" | "minimize-hotkey" => "Minimize",
        "new-terminal" => "New terminal",
        "next" => "Next match",
        "prev" => "Previous match",
        "open-app" => "Open main window",
        "open-file" => "Open file",
        "open-skill" => "Open SKILL.md",
        "outputs" => "Outputs",
        "preview-in" => "Zoom in",
        "preview-out" => "Zoom out",
        "project-actions" => "Project actions",
        "refresh" => "Refresh history",
        "resize-panel" if self.ui()["rightExpanded"].flag() => "Restore panel width",
        "resize-panel" => "Expand panel",
        "retry-plugins" => "Retry",
        "reveal-file" | "reveal-image" => strings()["revealInFileManager"].text(),
        "search" => "Search chats",
        "send-side" => "Send",
        "split" => "Split view",
        "start-markup" => "Annotate",
        "toggle-tree" => "Toggle file tree",
        "voice" if name == "MicOff" => "Stop",
        "voice" => "Dictate",
        _ if name == "X" => "Close",
        _ => return button,
      })
    };
    button.tooltip(move |win, cx| gpui_component::tooltip::Tooltip::new(hint.clone()).build(win, cx))
  }
  pub fn clear_search(&mut self, window: &mut Window, cx: &mut Cx) {
    self.query.clear();
    self.search.update(cx, |s, cx| s.set_value("", window, cx));
    if self.search_open {
      self.act("setSearchTerm", json!([""]));
    }
    self.search_open = false;
  }
  pub fn trigger(&mut self, action: Intent, pos: Point<Pixels>, window: &mut Window, cx: &mut Cx) {
    if self.confirm_cli.is_some()
      && !matches!(action, Intent::Disabled | Intent::Command("remove-cli", _))
    {
      self.confirm_cli = None;
    }
    let previous = self.popup.take();
    if previous.as_ref().is_some_and(|p| p.name == "cwd") {
      self.editor.update(cx, |s, cx| s.focus(window, cx));
    }
    match action {
      Intent::Disabled => {
        self.popup = previous;
        return;
      }
      Intent::State(key, args) => self.act(key, args),
      Intent::Panel(key) => self.open_panel(key, window, cx),
      Intent::Menu(name, value) => {
        if previous.is_none_or(|p| p.name != name || p.value != value) {
          if name == "model" {
            self.compose.picker.reset();
          }
          if name == "profile" {
            self.act("prepareUsage", json!([]));
          }
          if name == "plus" {
            self.client.call("additions", json!([]), "additions");
          }
          if name == "cwd" {
            self.start_project_search(window, cx);
          }
          self.popup = Some(Popup { name, value, point: pos, flyout: None });
        }
      }
      Intent::Command(key, value) => self.execute(key, value, window, cx),
    }
    cx.notify();
  }

  fn execute(&mut self, key: &str, value: Value, window: &mut Window, cx: &mut Cx) {
    match key {
      "close" => {
        if self.leave_workspace(window, cx) {
          self.surface.hide(window, cx);
        }
      }
      "pin-window" => {
        self.pinned = !self.pinned;
        shell::pin(window, self.pinned);
      }
      "show-main" => {
        if self.surface != Surface::Main {
          self.surface.hide(window, cx);
        }
        Surface::Main.toggle(self.client.backend.clone(), Some(self.active().to_owned()), cx);
      }
      "quick-chat" => Surface::Quick.toggle(self.client.backend.clone(), None, cx),
      "hotkey" => Surface::Hotkey.toggle(self.client.backend.clone(), None, cx),
      "minimize" => window.minimize_window(),
      "maximize" => window.zoom_window(),
      "devtools" => {
        self.inspector = !self.inspector;
        if self.inspector {
          self.focus.focus(window, cx);
        }
      }
      "reload-window" => {
        self.act("reloadWindow", json!([]));
        if self.ui()["settingsOpen"].flag() {
          if self.section != "personalization" {
            self.select_section(&self.section.clone(), window, cx);
          }
        } else {
          self.reload_page(self.ui()["navView"].text());
          if self.ui()["rightOpen"].flag() && self.panels.current == "review" {
            self.panel_command("review", &Value::Null, window, cx);
          }
        }
        self.scroll.remeasure();
        window.refresh();
      }
      "zoom" => {
        self.zoom = match value.text() {
          "in" => (self.zoom + 10).min(300),
          "out" => (self.zoom - 10).max(50),
          _ => 100,
        };
        window.set_rem_size(px(16. * self.ui_scale()));
        self.scroll.remeasure();
        window.refresh();
      }
      "newChat" | "create-chat" => {
        self.modal = None;
        self.act("ui", json!([{"settingsOpen":false,"navView":"chats"}]));
        self.act("newChat", json!([]));
      }
      "standalone" => {
        self.act("setCwd", json!([self.state["appInfo"]["home"]]));
        self.act("newChat", json!([]));
      }
      "openWindow" => {
        crate::open_window(self.client.backend.clone(), value.as_str().map(str::to_owned), cx)
      }
      "copy" => cx.write_to_clipboard(ClipboardItem::new_string(value.text().to_owned())),
      "send" => self.send_message(window, cx),
      "collapse" => {
        self.sidebar_state.open.insert(value[0].text().to_owned(), value[1].flag());
      }
      "expand" => {
        if !self.expanded.remove(value.text()) {
          self.expanded.insert(value.text().to_owned());
        }
        self.scroll.remeasure();
      }
      "search" => {
        if self.search_open {
          self.clear_search(window, cx);
        } else {
          self.search_open = true;
          self.search.update(cx, |state, cx| state.focus(window, cx));
        }
      }
      "section" => {
        if self.section == value {
          self.select_section(value.text(), window, cx);
        } else {
          self.act("ui", json!([{"settingsSection":value}]));
        }
      }
      "settings" => {
        self.dismiss_provider();
        self.clear_search(window, cx);
        self.act("ui", json!([{"settingsOpen":true,"settingsSection":value}]));
      }
      "back" => {
        self.shortcuts.capture = None;
        self.clear_search(window, cx);
        self.act("ui", json!([{"settingsOpen":false,"settingsSection":null}]));
      }
      "clear-notice" => self.notice.clear(),
      "dismiss" => {
        if self.modal.as_ref().is_some_and(|(k, _)| k == "updates") {
          self.act("ui", json!([{"updatesOpen":false}]));
          self.state["ui"]["updatesOpen"] = json!(false);
        }
        self.dismiss_provider();
        self.notice.clear();
        self.modal = None;
        self.act("requestChatRemoval", json!([null]));
        if self.ui()["settingsOpen"].flag() || self.state["chat"]["readOnly"].flag() {
          self.focus.focus(window, cx);
        } else {
          self.editor.update(cx, |s, cx| s.focus(window, cx));
        }
      }
      "confirm" => self.confirm(window, cx),
      "rename" | "renameProject" | "goal" | "remove" | "remove-project" | "commands" | "logout"
      | "archive" | "worktree" | "move" => {
        self.present(key, value, window, cx);
      }
      _ => {
        if !self.chat_command(key, &value, window, cx)
          && !self.settings_command(key, &value, window, cx)
          && !self.panel_command(key, &value, window, cx)
        {
          self.navigation_command(key, &value, window, cx);
        }
      }
    }
  }
}

impl Render for Desktop {
  fn render(&mut self, window: &mut Window, cx: &mut Cx) -> impl IntoElement {
    window.set_rem_size(px(16. * self.ui_scale()));
    self.client.busy(self.upgrade_blocked(cx));
    self.sync_browser();
    let visible =
      self.surface == Surface::Main && self.ready() && !self.state["connected"].list().is_empty();
    self.lighting.sync(&self.state, window, cx, visible);
    self.sync_model_button(window, cx);
    self.colors = Colors::from_state(&self.state);
    self.lighting.apply(&mut self.colors);
    let c = self.colors;
    let settings = self.ui()["settingsOpen"].flag();
    let layout = self.pane_geometry(visible && !settings, window, cx);
    let blurred = visible && !settings && shell::BACKGROUND == WindowBackgroundAppearance::Blurred;
    let (backdrop, peek_light) = self.lighting.background(window, layout, blurred);
    let surface = if blurred && self.state["agentTheme"].as_str().is_none() {
      if c.dark {
        Hsla::from(rgb(0x212121)).opacity(0.7)
      } else if self.state["appearance"]["translucentSidebar"].flag() {
        c.under.opacity(0.72)
      } else {
        c.surface.opacity(0.7)
      }
    } else {
      c.surface
    };
    let workspace = if self.surface != Surface::Main {
      self.compact_view(window, cx).into_any_element()
    } else if settings {
      self.settings_view(window, cx).into_any_element()
    } else if !self.ready() || self.state["connected"].list().is_empty() {
      self.login_view(cx).into_any_element()
    } else {
      self.workspace_view(layout, peek_light, window, cx).into_any_element()
    };
    let mut root = column()
      .relative()
      .size_full()
      .overflow_hidden()
      .track_focus(&self.focus)
      .font_family(self.ui_font())
      .text_size(ui_size(14.))
      .line_height(ui_size(20.))
      .text_color(c.fg)
      .bg(surface)
      .child(backdrop)
      .on_mouse_up(
        MouseButton::Navigate(NavigationDirection::Back),
        cx.listener(|app, _, _, _| app.act("goBack", json!([]))),
      )
      .on_mouse_up(
        MouseButton::Navigate(NavigationDirection::Forward),
        cx.listener(|app, _, _, _| app.act("goForward", json!([]))),
      )
      .on_mouse_move(cx.listener(Self::drag_move))
      .on_mouse_up(
        MouseButton::Left,
        cx.listener(|app, event: &MouseUpEvent, window, cx| {
          app.finish_message_selection(event.position, cx);
          app.drag_end(event, window, cx);
        }),
      )
      .child(workspace);
    if self.state["catalogDetail"]["skill"].flag() {
      root = root.child(self.skill_dialog(window, cx));
    }
    if visible
      && !settings
      && let Some(card) = self.thread_card(window)
    {
      root = root.child(card);
    }
    if self.popup.is_some() {
      root = root.child(self.popup_view(window, cx));
    }
    if self.modal.is_some() || self.state["pendingChatRemoval"].is_object() {
      root = root.child(self.modal_view(cx));
    }
    if let Some(view) = self.image_preview(window, cx) {
      root = root.child(view);
    }
    if let Some(overlay) = self.profile_overlay(cx) {
      root = root.child(overlay);
    }
    if self.inspector {
      root = root.child(self.diagnostics_view(window, cx));
    }
    let toast = self.state["toasts"].list().last();
    if !self.notice.is_empty() || toast.is_some() {
      let text = if !self.notice.is_empty() {
        self.t(&self.notice)
      } else {
        self.t(toast.unwrap()["message"].text())
      };
      let action = if !self.notice.is_empty() {
        cmd("clear-notice")
      } else {
        run("dismissToast", json!([toast.unwrap()["id"]]))
      };
      let undo = toast.filter(|t| self.notice.is_empty() && t["action"]["label"].is_string());
      root = root.child(
        self
          .button("notice", action, cx)
          .absolute()
          .right(ui_size(22.))
          .bottom(ui_size(24.))
          .max_w(ui_size(520.))
          .h_auto()
          .p(ui_size(12.))
          .bg(c.raised)
          .shadow(shadow(c.dark))
          .text_size(ui_size(13.))
          .child(div().min_w_0().flex_shrink(1.).child(text))
          .when_some(undo, |b, t| {
            b.child(
              self
                .button("toast-action", run("toastAction", json!([t["id"]])), cx)
                .text_color(c.accent)
                .child(self.t(t["action"]["label"].text())),
            )
          })
          .child(icon("X", 14.)),
      );
    }
    root
  }
}
