use super::*;

#[path = "provider_dialog.rs"]
mod dialog;

impl Desktop {
  pub(super) fn enabled_agents(&self) -> impl Iterator<Item = &str> {
    self.state["runtimeOrder"]
      .list()
      .iter()
      .map(Data::text)
      .filter(|id| self.state["providers"][*id] == "enabled")
  }

  pub fn dismiss_provider(&mut self) {
    if self.modal.as_ref().is_some_and(|(k, _)| k == "provider") {
      self.act("providerOpen", json!([false]));
      self.modal = None;
    }
  }

  pub(super) fn show_provider(&mut self, requested: &str, win: &mut Window, cx: &mut Cx) {
    let id = self
      .enabled_agents()
      .find(|id| *id == requested)
      .or_else(|| {
        self.enabled_agents().find(|id| self.data("provider-status")[*id]["phase"] == "available")
      })
      .or_else(|| self.enabled_agents().next())
      .map(str::to_owned);
    let Some(id) = id else {
      return;
    };
    if !self.modal.as_ref().is_some_and(|(k, _)| k == "provider") {
      self.act("refreshCliStatus", json!([]));
      self.api(json!(["providerStatus"]), "provider-status");
    }
    self.act("providerOpen", json!([id]));
    self.refresh_provider(&id, false);
    self.modal = Some(("provider".into(), json!(id)));
    self.focus.focus(win, cx);
  }

  pub fn refresh_provider(&self, id: &str, force: bool) {
    if !self.state["connected"].list().contains(&json!(id)) {
      return;
    }
    match id {
      "codex" => self.act("getUsage", json!([])),
      "antigravity" | "kimi" => self.act("refreshExternalAccount", json!([id,{"refresh":force}])),
      _ if force => self.act("refreshExternalAuth", json!([])),
      _ => {}
    }
  }

  fn profile_controls(&self, cx: &Cx) -> Div {
    let c = self.colors;
    let account = &self.state["externalAccounts"]["kimi"];
    let linked = account["profileStatus"] == "connected";
    let busy = self.state["externalProfileLoading"]["kimi"].flag() || self.profile_window.is_some();
    let link = if busy {
      cmd("cancel-profile")
    } else if linked {
      run("disconnectExternalProfile", json!(["kimi"]))
    } else {
      cmd("connect-profile")
    };
    let title = if linked { "Kimi profile connected" } else { "Kimi profile" };
    let desc = if linked {
      "Your display name and avatar come from an isolated Kimi Web session."
    } else {
      "Connect an isolated Kimi Web session to show your display name and avatar."
    };
    column()
      .flex_none()
      .p(ui_size(12.))
      .gap(ui_size(5.))
      .rounded(ui_size(12.))
      .border_1()
      .border_color(c.light)
      .bg(c.under)
      .child(
        row()
          .gap(ui_size(10.))
          .child(
            column()
              .flex_1()
              .min_w_0()
              .gap(ui_size(3.))
              .child(self.t(title))
              .child(div().text_size(ui_size(11.)).text_color(c.muted).child(self.t(desc))),
          )
          .child(
            self
              .button("connect-profile", link, cx)
              .h(ui_size(26.))
              .rounded_full()
              .border_1()
              .border_color(c.border)
              .text_size(ui_size(11.))
              .child(self.t(if busy {
                "Cancel"
              } else if linked {
                "Disconnect"
              } else {
                "Connect profile"
              })),
          ),
      )
      .when_some(account["errors"]["profile"].as_str(), |d, e| {
        d.child(div().text_color(c.danger).child(e.to_owned()))
      })
      .child(
        div()
          .text_size(ui_size(10.))
          .text_color(c.faint)
          .child(self.t("Kimi Code credentials and quota access remain separate.")),
      )
  }

  fn kimi_limits(&self, cx: &Cx) -> Div {
    let c = self.colors;
    let s = &self.state;
    let account = &s["externalAccounts"]["kimi"];
    let details = &s["kimiUsage"];
    let mut content = column().flex_none().gap(ui_size(10.)).child(self.profile_controls(cx));
    if details["windows"].list().is_empty()
      && !account["usage"]["parallel"].is_object()
      && details["details"].list().is_empty()
      && details["extra"].list().is_empty()
    {
      let message = if s["externalAccountLoading"]["kimi"].flag() {
        "Checking account…"
      } else {
        "Kimi usage is unavailable"
      };
      content = content.child(div().text_color(c.muted).child(self.t(message)));
      if let Some(error) = account["errors"]["usage"].as_str() {
        content = content.child(div().text_color(c.danger).child(error.to_owned()));
      }
      return content;
    }
    let mut usage = column()
      .flex_none()
      .px(ui_size(12.))
      .py(ui_size(10.))
      .gap(ui_size(10.))
      .rounded(ui_size(12.))
      .bg(c.under)
      .border_1()
      .border_color(c.light);
    for item in details["windows"].list() {
      usage = usage.child(self.limit_bar(
        item["label"].text(),
        item["remaining"].number(0.),
        item["reset"].text(),
      ));
    }
    let parallel = &account["usage"]["parallel"];
    if parallel.is_object() {
      let mut counts = vec![];
      for (id, title) in [("used", "used"), ("remaining", "left"), ("limit", "limit")] {
        if !parallel[id].is_null() {
          counts.push(format!("{} {}", parallel[id], self.t(title)));
        }
      }
      usage = usage.child(
        row()
          .text_size(ui_size(11.))
          .child(self.t("Parallel requests"))
          .child(space())
          .child(counts.join(" · ")),
      );
    }
    for (key, title) in [("details", "Total quota"), ("extra", "Extra Usage")] {
      if details[key].list().is_empty() {
        continue;
      }
      usage = usage.child(
        row()
          .pt(ui_size(8.))
          .border_t_1()
          .border_color(c.light)
          .child(self.t(title))
          .child(space())
          .when(key == "extra", |d| d.child(self.t(details["status"].text()))),
      );
      for detail in details[key].list() {
        usage = usage.child(
          row()
            .text_color(c.sub)
            .text_size(ui_size(11.))
            .child(label(self.t(detail[0].text())))
            .child(space())
            .child(label(self.t(detail[1].text()))),
        );
      }
    }
    content.child(usage).when(!details["meta"].text().is_empty(), |d| {
      d.child(div().text_color(c.faint).text_size(ui_size(10.)).child(details["meta"].text().to_owned()))
    })
  }
}
