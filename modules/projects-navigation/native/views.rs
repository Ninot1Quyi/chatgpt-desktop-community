use super::*;
use gpui_component::input;
pub struct Navigation {
  pub search: Entity<InputState>,
  pub management: Entity<InputState>,
  pub scope: usize,
  pub tab: String,
  pub status: String,
  pub selected: String,
}
impl Navigation {
  pub fn new(win: &mut Window, cx: &mut Cx) -> Self {
    let search = cx.new(|cx| InputState::new(win, cx));
    cx.observe(&search, |_, _, cx| cx.notify()).detach();
    let management = cx.new(|cx| InputState::new(win, cx));
    cx.observe(&management, |_, _, cx| cx.notify()).detach();
    Self {
      search,
      management,
      scope: 0,
      tab: "all".into(),
      status: "all".into(),
      selected: String::new(),
    }
  }
  pub fn reset(&mut self, win: &mut Window, cx: &mut Cx) {
    self.scope = 0;
    self.tab = "all".into();
    self.status = "all".into();
    self.selected.clear();
    self.search.update(cx, |s, cx| s.set_value("", win, cx));
  }
}

impl Desktop {
  pub fn nav_placeholder(&self, win: &mut Window, cx: &mut Cx) {
    let name = match self.ui()["navView"].text() {
      "scheduled" => "Search scheduled tasks",
      "pull-requests" => "Search pull requests",
      "plugins" if self.ui()["pluginsTab"] == "skills" => "Search skills",
      "plugins" => "Search plugins",
      _ => "Search",
    };
    let title = self.t(name);
    self.nav.search.update(cx, |s, cx| s.set_placeholder(title, win, cx));
  }
}

impl Desktop {
  pub fn navigation_command(&mut self, name: &str, value: &Value, win: &mut Window, cx: &mut Cx) {
    match name {
      "choose" => {
        self.modal = None;
        self.act("openThread", json!([value]));
      }
      "repositories" => self.present("repositories", value.clone(), win, cx),
      "copy-markdown" => self.client.call("asMarkdown", json!([]), "copy-markdown"),
      "move-target" => {
        self.modal = None;
        self.move_to_project(value[0].text(), value[1].text());
      }
      "link" => self.act("pickRepository", json!([value])),
      "edit" => {
        let action: Box<dyn Action> = match value.text() {
          "Undo" => Box::new(input::Undo),
          "Redo" => Box::new(input::Redo),
          "Copy" => Box::new(input::Copy),
          "Cut" => Box::new(input::Cut),
          "Paste" => Box::new(input::Paste),
          _ => Box::new(input::SelectAll),
        };
        win.dispatch_action(action, cx);
      }
      "editor" if !self.cwd().is_empty() => self.act("openEditor", json!([self.cwd()])),
      "navigate" => {
        self.clear_search(win, cx);
        if self.ui()["navView"] == *value {
          self.reload_page(value.text());
        } else {
          self.act("navigate", json!([value]));
        }
      }
      "reload" => self.reload_page(self.ui()["navView"].text()),
      "pluginsTab" => {
        self.act("ui", json!([{"pluginsTab":value}]));
        self.act("catalog", json!(["close"]));
      }
      "nav-tab" => self.nav.tab = value.text().to_string(),
      "pr-status" => self.nav.status = value.text().to_string(),
      "plugin-scope" => self.nav.scope = value.as_u64().unwrap_or_default() as usize,
      "uninstall" => self.present("uninstall", value.clone(), win, cx),
      "read-skill" => {
        self.act("catalog", json!(["close"]));
        if self.ui()["settingsOpen"].flag() {
          self.act("ui", json!([{"settingsOpen":false,"settingsSection":null}]));
        }
        self.file_command("read-in-panel", value, win, cx);
      }
      "pr" => self.nav.selected = value.text().to_owned(),
      _ => self.notice = self.tr("Action unavailable", "此操作不可用"),
    }
  }
  pub fn reload_page(&self, kind: &str) {
    match kind {
      "plugins" => self.act("catalog", json!(["reload"])),
      "scheduled" | "pull-requests" | "sites" => self.act("navReload", json!([])),
      _ => {}
    }
  }

  pub fn nav_header(&self, cx: &Cx) -> Div {
    let c = self.colors;
    let view = self.ui()["navView"].text();
    let mut bar = row().flex_1().gap(ui_size(6.));
    if view == "plugins" {
      let mut tabs = row().gap(ui_size(16.)).pl(ui_size(12.));
      for (id, name) in [("plugins", "Plugins"), ("skills", "Skills")] {
        let active = self.ui()["pluginsTab"].as_str().unwrap_or("plugins") == id;
        tabs = tabs.child(
          self
            .control(format!("tab-{id}"), command("pluginsTab", json!(id)), cx)
            .px_0()
            .pb(ui_size(4.))
            .h(ui_size(25.))
            .rounded_none()
            .border_b_2()
            .border_color(if active { c.fg } else { transparent_black() })
            .text_size(ui_size(13.))
            .text_color(if active { c.fg } else { c.muted })
            .when(active, |el| el.font_weight(FontWeight::MEDIUM))
            .hover(move |item| item.text_color(c.fg))
            .child(self.t(name)),
        );
      }
      bar = bar.child(tabs);
    }
    if !matches!(view, "plugins" | "sites") {
      return bar;
    }
    bar = bar.child(space()).child(self.tool("reload", "IconRefresh", cmd("reload"), cx));
    if view == "sites" {
      return bar.child(
        self
          .solid_button("new-site", run("openSites", json!([false])), cx)
          .rounded(ui_size(12.5))
          .px(ui_size(8.))
          .bg(c.fg)
          .text_color(c.surface)
          .text_size(ui_size(14.))
          .child("Create"),
      );
    }
    bar.child(self.tool("manage", "IconGear", command("settings", json!("plugins")), cx)).child(
      self
        .button("create-extension", run("createExtensionDraft", json!([])), cx)
        .rounded_full()
        .border_1()
        .border_color(c.border)
        .text_size(ui_size(14.))
        .px(ui_size(12.))
        .gap(ui_size(6.))
        .child(icon("IconPlus", 12.))
        .child(self.t("Create")),
    )
  }

  pub(super) fn nav_search(&self, size: f32) -> Div {
    row()
      .h(ui_size(32.))
      .px(ui_size(12.))
      .gap(ui_size(6.))
      .text_size(ui_size(size))
      .border_1()
      .border_color(self.colors.light)
      .rounded_full()
      .child(icon("Search", 13.).text_color(self.colors.faint))
      .child(
        div().flex_1().min_w_0().child(Input::new(&self.nav.search).cleanable(true).appearance(false)),
      )
  }

  pub fn nav_view(&self, cx: &Cx) -> Stateful<Div> {
    match self.ui()["navView"].text() {
      "pull-requests" => return self.inbox_view(cx),
      "sites" => return self.sites_view(cx),
      "scheduled" => return self.scheduled_view(cx),
      _ => {}
    }
    self.catalog_view(cx)
  }
}
