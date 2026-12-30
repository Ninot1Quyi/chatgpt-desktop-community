use super::*;

impl Desktop {
  pub(super) fn account_section(&self, cx: &Cx) -> Div {
    let c = self.colors;
    let s = &self.state;
    let email = s["account"]["email"].as_str().filter(|s| !s.is_empty());
    let mut accounts = self.card("Providers");
    for id in self.enabled_agents() {
      accounts = accounts.child(self.cli_row(id, cx).px(ui_size(16.)).py(ui_size(12.)));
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
    let installed = matches!(s["cliStatus"]["codex"]["source"].text(), "managed" | "external");
    let restart = if installed
      && !self.cli_busy("codex")
      && s["providers"]["codex"] == "enabled"
      && s["status"] != "starting"
    {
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
          .child(info("CLI path", s["binary"].as_str().filter(|_| installed).unwrap_or("—")))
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
