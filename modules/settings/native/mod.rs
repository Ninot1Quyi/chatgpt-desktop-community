use crate::{desktop::*, projects_navigation::Entry};

mod account;
mod appearance;
mod billing;
mod cli;
mod configuration;
mod history;
pub use history::History;
const HEADING_HEIGHT: f32 = 8. + 33. + 20.;
mod plugins;
mod profile;
mod providers;
mod sections;
mod shortcuts;
mod updates;
use configuration::{APPROVAL_OPTIONS, SANDBOX_OPTIONS};

include!(concat!(env!("OUT_DIR"), "/settings-navigation.rs"));

impl Desktop {
  pub fn select_section(&mut self, section: &str, window: &mut Window, cx: &mut Cx) {
    self.shortcuts.capture = None;
    if section == "shortcuts" {
      self.shortcuts.search.update(cx, |s, cx| {
        s.set_value("", window, cx);
        s.set_placeholder("Search keyboard shortcuts", window, cx);
      });
    }
    self.section = section.to_owned();
    self.settings_scroll.set_offset(Point::default());
    let prompt = self.t("Search settings…");
    self.search.update(cx, |s, cx| s.set_placeholder(prompt, window, cx));
    match section {
      "archived" | "removed-projects" => self.reset_history(window, cx),
      "usage" => self.act("getUsage", json!([])),
      "voice" => {
        self.voice.devices = crate::conversations::Voice::microphones();
        self.rpc("thread/realtime/listVoices", json!({}), "voices");
      }
      "configuration" => self.rpc("config/read", json!({}), "config"),
      "personalization" => {
        let value = self.state["preferences"]["customInstructions"].text().to_owned();
        let placeholder = "e.g. Prefer concise answers and TypeScript examples.";
        self.panels.instructions.update(cx, |s, cx| {
          s.set_value(value, window, cx);
          s.set_placeholder(placeholder, window, cx);
        });
      }
      "plugins" => {
        let placeholder = self.t("Search plugins");
        self.nav.management.update(cx, |s, cx| {
          s.set_placeholder(placeholder, window, cx);
          s.set_value("", window, cx);
        });
      }
      "hooks" => self.expanded.retain(|id| !id.starts_with("hook-")),
      "general" | "account" => {
        self.act("refreshCliStatus", json!([]));
        self.api(json!(["providerStatus"]), "provider-status");
      }
      _ => {}
    }
    cx.notify();
  }
  pub fn settings_command(&mut self, key: &str, v: &Value, win: &mut Window, cx: &mut Cx) -> bool {
    match key {
      "share-profile" => {
        if let Some(username) =
          self.state["profile"]["username"].as_str().filter(|s| !s.is_empty() && !s.contains('@'))
        {
          let name = percent_encoding::utf8_percent_encode(username, percent_encoding::NON_ALPHANUMERIC);
          cx.write_to_clipboard(ClipboardItem::new_string(format!("https://chatgpt.com/u/{name}")));
          self.act("toast", json!(["Profile link copied"]));
        }
      }
      "choose-avatar" => self.choose_avatar(win, cx),
      "provider" => self.show_provider(v.text(), win, cx),
      "refresh-provider" => self.refresh_provider(v.text(), true),
      "install-cli" => self.act("changeCli", json!([v, "install"])),
      "ask-remove-cli" => self.confirm_cli = Some(v.text().to_owned()),
      "cancel-remove-cli" => self.confirm_cli = None,
      "remove-cli" => {
        if self.confirm_cli.take().as_deref() == v.as_str() && v.is_string() {
          if self.upgrade_blocked(cx) {
            self.notice =
              self.tr("Wait for running tasks to finish before uninstalling.", "请等任务结束后再卸载。");
          } else {
            self.act("changeCli", json!([v, "remove"]));
          }
        }
      }
      "connect-profile" => self.open_profile(win, cx),
      "cancel-profile" => self.profile_window = None,
      "archive-tab" => self.archive_tab(v.text(), win, cx),
      "archive-project" | "archive-page" => {
        self.settings_scroll.set_offset(Point::default());
        self.act("history", json!([if key == "archive-page" { "page" } else { "project" }, v]));
      }
      "pref" => {
        self.act("preference", v.clone());
        self.results.insert(v[0].text().to_owned(), v[1].clone());
      }
      "copy-theme" | "paste-theme" => self.exchange_theme(key, cx),
      "remap" => {
        self.shortcuts.capture =
          if self.shortcuts.capture.as_deref() == v.as_str() { None } else { Some(v.text().to_string()) };
        self.focus.focus(win, cx);
      }
      "save-instructions" => {
        self.act("instructions", json!([self.panels.instructions.read(cx).value().to_string()]))
      }
      "set-defaults" => self.client.call("defaults", v.clone(), "config-written"),
      "check-providers" | "check-updates" => {
        if !self.updates_busy() {
          if key == "check-updates" {
            self.api(json!(["checkForUpdates"]), "");
          }
          self.api(json!(["checkProviders"]), "provider-status");
        }
      }
      "install-provider" | "install-update" => {
        if self.updates_busy() || self.upgrade_blocked(cx) {
          self.notice = self.t("Wait for the current task to finish before updating.");
        } else if key == "install-update" {
          self.api(json!(["installUpdate", v]), "upgrade-result");
        } else {
          self.api(json!(["upgradeProvider", v[0], v[1]]), "upgrade-result");
        }
      }
      "connect" => {
        self.act(if v == "codex" { "startChatgptLogin" } else { "startExternalLogin" }, json!([v]))
      }
      _ => return false,
    }
    true
  }
  pub fn settings_reply(&mut self, key: &str, _: &mut Window, _: &mut Cx) {
    match key {
      "upgrade-result" => match self.data(key).text() {
        "retry" => self.notice = self.t("Check for updates again before installing."),
        "busy" => self.notice = self.t("Wait for the current task to finish before updating."),
        "failed" => self.notice = self.t("Update failed. Check again to retry."),
        _ => {}
      },
      "logout" => self.act("refreshAccountAndModels", json!([false])),
      "config-written" => self.rpc("config/read", json!({}), "config"),
      _ => {}
    }
  }
  pub fn setting_entries(&self, name: &str, v: &Value) -> Vec<Entry> {
    let mut entries = vec![];
    let mut add = |title: &str, action: Intent, checked: bool| {
      entries.push(("".to_owned(), self.t(title), action, checked))
    };
    match name {
      "archive-project" | "archive-page" => return self.history_menu(name),
      "speed" => {
        let fast = !self.state["serviceTier"].is_null();
        add("Standard", run("setServiceTier", json!([null])), !fast);
        add("Fast", run("setServiceTier", json!(["priority"])), fast);
      }
      "language" => {
        for (id, label) in [("en-US", "English (United States)"), ("zh-CN", "简体中文")] {
          add(label, set(json!({"language":id})), self.ui()["language"] == id);
        }
      }
      "themes" => {
        for (id, label) in [("system", "System"), ("light", "Light mode"), ("dark", "Dark mode")] {
          add(label, set(json!({"theme":id})), self.ui()["theme"] == id);
        }
      }
      "providers" => {
        for (id, label) in [("enabled", "Enable"), ("disabled", "Disable"), ("removed", "Remove")] {
          add(label, run("setProviderStatus", json!([v, id])), self.state["providers"][v.text()] == id);
        }
      }
      "config-approval" => {
        for (id, label) in APPROVAL_OPTIONS {
          add(
            label,
            command("set-defaults", json!(["approval_policy", id])),
            self.config_approval() == id,
          );
        }
      }
      "config-sandbox" => {
        for (id, label) in SANDBOX_OPTIONS {
          add(label, command("set-defaults", json!(["sandbox_mode", id])), self.config_sandbox() == id);
        }
      }
      "voices" => {
        for id in self.available_voices() {
          add(
            &crate::conversations::Voice::label(id),
            command("pref", json!(["voice.gptLive.voice", id])),
            self.selected_voice() == id,
          );
        }
      }
      "microphones" => {
        let current = self.microphone_name();
        add(
          "System default",
          command("pref", json!(["voice.microphone", "default"])),
          current == "default",
        );
        for id in &self.voice.devices {
          add(id, command("pref", json!(["voice.microphone", id])), current == *id);
        }
      }
      "appearance" => {
        for option in strings()["appearance"][v.text()].list() {
          let id = option["id"].text();
          add(
            option["label"].text(),
            run("setAppearance", json!([{(v.text()):id}])),
            self.state["appearance"][v.text()] == id,
          );
        }
      }
      _ => {}
    }
    entries
  }

