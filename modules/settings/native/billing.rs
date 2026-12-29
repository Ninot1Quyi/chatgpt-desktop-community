use super::*;

fn link(url: &str) -> Intent {
  run("api", json!(["openExternal", url]))
}

impl Desktop {
  pub fn usage_reminder(&self, cx: &Cx) -> Div {
    let c = self.colors;
    let reminder = &self.state["usageReminder"];
    let percent = reminder["remaining"].number(0.);
    let title = self.t("Codex · {percent}% left").replace("{percent}", &format!("{percent:.0}"));
    let mut message =
      self.t(if reminder["weekly"].flag() { "Resets every week" } else { "Resets periodically" });
    if let Some(reset) = reminder["reset"].as_str() {
      message.push_str(&self.t(" · Next reset is on {date}").replace("{date}", reset));
    }
    column()
      .flex_none()
      .mx(ui_size(8.))
      .mb(ui_size(8.))
      .p(ui_size(12.))
      .rounded(ui_size(12.))
      .border_1()
      .border_color(c.light)
      .bg(c.surface)
      .text_size(ui_size(13.))
      .gap(ui_size(8.))
      .text_color(c.fg)
      .child(
        row()
          .font_weight(FontWeight::MEDIUM)
          .child(title)
          .child(space())
          .child(self.tool("close-reminder", "X", run("dismissUsage", json!([])), cx).size(ui_size(16.))),
      )
      .child(div().text_size(ui_size(12.)).text_color(c.muted).child(message))
      .child(self.progress_line(percent.max(2.), c.fg))
      .child(
        self
          .solid_button("add-credits", link("https://chatgpt.com/pricing"), cx)
          .bg(c.fg)
          .text_color(c.surface)
          .mt(ui_size(4.))
          .rounded_full()
          .h(ui_size(32.))
          .child(self.t("Add credits")),
      )
  }
  fn progress_line(&self, percent: f32, tint: Hsla) -> Div {
    div()
      .rounded_full()
      .bg(self.colors.active)
      .h(ui_size(4.))
      .child(div().rounded_full().bg(tint).h_full().w(relative((percent / 100.).clamp(0., 1.))))
  }
  pub(super) fn limit_bar(&self, name: &str, remaining: f32, reset: &str) -> Div {
    let c = self.colors;
    let mut text =
      if reset.is_empty() { String::new() } else { self.t("Resets {date} · ").replace("{date}", reset) };
    text.push_str(&self.t("{percent}% left").replace("{percent}", &format!("{remaining:.0}")));
    let mut title = self.t(name);
    if self.zh
      && let Some(period) = name.strip_suffix(" usage limit")
      && let Some((n, unit)) = period.split_once('-')
      && n.parse::<usize>().is_ok()
    {
      let unit = match unit {
        "week" => "周",
        "day" => "天",
        "hour" => "小时",
        "minute" => "分钟",
        v => v,
      };
      title = format!("{n} {unit}用量限制");
    }
    column()
      .flex_none()
      .gap(ui_size(6.))
      .child(
        row()
          .gap(ui_size(6.))
          .text_size(ui_size(12.))
          .child(label(title))
          .child(space())
          .child(div().text_size(ui_size(11.)).text_color(c.muted).child(text)),
      )
      .child(
        self
          .progress_line(
            remaining.max(2.),
            if remaining <= 15. {
              c.danger
            } else if remaining <= 40. {
              c.warning
            } else {
              c.success
            },
          )
          .h(ui_size(6.)),
      )
  }
  pub(super) fn codex_limits(&self, compact: bool, cx: &Cx) -> Div {
    let s = &self.state;
    let c = self.colors;
    let mut body = column().flex_none().gap(ui_size(12.));
    let sections = s["codexUsage"].list();
    let error = s["usageError"].text();
    if !error.is_empty() || sections.is_empty() {
      let text = if !error.is_empty() {
        format!("{} · {error}", self.t("Usage data is not available"))
      } else if s["billing"].is_object() || !s["connected"].list().iter().any(|id| id == "codex") {
        self.t("Usage data is not available for {provider}.").replace("{provider}", "Codex")
      } else {
        self.t("Loading…")
      };
      body = body.child(div().text_color(c.muted).text_size(ui_size(12.)).child(text));
    }
    for (i, section) in sections.iter().enumerate() {
      let windows = section["windows"].list();
      if windows.is_empty() {
        continue;
      }
      let title = section["title"].text();
      let mut card = if compact {
        super::sections::SettingsCard::inline(
          column().gap(ui_size(12.)).when(i > 0, |d| d.child(self.t(title))),
        )
      } else {
        self.card(title)
      };
      for win in windows {
        let bar = self.limit_bar(win["label"].text(), win["remaining"].number(0.), win["reset"].text());
        card = card.child(if compact { bar } else { bar.px(ui_size(16.)).py(ui_size(14.)) });
      }
      if let Some(reason) = section["reached"].as_str() {
        card = card.child(self.tile("Limit reached", reason, div()));
      }
      body = body.child(card);
    }
    let resets = &s["billing"]["resets"];
    if resets.is_object() {
      let count = resets["count"].as_u64();
      let credits = resets["credits"].list();
      let desc = if let Some(count) = count.filter(|&count| credits.len() < count as usize) {
        let n = credits.len();
        self.tr(
          &format!("{n} of {count} reset details are currently available."),
          &format!("当前可查看 {count} 次重置中的 {n} 次详情。"),
        )
      } else {
        self.t("Earned resets that can restore eligible usage windows.")
      };
      let mut card = self.card("Usage limit resets").child(self.tile(
        "Available resets",
        &desc,
        label(count.map_or_else(|| "—".into(), |count| count.to_string())),
      ));
      for credit in credits {
        let status = credit["status"].text();
        let expiry = if let Some(date) = credit["expiry"].as_str() {
          format!("{} {date}", self.t("Expires"))
        } else {
          self.t("No expiry reported")
        };
        let desc = [credit["description"].text(), &expiry]
          .into_iter()
          .filter(|s| !s.is_empty())
          .collect::<Vec<_>>()
          .join(" · ");
        let control = if status == "available" && !s["usageBusy"].flag() {
          self
            .button(
              format!("reset-credit-{}", credit["id"]),
              run("resetUsage", json!([credit["id"]])),
              cx,
            )
            .border_1()
            .border_color(c.border)
            .rounded_full()
            .text_size(ui_size(12.))
            .child(self.t("Use reset"))
            .into_any_element()
        } else {
          label(self.t(if status == "available" { "Loading…" } else { status })).into_any_element()
        };
        card = card.child(self.tile(credit["title"].as_str().unwrap_or("Full reset"), &desc, control));
      }
      body = body.child(card);
    }
    body
  }
  pub(super) fn billing_section(&self, cx: &Cx) -> Div {
    let c = self.colors;
    let data = &self.state["billing"];
    let mut body = column().gap(ui_size(12.)).text_size(ui_size(13.));
    #[cfg(debug_assertions)]
    if self.client.backend.sample_data {
      body = body.child(row().child(self.sample_badge()));
    }
    if data.is_object() {
      let plan = if let Some(name) = data["plan"].as_str() {
        self.tr(&format!("{name} plan"), &format!("{name} 套餐"))
      } else {
        self.t("Plan unavailable")
      };
      body = body.child(
        self.card("Your plan").child(
          self.tile(
            &plan,
            "",
            row()
              .gap(ui_size(6.))
              .child(self.tool("usage-refresh", "RefreshCw", run("getUsage", json!([])), cx))
              .child(
                self
                  .button("view-plans", link("https://chatgpt.com/pricing"), cx)
                  .border_1()
                  .border_color(c.border)
                  .rounded_full()
                  .text_size(ui_size(12.))
                  .child(self.t("View plans")),
              ),
          ),
        ),
      );
      let credits = &data["credits"];
      let limit = &data["limit"];
      if credits.is_object() || limit.is_object() || data["spendControlReached"].flag() {
        let mut controls = self.card("Credits and spend control");
        if credits.is_object() {
          let (balance, desc) = if credits["unlimited"].flag() {
            (self.t("Unlimited"), "The account reports unlimited credits.")
          } else if credits["hasCredits"].flag() {
            (
              self.t(credits["balance"].as_str().unwrap_or("Available")),
              "Current backend-reported credit balance.",
            )
          } else {
            (self.t("Not available"), "No separate credit balance is available for this account.")
          };
          controls = controls.child(self.tile("Credits balance", desc, label(balance)));
        }
        if limit.is_object() {
          let reset = if let Some(date) = limit["reset"].as_str() {
            self.t("Resets {date}").replace("{date}", date)
          } else {
            self.t("Resets on the next billing cycle")
          };
          let number =
            |name: &str| limit[name].as_number().map_or_else(|| "—".into(), ToString::to_string);
          let mut amount = format!("{} / {}", number("used"), number("limit"));
          if let Some(left) = limit["remainingPercent"].as_number() {
            amount.push_str(" · ");
            amount.push_str(&self.t("{percent}% left").replace("{percent}", &left.to_string()));
          }
          controls = controls.child(self.tile("Monthly usage limit", &reset, label(amount)));
        }
        if data["spendControlReached"].flag() {
          controls = controls.child(self.tile(
            "Spend control reached",
            "This account has reached its configured spending limit.",
            div(),
          ));
        }
        body = body.child(controls);
      }
    }
    body.child(self.codex_limits(false, cx)).child(
      self.card("Cancel plan").child(
        self.tile(
          "Your subscription is managed through ChatGPT.",
          "",
          self
            .button("billing", link("https://chatgpt.com/billing"), cx)
            .text_color(c.accent)
            .child(self.t("Go to billing")),
        ),
      ),
    )
  }
}
