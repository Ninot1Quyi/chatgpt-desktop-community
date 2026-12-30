use super::*;
use gpui_component::{Sizable, spinner::Spinner};

// Format desktop labels only. The installer compares the original SemVer.
pub(super) fn desktop_version(version: &str) -> String {
  format!("v{}", version.replacen("-beta.", " Beta ", 1))
}

fn pending_updates<'a>(
  status: &Value,
  agents: impl Iterator<Item = &'a str>,
) -> impl Iterator<Item = &'a str> {
  let desktop = status["manualDownload"].flag()
    && matches!(
      status["status"].text(),
      "available" | "downloading" | "downloaded" | "installing" | "failed"
    );
  desktop.then_some("desktop").into_iter().chain(agents)
}

impl Desktop {
  pub fn upgrade_blocked(&self, cx: &Cx) -> bool {
    self.voice.running
      || matches!(self.state["loginStatus"].text(), "starting" | "waiting" | "completing")
      || self.state["preparingAgents"].as_object().is_some_and(|entries| entries.values().any(Data::flag))
      || !self.state["running"].list().is_empty()
      || !self.state["queue"].list().is_empty()
      || !self.state["approvals"].list().is_empty()
      || self.workspace_dirty(cx)
  }
  pub(super) fn updates_busy(&self) -> bool {
    let desktop = &self.state["updateStatus"];
    !self.state["cliActivity"].is_null()
      || matches!(desktop["status"].text(), "downloading" | "installing")
      || desktop["checking"].flag()
      || self
        .data("provider-status")
        .as_object()
        .is_some_and(|o| o.values().any(|v| v["phase"] == "installing" || v["checking"].flag()))
  }
  fn updatable_agents(&self) -> impl Iterator<Item = &str> {
    self.enabled_agents().filter(|&id| id != "antigravity")
  }
  pub fn available_updates(&self) -> usize {
    pending_updates(&self.state["updateStatus"], self.agents_with_updates()).count()
  }

  pub fn update_hint(&self) -> String {
    let names = pending_updates(&self.state["updateStatus"], self.agents_with_updates())
      .map(|id| if id == "desktop" { self.t("Desktop app") } else { agent_name(id).to_owned() })
      .collect::<Vec<_>>();
    self.t("Updates for {agents}").replace("{agents}", &names.join(", "))
  }

