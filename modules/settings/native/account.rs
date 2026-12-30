use super::*;

impl Desktop {
  pub(super) fn account_section(&self, cx: &Cx) -> Div {
    let c = self.colors;
    let s = &self.state;
    let email = s["account"]["email"].as_str().filter(|s| !s.is_empty());
    let mut accounts = self.card("Connected accounts");
    for id in self.enabled_agents() {
      let connected = s["connected"].list().contains(&json!(id));
      let pending = (id == "codex"
        && matches!(s["loginStatus"].text(), "starting" | "waiting" | "completing"))
        || s["preparingAgents"][id].flag();
      let status = if !connected {
        self.t("Not connected")
      } else if id == "codex"
        && let Some(email) = email
      {
        email.to_owned()
      } else {
        self.t("Connected")
      };
      let (title, action) = if id == "codex" && s["loginStatus"] == "waiting" {
        ("Cancel", run("cancelChatgptLogin", json!([])))
      } else if pending {
        ("Signing in…", Intent::Disabled)
      } else {
        (if connected { "Switch" } else { "Connect" }, command("connect", json!(id)))
      };
      accounts = accounts.child(
        row()
          .flex_none()
          .gap(ui_size(12.))
          .px(ui_size(16.))
          .py(ui_size(12.))
          .child(agent_icon(id, 18., c.fg))
          .child(
            column()
              .min_w_0()
              .flex_1()
              .gap(ui_size(2.))
              .child(label(agent_name(id)))
              .child(label(status).text_size(ui_size(12.)).text_color(c.muted)),
          )
          .when(connected, |r| r.child(icon("Check", 14.).text_color(c.success)))
          .child(self.settings_button(format!("account-connect-{id}"), title, action, cx)),
      );
    }
    let info = |name: &str, value: &str| {
      row()
        .flex_none()
        .gap(ui_size(16.))
        .px(ui_size(16.))
        .py(ui_size(12.))
        .child(div().flex_none().child(self.t(name)))
        .child(div().flex_1().min_w_0().text_right().text_color(c.sub).child(value.to_owned()))
    };
    let restart = if s["providers"]["codex"] == "enabled" && s["status"] != "starting" {
      run("api", json!(["restartAppServer"]))
    } else {
      Intent::Disabled
    };
    column()
      .gap(ui_size(24.))
      .text_size(ui_size(13.))
      .child(accounts)
      .child(
        self
          .card("Codex")
          .child(info("Email", email.unwrap_or("—")))
          .child(info("Subscription plan", s["planLabel"].as_str().unwrap_or("—"))),
      )
      .child(
        self
          .card("Backend")
          .child(info("CLI path", s["binary"].as_str().unwrap_or("—")))
          .child(info("Codex home", s["codexHome"].as_str().unwrap_or("—")))
          .child(info(
            "Client",
            &format!("ChatGPT Desktop Community {}", updates::desktop_version(env!("PRODUCT_VERSION"))),
          ))
          .child(self.tile(
            "Restart backend",
            "Restart the local Codex app-server.",
            self.settings_button("restart-backend", "Restart", restart, cx),
          )),
      )
  }
}