  pub fn settings_view(&self, win: &Window, cx: &Cx) -> Div {
    let c = self.colors;
    let mut left = column()
      .flex_none()
      .w(ui_size(230.))
      .min_h_0()
      .bg(c.under)
      .border_r_1()
      .border_color(c.light)
      .text_size(ui_size(13.))
      .child(
        self
          .button("settings-back", cmd("back"), cx)
          .justify_start()
          .gap(ui_size(8.))
          .h(ui_size(32.))
          .mx(ui_size(8.))
          .mb(ui_size(4.))
          .child(icon("IconHeaderBack", 16.))
          .child(self.t("Back to app")),
      )
      .child(
        row()
          .h(ui_size(28.))
          .mx(ui_size(12.))
          .mb(ui_size(8.))
          .px(ui_size(10.))
          .gap(ui_size(7.))
          .bg(c.surface)
          .rounded_full()
          .border_1()
          .border_color(c.light)
          .child(icon("IconSearch", 13.).text_color(c.sub))
          .child(
            div()
              .flex_1()
              .min_w_0()
              .child(Input::new(&self.search).appearance(false).px(ui_size(2.)).text_size(ui_size(12.))),
          ),
      );
    let mut list = column()
      .id("settings-list")
      .overflow_y_scroll()
      .flex_1()
      .min_h_0()
      .px(ui_size(8.))
      .pb(ui_size(16.));
    let mut group = "";
    let mut title = String::new();
    let search = self.query.trim().to_lowercase();
    for &(category, key, name, glyph) in SECTIONS {
      let active = self.section == key;
      let text = self.t(name);
      if active {
        title = text.clone();
      }
      if !search.is_empty()
        && !name.to_lowercase().contains(&search)
        && !text.to_lowercase().contains(&search)
      {
        continue;
      }
      if category != group {
        group = category;
        list = list.child(
          div()
            .text_color(c.muted)
            .text_size(ui_size(11.))
            .line_height(ui_size(16.))
            .pt(ui_size(12.))
            .pb(ui_size(3.))
            .px(ui_size(8.))
            .child(self.t(category)),
        );
      }
      list = list.child(
        self
          .button(format!("section-{key}"), command("section", json!(key)), cx)
          .justify_start()
          .h(ui_size(32.))
          .px(ui_size(9.))
          .gap(ui_size(8.))
          .text_color(c.sub)
          .when(active, |r| r.bg(c.active).font_weight(FontWeight::MEDIUM).text_color(c.fg))
          .child(icon(glyph, 16.).text_color(c.fg))
          .child(text),
      );
    }
    if group.is_empty() {
      list = list.child(
        div()
          .px(ui_size(8.))
          .pt(ui_size(16.))
          .text_size(ui_size(12.))
          .text_color(c.faint)
          .child(self.t("No matching settings")),
      );
    }
    left = left.child(list);
    let history = matches!(self.section.as_str(), "archived" | "removed-projects");
    let content = if history { self.history_section(win, cx) } else { self.settings_content(cx) };
    let right = column()
      .id("settings-content")
      .flex_1()
      .min_w_0()
      .min_h_0()
      .bg(c.surface)
      .overflow_y_scroll()
      .track_scroll(&self.settings_scroll)
      .child(
        column()
          .flex_none()
          .w_full()
          .max_w(ui_size(if history { 832. } else { 640. }))
          .mx_auto()
          .px(ui_size(32.))
          .pt(ui_size(8.))
          .pb(ui_size(64.))
          .child(
            div()
              .mb(ui_size(20.))
              .text_size(ui_size(22.))
              .line_height(ui_size(33.))
              .font_weight(FontWeight::SEMIBOLD)
              .child(title),
          )
          .child(content),
      );
    column()
      .size_full()
      .child(self.top_bar(win, cx))
      .child(row().items_stretch().min_h_0().flex_1().child(left).child(right))
  }
}