  pub fn agents_with_updates(&self) -> impl Iterator<Item = &str> {
    self.updatable_agents().filter(|&id| {
      matches!(
        self.data("provider-status")[id]["phase"].text(),
        "available" | "installing" | "failed" | "terminal" | "restart"
      )
    })
  }
  fn update_item(
    &self,
    id: &str,
    current: &str,
    next: Option<&str>,
    detail: String,
    controls: Div,
    in_list: bool,
  ) -> Div {
    let c = self.colors;
    let desktop = id == "desktop";
    let title = if desktop { self.t("Desktop app") } else { agent_name(id).to_owned() };
    let glyph = if desktop { icon("Monitor", 18.).text_color(c.fg) } else { agent_icon(id, 19., c.fg) };
    let versions = row()
      .flex_wrap()
      .gap(ui_size(5.))
      .text_size(ui_size(13.))
      .line_height(ui_size(19.5))
      .font_weight(FontWeight::MEDIUM)
      .child(title)
      .when(!current.is_empty(), |d| d.child(div().text_color(c.sub).child(current.to_owned())))
      .when_some(next.filter(|v| !v.is_empty()), |d, version| {
        d.child(div().text_color(c.accent).child(format!("→ {version}")))
      });
    row()
      .flex_none()
      .gap(ui_size(12.))
      .py(ui_size(if in_list { 12. } else { 14. }))
      .px(ui_size(if in_list { 6. } else { 16. }))
      .child(
        row()
          .flex_none()
          .justify_center()
          .rounded(ui_size(8.))
          .size(ui_size(32.))
          .bg(if in_list { c.under } else { c.surface })
          .child(glyph),
      )
      .child(column().min_w_0().flex_1().gap(ui_size(2.)).child(versions).when(!detail.is_empty(), |d| {
        d.child(div().text_size(ui_size(11.)).line_height(ui_size(16.)).text_color(c.muted).child(detail))
      }))
      .child(controls.flex_none())
  }
  fn agent_update_row(&self, id: &str, in_list: bool, cx: &Cx) -> Div {
    let c = self.colors;
    let rows = self.data("provider-status");
    let blocked = self.updates_busy();
    let status = self.state["providers"][id].text();
    let info = &rows[id];
    let phase = info["phase"].text();
    let mut controls = row().gap(ui_size(5.));
    let mut detail = String::new();
    let mut current = "";
    let mut next = None;
    if status == "enabled" {
      if self.confirm_cli.as_deref() == Some(id) && self.state["cliStatus"][id]["managed"].flag() {
        return self.cli_row(id, cx).px(ui_size(16.)).py(ui_size(12.));
      }
      current = info["current"].text();
      if matches!(phase, "available" | "failed" | "installing") {
        next = info["latest"].as_str();
      }
      let description = if info["checking"].flag() {
        "Checking…"
      } else {
        match phase {
          "available" if info["custom"].flag() => "Custom CLI · Update manually",
          "available" => "Update available",
          "current" => "You're up to date",
          "missing" => "CLI not found",
          "error" => "Could not check for updates",
          "restart" => "Restart the app to use the new version",
          "terminal" => "Finish in the terminal, then check again",
          "installing" => "Updating…",
          "failed" => "Update failed. Check again to retry.",
          _ if in_list => "Checking for updates…",
          _ => "",
        }
      };
      detail = self.t(description);
      if phase == "installing"
        && let Some(total) = info["detail"]["total"].as_u64().filter(|n| *n != 0)
      {
        let received = info["detail"]["received"].as_u64().unwrap_or_default().min(total);
        detail.push_str(&format!("  {}%", u128::from(received) * 100 / u128::from(total)));
      }
      if phase == "installing" && !self.reduce_motion(cx) {
        controls = controls.child(Spinner::new().with_size(px(14.)).color(c.muted));
      }
      let missing = matches!(
        self.state["cliStatus"][id]["source"].text(),
        "missing" | "configured" | "unavailable" | "invalid"
      );
      if missing || self.cli_busy(id) || self.state["cliErrors"][id].is_string() {
        current = "";
        next = None;
        detail = self.cli_detail(id);
      } else if !in_list && detail.is_empty() {
        detail = self.cli_detail(id);
      }
      if !blocked
        && !missing
        && !info["custom"].flag()
        && matches!(phase, "available" | "failed")
        && info["latest"].is_string()
      {
        controls = controls.child(
          self
            .button(format!("upgrade-{id}"), command("install-provider", json!([id, info["latest"]])), cx)
            .bg(c.accent_soft)
            .text_color(c.accent)
            .child(self.t(if phase == "failed" { "Retry" } else { "Update" })),
        );
      }
      if (!in_list || missing || self.cli_busy(id))
        && let Some(button) = self.cli_button(id, cx)
      {
        controls = controls.child(button);
      }
      if !in_list && !self.state["connected"].list().contains(&json!(id)) {
        controls = controls.child(self.cli_login_button(id, cx));
      }
    }
    if !in_list {
      controls = controls.child(
        self
          .button(format!("change-{id}"), Intent::Menu("providers", json!(id)), cx)
          .bg(c.under)
          .text_size(ui_size(12.))
          .child(self.t(match status {
            "enabled" => "Enabled",
            "disabled" => "Disabled",
            _ => "Add",
          }))
          .child(icon("ChevronDown", 13.)),
      );
    }
    self.update_item(id, current, next, detail, controls, in_list)
  }
  fn desktop_update_row(&self, in_list: bool, cx: &Cx) -> Div {
    let c = self.colors;
    let desktop = &self.state["updateStatus"];
    let blocked = self.updates_busy();
    let (status, action) = if desktop["checking"].flag() {
      ("Checking…", "")
    } else {
      match desktop["status"].text() {
        "available" => ("Update available", "Update"),
        "downloading" => ("Downloading…", ""),
        "downloaded" => ("Ready to install. Restart when your tasks finish.", "Restart to update"),
        "installing" => ("Updating…", ""),
        "failed" => ("Update failed. Check again to retry.", "Retry"),
        "none" => ("You're up to date", "Check for updates"),
        "error" => ("Could not check for updates", "Check for updates"),
        "dev" => ("Development build", ""),
        _ => ("App updates", "Check for updates"),
      }
    };
    let mut info = self.t(status);
    let mut desktop_controls = row();
    if desktop["status"] == "downloading" && desktop["percent"].is_number() {
      info.push_str(&format!("  {}%", desktop["percent"]));
    }
    if matches!(desktop["status"].text(), "downloading" | "installing") && !self.reduce_motion(cx) {
      desktop_controls = desktop_controls.child(Spinner::new().with_size(px(15.)).color(c.muted));
    }
    if desktop["checkFailed"].flag() && desktop["status"] != "error" {
      info.push_str(&format!("  {}", self.t("Could not check for updates")));
    }
    if !blocked && !action.is_empty() && (!in_list || action != "Check for updates") {
      let intent = if action == "Check for updates" {
        run("api", json!(["checkForUpdates"]))
      } else {
        command("install-update", desktop["version"].clone())
      };
      desktop_controls = desktop_controls
        .child(self.button("desktop-upgrade", intent, cx).bg(c.under).child(self.t(action)));
    }
    let item = self.update_item(
      "desktop",
      &desktop_version(env!("PRODUCT_VERSION")),
      desktop["version"].as_str().filter(|v| !v.is_empty()).map(desktop_version).as_deref(),
      info,
      desktop_controls,
      in_list,
    );
    column().flex_none().child(item).when(desktop["status"] == "downloading", |d| {
      d.child(div().h(ui_size(3.)).bg(c.light).child(
        div().h_full().bg(c.accent).w(relative(desktop["percent"].number(0.).clamp(0., 100.) / 100.)),
      ))
    })
  }
  pub fn updates_dialog(&self, cx: &Cx) -> Stateful<Div> {
    let c = self.colors;
    let mut rows =
      column().id("updates-list").min_h_0().overflow_y_scroll().child(self.desktop_update_row(true, cx));
    for id in self.updatable_agents() {
      rows = rows.child(self.agent_update_row(id, true, cx).border_t_1().border_color(c.light));
    }
    let busy = self.updates_busy();
    let checking = self.state["updateStatus"]["checking"].flag()
      || self.updatable_agents().any(|id| self.data("provider-status")[id]["checking"].flag());
    let body = column()
      .id("updates-dialog")
      .w(ui_size(460.))
      .max_w(relative(0.94))
      .max_h(relative(0.82))
      .bg(c.raised)
      .rounded(ui_size(18.))
      .p(ui_size(14.))
      .gap(ui_size(8.))
      .shadow(shadow(c.dark))
      .occlude()
      .text_size(ui_size(13.))
      .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
      .child(
        row()
          .flex_none()
          .pl(ui_size(8.))
          .gap(ui_size(8.))
          .child(div().text_size(ui_size(15.)).font_weight(FontWeight::SEMIBOLD).child(self.t("Updates")))
          .child(space())
          .child(
            self
              .button("refresh-updates", cmd("check-updates"), cx)
              .gap(ui_size(6.))
              .text_size(ui_size(12.))
              .text_color(c.sub)
              .when(busy, |d| d.opacity(0.6).cursor_default())
              .child(icon("RefreshCw", 13.))
              .child(self.t(if checking { "Checking…" } else { "Check for updates" })),
          )
          .child(self.tool("dismiss-updates", "X", cmd("dismiss"), cx)),
      )
      .child(rows);
    div()
      .id("updates-mask")
      .absolute()
      .inset_0()
      .bg(rgba(0x00000035))
      .flex()
      .items_center()
      .justify_center()
      .occlude()
      .on_mouse_down(
        MouseButton::Left,
        cx.listener(|app, _, win, cx| app.trigger(cmd("dismiss"), Point::default(), win, cx)),
      )
      .child(body)
  }
  pub(super) fn update_controls(&self, cx: &Cx) -> Div {
    let c = self.colors;
    let mut providers = self.card("Providers");
    for id in self.state["runtimeOrder"].list().iter().map(Data::text) {
      providers = providers.child(self.agent_update_row(id, false, cx));
    }
    column()
      .gap(ui_size(24.))
      .child(providers.child(
        self.button("check-providers", cmd("check-providers"), cx).child(self.t("Check for updates")),
      ))
      .child(
        self.card("Diagnostics").child(
          self.tile(
            "Application logs",
            "",
            self
              .button("logs", run("api", json!(["openDiagnosticsLogs"])), cx)
              .bg(c.under)
              .child(self.t("Open logs folder")),
          ),
        ),
      )
      .child(self.card("Updates").child(self.desktop_update_row(false, cx)))
  }
}

