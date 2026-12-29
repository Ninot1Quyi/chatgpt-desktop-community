use super::*;

pub(super) const APPROVAL_OPTIONS: [(&str, &str); 3] =
  [("on-request", "On request"), ("untrusted", "Auto-review"), ("never", "Full access")];
pub(super) const SANDBOX_OPTIONS: [(&str, &str); 2] =
  [("workspace-write", "Workspace write"), ("danger-full-access", "Full access")];

impl Desktop {
  pub(super) fn config_approval(&self) -> &str {
    self.data("config")["config"]["approval_policy"].as_str().unwrap_or("on-request")
  }
  pub(super) fn config_sandbox(&self) -> &str {
    self.data("config")["config"]["sandbox_mode"].as_str().unwrap_or("workspace-write")
  }
  fn intro_link(&self, message: &str, url: &str, cx: &Cx) -> Div {
    row()
      .mt(ui_size(-12.))
      .line_height(ui_size(19.5))
      .gap(ui_size(4.))
      .text_color(self.colors.muted)
      .child(self.t(message))
      .child(
        self
          .control("learn-more", run("api", json!(["openExternal", url])), cx)
          .px_0()
          .h(ui_size(19.5))
          .hover(|s| s.underline())
          .text_color(self.colors.accent)
          .child(self.t("Learn more")),
      )
  }
  pub(super) fn configuration(&self, cx: &Cx) -> Div {
    let cfg = |key: &'static str, title: &str, path: String| {
      self.tile(
        title,
        "",
        self.settings_button(key, "Open config.toml", run("api", json!(["openPath", path])), cx),
      )
    };
    let home = self.state["codexHome"]
      .as_str()
      .map(str::to_owned)
      .unwrap_or_else(|| format!("{}/.codex", self.state["appInfo"]["home"].text()));
    let cwd = self.cwd().trim_end_matches(['\\', '/']);
    let mut files = self.card("Custom config.toml settings").child(cfg(
      "user-config",
      "User config",
      format!("{home}/config.toml"),
    ));
    if !cwd.is_empty() {
      files = files.child(cfg(
        "project-config",
        cwd.rsplit(['\\', '/']).next().unwrap_or(cwd),
        format!("{cwd}/.codex/config.toml"),
      ));
    }
    let approval = self.config_approval();
    let sandbox = self.config_sandbox();
    let policy = APPROVAL_OPTIONS
      .into_iter()
      .find(|(id, _)| *id == approval)
      .map(|(_, name)| name)
      .unwrap_or(approval);
    let mode =
      SANDBOX_OPTIONS.into_iter().find(|(id, _)| *id == sandbox).map(|(_, name)| name).unwrap_or(sandbox);
    column()
      .gap(ui_size(24.))
      .text_size(ui_size(13.))
      .child(
        self
          .intro_link(
            "Configure approval policy and sandbox settings.",
            "https://developers.openai.com/codex/config",
            cx,
          )
          .mb(ui_size(-8.)),
      )
      .child(files)
      .child(
        self
          .card("Permissions")
          .child(self.tile(
            "Approval policy",
            "Choose when ChatGPT asks for approval",
            self.choice("approval", policy, menu("config-approval"), cx),
          ))
          .child(self.tile(
            "Sandbox settings",
            "Choose how much ChatGPT can do when running commands",
            self.choice("sandbox", mode, menu("config-sandbox"), cx),
          )),
      )
  }
  pub(super) fn hooks_section(&self, cx: &Cx) -> Div {
    let c = self.colors;
    let groups = &self.state["hookGroups"];
    let mut body = column().text_size(ui_size(13.)).gap(ui_size(14.)).child(self.intro_link(
      "Manage lifecycle hooks from config and enabled plugins.",
      "https://developers.openai.com/codex/hooks",
      cx,
    ));
    if groups.is_null() || groups["loading"].flag() {
      return body.child(self.t("Loading…"));
    }
    if let Some(error) = groups["error"].as_str() {
      return body.child(div().text_color(c.danger).child(error.to_owned()));
    }
    let mut total = 0;
    for (key, title) in
      [("user", "From Config"), ("plugins", "From Plugins"), ("projects", "From Projects")]
    {
      if groups[key].list().is_empty() {
        continue;
      }
      let mut card = self.card(title);
      let entries: Vec<(&str, &[Value])> = if key == "user" {
        vec![("User config", groups[key].list())]
      } else {
        groups[key].list().iter().map(|entry| (entry["label"].text(), entry["hooks"].list())).collect()
      };
      for (name, hooks) in entries {
        let id = format!("hook-{key}-{name}");
        let open = self.expanded.contains(&id);
        let n = hooks.len();
        total += n;
        let count =
          self.tr(&format!("{n} hook{}", if n == 1 { "" } else { "s" }), &format!("{n} 个钩子"));
        card = card.child(
          self
            .button(id.clone(), command("expand", json!(id)), cx)
            .h(ui_size(44.))
            .px(ui_size(16.))
            .gap(ui_size(6.))
            .child(label(self.t(name)))
            .child(space())
            .child(div().text_color(c.muted).child(count))
            .child(icon(if open { "ChevronDown" } else { "ChevronRight" }, 12.)),
        );
        if !open {
          continue;
        }
        for hook in hooks {
          let command = hook["command"].text().to_owned();
          let title = command.clone();
          card = card.child(
            row()
              .px(ui_size(16.))
              .py(ui_size(6.))
              .gap(ui_size(16.))
              .font_family(self.mono_font())
              .child(
                label(hook["eventName"].text().to_owned())
                  .text_size(ui_size(12.))
                  .text_color(c.sub)
                  .flex_none(),
              )
              .child(space())
              .child(
                label(command)
                  .id(format!("hook-item-{key}-{name}-{}", hook["key"]))
                  .text_color(c.muted)
                  .text_size(ui_size(11.))
                  .tooltip(move |win, cx| {
                    gpui_component::tooltip::Tooltip::new(title.clone()).build(win, cx)
                  }),
              ),
          );
        }
      }
      body = body.child(card);
    }
    body.when(total == 0, |d| d.child(div().text_color(c.muted).child(self.t("No hooks configured"))))
  }
  pub(super) fn connections_section(&self, cx: &Cx) -> Div {
    let c = self.colors;
    let state = &self.state["devices"];
    let busy = state["busy"].text();
    let enabled = state["enabled"].flag();
    let button = |id: &'static str, text: &str, active: bool| {
      let action = if active && busy.is_empty() { run("device", json!([id])) } else { Intent::Disabled };
      self.settings_button(id, text, action, cx)
    };
    let server = state["server"].text();
    let status = match state["status"].as_str() {
      Some(status) => {
        [server, &self.t(status)].into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(" · ")
      }
      None if state.is_null() || busy == "refresh" => self.t("Loading…"),
      _ => self.t("Remote control status unavailable"),
    };
    let environment = state["environment"].as_str();
    let env = environment
      .map(|id| format!("{} · {id}", self.t("Environment")))
      .unwrap_or_else(|| self.t("Enable remote control to receive an environment from the service"));
    let code = state["code"].as_str();
    let pairing = if let Some(code) = code {
      let mut description = format!("{} · {code}", self.t("Pairing code"));
      if let Some(sec) = state["expires"].as_i64().filter(|n| *n > 0)
        && let Some(date) = chrono::DateTime::from_timestamp(sec, 0)
      {
        description.push_str(&format!(
          " · {} {}",
          self.t("Expires"),
          date.with_timezone(&chrono::Local).format("%H:%M")
        ));
      }
      description
    } else {
      self.t("Create a pairing code from the service")
    };
    let control = self
      .card("Control this computer")
      .child(self.tile(
        "Remote control",
        &status,
        button("refresh", if busy == "refresh" { "Refreshing…" } else { "Refresh" }, true),
      ))
      .child(self.tile(
        "Allow connections",
        &env,
        self.toggle(
          "remote",
          enabled,
          run("device", json!([if enabled { "disable" } else { "enable" }])),
          cx,
        ),
      ))
      .child(
        self.tile(
          "Pair a new device",
          &pairing,
          row()
            .gap(ui_size(8.))
            .when(code.is_some(), |d| d.child(button("check", "Check", enabled)))
            .child(button(
              "pair",
              if busy == "pair" {
                "Working…"
              } else if code.is_some() {
                "New code"
              } else {
                "Start pairing"
              },
              enabled,
            )),
        ),
      );
    let mut devices = self.card("Devices that can control this computer");
    let clients = state["clients"].list();
    if clients.is_empty() {
      let message = if state["clients"].is_null() {
        "Loading…"
      } else if environment.is_none() {
        "Remote control has not provided an environment yet."
      } else {
        "No devices are currently allowed to control this computer."
      };
      devices = devices
        .child(div().p(ui_size(16.)).text_size(ui_size(12.)).text_color(c.muted).child(self.t(message)));
    }
    for client in clients {
      devices = devices.child(
        self.tile(
          client["title"].text(),
          client["description"].text(),
          self
            .button(
              format!("remove-client-{}", client["id"]),
              run("device", json!(["revoke", client["id"]])),
              cx,
            )
            .text_color(c.danger)
            .child(self.t("Remove")),
        ),
      );
    }
    column()
      .gap(ui_size(24.))
      .text_size(ui_size(13.))
      .child(control)
      .when_some(state["error"].as_str(), |d, error| {
        d.child(div().text_size(ui_size(12.)).text_color(c.danger).child(error.to_owned()))
      })
      .child(devices)
  }
}
