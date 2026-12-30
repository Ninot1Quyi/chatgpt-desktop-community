use super::*;
use gpui_component::{Sizable, spinner::Spinner};

impl Desktop {
  pub fn provider_dialog(&self, id: &str, cx: &Cx) -> Stateful<Div> {
    let s = &self.state;
    let c = self.colors;
    let agents = self.enabled_agents().collect::<Vec<_>>();
    let mut tabs = row().flex_none().rounded(ui_size(10.)).bg(c.under).p(ui_size(3.)).gap(ui_size(3.));
    for agent in &agents {
      let agent = *agent;
      tabs = tabs.child(
        self
          .button(format!("tab-{agent}"), command("provider", json!(agent)), cx)
          .flex_1()
          .min_w_0()
          .h(ui_size(28.))
          .gap(ui_size(6.))
          .px(ui_size(3.))
          .text_size(ui_size(12.))
          .when(agent == id, |d| d.bg(c.surface).shadow_sm())
          .child(agent_icon(agent, 15., c.fg))
          .child(label(agent_name(agent)))
          .when(self.data("provider-status")[agent]["phase"] == "available", |d| {
            d.child(icon("ArrowUp", 12.).text_color(c.accent))
          }),
      );
    }
    let mut content = column()
      .id(format!("provider-{id}"))
      .overflow_y_scroll()
      .min_h_0()
      .gap(ui_size(12.))
      .text_size(ui_size(12.));
    let connected = s["connected"].list().contains(&json!(id));
    let account = &s["externalAccounts"][id];
    let loading = s["externalAccountLoading"][id].flag();
    let groups = account["groups"].list();
    let error = s["externalAccountErrors"][id].as_str();
    if !connected {
      content = content.child(self.cli_row(id, cx).py(ui_size(8.)));
    } else {
      let detail = s["externalAuth"][id]["detail"].text();
      let (name, line) = match id {
        "codex" => (
          self.state["profile"]["name"]
            .as_str()
            .or(s["account"]["email"].as_str())
            .map(str::to_owned)
            .unwrap_or_else(|| self.t("Codex account")),
          self.t(s["account"]["email"].as_str().unwrap_or("Signed in")),
        ),
        "kimi" => (
          self.t(account["profile"]["username"].as_str().unwrap_or("Kimi Code account")),
          self.t(s["kimiUsage"]["line"].as_str().filter(|s| !s.is_empty()).unwrap_or(
            if detail == "oauth_credentials" { "OAuth credentials" } else { "Saved credentials" },
          )),
        ),
        _ => (
          agent_name(id).to_owned(),
          self.t(match detail {
            "oauth_token" => "OAuth token",
            "" => "Signed in",
            _ => detail,
          }),
        ),
      };
      let photo = account["profile"]["avatar"].text();
      let avatar = row()
        .flex_none()
        .size(ui_size(44.))
        .rounded_full()
        .overflow_hidden()
        .justify_center()
        .bg(c.under)
        .border_1()
        .border_color(c.light);
      let avatar = match crate::conversations::image_source(photo) {
        Some(source) => avatar.child(img(source).size_full().object_fit(ObjectFit::Cover)),
        None => avatar.child(agent_icon(id, 22., c.fg)),
      };
      content = content.child(
        row()
          .flex_none()
          .gap(ui_size(12.))
          .child(avatar)
          .child(
            column()
              .min_w_0()
              .flex_1()
              .child(label(name).font_weight(FontWeight::MEDIUM).text_size(ui_size(14.)))
              .child(label(line).text_color(c.muted)),
          )
          .when(id == "codex", |d| d.child(s["planLabel"].text().to_owned()))
          .when(loading && id == "antigravity", |d| {
            let slot = row().flex_none().size(ui_size(28.)).justify_center().text_color(c.muted);
            d.child(if self.reduce_motion(cx) {
              slot.child(icon("RefreshCw", 16.))
            } else {
              slot.child(Spinner::new().with_size(px(15.)).color(c.muted))
            })
          })
          .when(!loading, |d| {
            d.child(self.tool(
              "refresh-provider",
              "RefreshCw",
              command("refresh-provider", json!(id)),
              cx,
            ))
          }),
      );
      if id == "codex" {
        content = content.child(
          self
            .codex_limits(true, cx)
            .rounded(ui_size(12.))
            .p(ui_size(12.))
            .bg(c.under)
            .border_1()
            .border_color(c.light),
        );
      } else if id == "kimi" {
        content = content.child(self.kimi_limits(cx));
      } else if !groups.is_empty() {
        // Keep the last completed rows mounted during a refresh. Only the
        // fixed-size indicator and the timestamp line change state.
        if let Some(checked) =
          account["checkedAt"].as_i64().and_then(chrono::DateTime::from_timestamp_millis)
        {
          let local = checked.with_timezone(&chrono::Local);
          let today = local.date_naive() == chrono::Local::now().date_naive();
          let time = local.format(if today { "%H:%M:%S" } else { "%-m/%-d %H:%M" });
          let mut line = format!("{} {time}", self.tr("Last checked", "上次查询"));
          if loading {
            line.push_str(&self.tr(" · Refreshing…", " · 正在刷新…"));
          } else if error.is_some() {
            line.push_str(&self.tr(" · Refresh failed", " · 刷新失败"));
          }
          content = content.child(div().text_size(ui_size(11.)).text_color(c.muted).child(line));
        }
        for group in groups {
          let mut items = column()
            .flex_none()
            .gap(ui_size(8.))
            .child(label(group["name"].text().to_owned()).font_weight(FontWeight::MEDIUM));
          for item in group["buckets"].list() {
            let date = chrono::DateTime::parse_from_rfc3339(item["reset"].text())
              .ok()
              .map(|d| d.with_timezone(&chrono::Local).format("%-m/%-d %H:%M").to_string())
              .unwrap_or_default();
            items = items.child(self.limit_bar(item["name"].text(), item["remaining"].number(0.), &date));
          }
          content = content.child(items);
        }
      } else if loading && account.is_null() {
        content = content.child(self.t("Checking account…"));
      } else {
        let message =
          self.t("Usage data is not available for {provider}.").replace("{provider}", agent_name(id));
        content = content.child(div().text_color(c.muted).child(message));
      }
      if let Some(error) = error
        && (id != "antigravity" || groups.is_empty())
      {
        content = content.child(div().text_color(c.danger).child(error.to_owned()));
      }
    }
    let mut header = row()
      .flex_none()
      .gap(ui_size(10.))
      .font_weight(FontWeight::SEMIBOLD)
      .text_size(ui_size(16.))
      .child(self.t("Providers"));
    #[cfg(debug_assertions)]
    if self.client.backend.sample_data {
      header = header.child(self.sample_badge());
    }
    header = header.child(space()).child(self.tool("close-provider", "X", cmd("dismiss"), cx));
    let mut body = column()
      .id("provider-dialog")
      .w(ui_size(if agents.len() > 3 { 524. } else { 460. }))
      .max_w(relative(0.94))
      .max_h(relative(0.85))
      .bg(c.raised)
      .rounded(ui_size(18.))
      .shadow(shadow(c.dark))
      .occlude()
      .gap(ui_size(14.))
      .p(ui_size(20.))
      .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
      .child(header)
      .child(tabs)
      .child(content);
    let source = s["cliStatus"][id]["source"].text();
    if connected
      && (self.confirm_cli.as_deref() == Some(id) || s["cliErrors"][id].is_string() || self.cli_busy(id))
    {
      body = body.child(self.cli_row(id, cx).pt(ui_size(10.)).border_t_1().border_color(c.light));
    } else if matches!(source, "external" | "managed") && (connected || id != "antigravity") {
      let info = &self.data("provider-status")[id];
      let install = !self.updates_busy()
        && !info["custom"].flag()
        && matches!(info["phase"].text(), "available" | "failed")
        && info["latest"].is_string();
      let version = info["current"].text();
      let origin = if source == "managed" {
        self.tr("App CLI", "应用内 CLI")
      } else {
        self.tr("System CLI", "系统 CLI")
      };
      let status = match info["phase"].text() {
        "installing" => "Updating…",
        "current" => "You're up to date",
        "restart" => "Restart the app to use the new version",
        "available" if info["custom"].flag() => "Custom CLI · Update manually",
        "failed" => "Update failed. Check again to retry.",
        _ => "",
      };
      body = body.child(
        row()
          .flex_none()
          .gap(ui_size(6.))
          .pt(ui_size(10.))
          .border_t_1()
          .border_color(c.light)
          .text_color(c.muted)
          .text_size(ui_size(11.))
          .child(format!("{origin}  {version}"))
          .child(space())
          .child(label(self.t(status)))
          .when(install, |d| {
            d.child(
              self
                .button("upgrade-provider", command("install-provider", json!([id, info["latest"]])), cx)
                .text_color(c.accent)
                .child(format!("{} {}", self.t("Update"), info["latest"].text())),
            )
          })
          .when(!install && id != "antigravity", |d| {
            d.child(self.tool("check-providers", "RefreshCw", cmd("check-providers"), cx))
          })
          .when(connected, |d| {
            d.when_some(self.cli_button(id, cx), |d, button| d.child(button.text_color(c.fg)))
          }),
      );
    }
    div()
      .id("provider-mask")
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
}