#[cfg(test)]
mod tests {
  use super::{desktop_version, pending_updates};
  use serde_json::{Value, json};

  #[test]
  fn desktop_versions_use_the_release_title() {
    assert_eq!(desktop_version("0.3.3-beta.2"), "v0.3.3 Beta 2");
    assert_eq!(desktop_version("0.3.3-beta.12"), "v0.3.3 Beta 12");
    assert_eq!(desktop_version("0.3.3"), "v0.3.3");
  }

  #[test]
  fn desktop_badge_only_counts_pending_updates() {
    for phase in ["available", "downloading", "downloaded", "installing", "failed"] {
      let status = json!({"manualDownload":true,"status":phase});
      assert_eq!(pending_updates(&status, std::iter::empty()).count(), 1);
    }
    for phase in ["idle", "dev", "disabled", "checking", "none", "error"] {
      let status = json!({"manualDownload":true,"status":phase});
      assert_eq!(pending_updates(&status, std::iter::empty()).count(), 0);
    }
    assert_eq!(pending_updates(&Value::Null, std::iter::empty()).count(), 0);
  }

  #[test]
  fn update_hint_lists_desktop_first_and_keeps_provider_order() {
    let agents = ["codex", "claude"];
    for manual in [true, false] {
      let status = json!({"manualDownload":manual,"status":"available"});
      let keys = pending_updates(&status, agents.into_iter()).collect::<Vec<_>>();
      if manual {
        assert_eq!(keys, ["desktop", "codex", "claude"]);
      } else {
        assert_eq!(keys, agents);
      }
    }
  }
}
