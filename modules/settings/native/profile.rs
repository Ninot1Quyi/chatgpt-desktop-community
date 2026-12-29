use super::*;

fn tokens(value: &Value) -> String {
  let Some(n) = value.as_f64() else {
    return "—".into();
  };
  for (amount, unit) in [(1e9, "B"), (1e6, "M"), (1e3, "K")] {
    if n >= amount {
      return format!("{:.1}{unit}", n / amount);
    }
  }
  format!("{n:.0}")
}

fn duration(value: &Value) -> String {
  let Some(sec) = value.as_f64() else {
    return "—".into();
  };
  let h = (sec / 3600.).floor();
  let m = ((sec % 3600.) / 60.).round();
  if h > 0. {
    format!("{h}h {m}m")
  } else if m > 0. {
    format!("{m}m")
  } else {
    format!("{sec:.0}s")
  }
}

impl Desktop {
  pub fn avatar_action(&self) -> &'static str {
    if self.local_avatar.is_some() { "Change avatar" } else { "Upload avatar" }
  }

  pub(super) fn choose_avatar(&mut self, window: &mut Window, cx: &mut Cx) {
    if self.choosing_avatar {
      return;
    }
    self.choosing_avatar = true;
    let title = self.t(self.avatar_action());
    cx.spawn_in(window, async move |this, cx| {
      let selection = rfd::AsyncFileDialog::new()
        .set_title(&title)
        .add_filter("PNG, JPEG, WebP, GIF", &["png", "jpeg", "jpg", "webp", "gif"])
        .pick_file()
        .await;
      let result = if let Some(file) = selection {
        Some(blocking::unblock(move || crate::preferences::avatar::prepare(file.path())).await)
      } else {
        None
      };
      let _ = this.update(cx, |app, cx| {
        app.choosing_avatar = false;
        match result {
          Some(Ok(photo)) => app.act("setLocalAvatar", json!([photo])),
          Some(Err(_)) => {
            app.notice = app.t("Choose a PNG, JPEG, WebP or GIF up to 20 MB and 36 megapixels.")
          }
          None => {}
        }
        cx.notify();
      });
    })
    .detach();
  }

  pub fn avatar_button(&self, sidebar: bool, cx: &Cx) -> Button {
    let c = self.colors;
    let size = if sidebar { 20. } else { 48. };
    let tooltip = self.t(self.avatar_action());
    let avatar = row()
      .size(ui_size(size))
      .flex_none()
      .justify_center()
      .rounded_full()
      .overflow_hidden()
      .bg(c.accent_soft)
      .text_color(c.accent);
    let avatar = match &self.local_avatar {
      Some(source) => {
        avatar.child(img(source.clone()).size_full().rounded_full().object_fit(ObjectFit::Cover))
      }
      None => avatar.child(icon("UserRound", if sidebar { 13. } else { 23. })),
    };
    self
      .button(if sidebar { "sidebar-avatar" } else { "profile-avatar" }, cmd("choose-avatar"), cx)
      .relative()
      .size(ui_size(if sidebar { 34. } else { 48. }))
      .px_0()
      .rounded_full()
      .child(avatar)
      .when(!sidebar, |d| {
        d.child(
          row()
            .absolute()
            .right(ui_size(-2.))
            .bottom(ui_size(-1.))
            .size(ui_size(19.))
            .rounded_full()
            .justify_center()
            .border_1()
            .border_color(c.border)
            .bg(c.surface)
            .text_color(c.sub)
            .child(icon("Camera", 12.)),
        )
      })
      .tooltip(move |win, cx| gpui_component::tooltip::Tooltip::new(tooltip.clone()).build(win, cx))
  }

  pub(super) fn profile_section(&self, cx: &Cx) -> Div {
    let s = &self.state;
    let c = self.colors;
    let report = &s["profileReport"];
    let summary = &report["summary"];
    let handle = s["profile"]["username"].as_str().filter(|v| !v.is_empty() && !v.contains('@'));
    let plan = s["planLabel"].text();
    let identity = row()
      .gap(ui_size(10.))
      .flex_none()
      .child(self.avatar_button(false, cx))
      .child(
        column()
          .flex_1()
          .min_w_0()
          .gap(ui_size(2.))
          .child(
            row()
              .min_w_0()
              .gap(ui_size(6.))
              .child(label(self.account_name()).text_size(ui_size(15.)).font_weight(FontWeight::MEDIUM))
              .when_some(handle, |d, name| d.child(label(format!("@{name}")).text_color(c.muted)))
              .when(!plan.is_empty(), |d| d.child(label(format!("· {plan}")).text_color(c.sub))),
          )
          .child(
            row()
              .flex_wrap()
              .gap(ui_size(8.))
              .text_size(ui_size(12.))
              .child(
                self
                  .button("edit-avatar", cmd("choose-avatar"), cx)
                  .h(ui_size(21.))
                  .px_0()
                  .text_color(c.accent)
                  .child(self.t(self.avatar_action())),
              )
              .when(self.local_avatar.is_some(), |d| {
                d.child(
                  self
                    .button("remove-avatar", run("setLocalAvatar", json!([null])), cx)
                    .h(ui_size(21.))
                    .px_0()
                    .text_color(c.muted)
                    .child(self.t("Remove avatar")),
                )
              }),
          ),
      )
      .when(handle.is_some(), |d| {
        d.child(
          self
            .button("share-profile", cmd("share-profile"), cx)
            .text_size(ui_size(12.))
            .border_1()
            .border_color(c.border)
            .child(self.t("Share")),
        )
      })
      .child(
        self
          .button(
            "edit-profile",
            run("api", json!(["openExternal", "https://chatgpt.com/#settings/Profile"])),
            cx,
          )
          .text_size(ui_size(12.))
          .border_1()
          .border_color(c.border)
          .child(self.t("Edit")),
      );
    let days = |k: &str| {
      summary[k]
        .as_u64()
        .map_or_else(|| "—".to_owned(), |n| if self.zh { format!("{n} 天") } else { format!("{n} days") })
    };
    let stats = [
      ("Lifetime tokens", tokens(&summary["lifetimeTokens"])),
      ("Peak tokens", tokens(&summary["peakDailyTokens"])),
      ("Longest chat", duration(&summary["longestRunningTurnSec"])),
      ("Current streak", days("currentStreakDays")),
      ("Longest streak", days("longestStreakDays")),
    ];
    let mut tiles = column().gap(ui_size(8.)).flex_none();
    for group in stats.chunks(3) {
      let mut line = row().gap(ui_size(8.));
      for (title, value) in group {
        line = line.child(
          column()
            .flex_1()
            .bg(c.under)
            .rounded(ui_size(12.))
            .border_1()
            .border_color(c.light)
            .py(ui_size(10.))
            .px(ui_size(12.))
            .child(div().font_weight(FontWeight::SEMIBOLD).text_size(ui_size(18.)).child(value.clone()))
            .child(div().text_size(ui_size(11.)).text_color(c.muted).child(self.t(title))),
        );
      }
      tiles = tiles.child(line.when(group.len() < 3, |d| d.child(space())));
    }
    let chart = &s["tokenChart"];
    let monthly = chart["mode"] == "monthly";
    let mut modes = row().rounded(ui_size(9.)).bg(c.under).p(ui_size(2.));
    for (id, title) in
      [("daily", "Daily"), ("weekly", "Weekly"), ("monthly", "Monthly"), ("cumulative", "Cumulative")]
    {
      modes = modes.child(
        self
          .button(id, run("profileMode", json!([id])), cx)
          .h(ui_size(24.))
          .text_size(ui_size(12.))
          .when(chart["mode"] == id, |d| d.bg(c.surface).shadow_sm())
          .child(self.t(title)),
      );
    }
    let mut activity = column()
      .gap(ui_size(12.))
      .px(ui_size(16.))
      .pb(ui_size(16.))
      .pt(ui_size(6.))
      .child(row().justify_end().child(modes));
    let rows = chart["rows"].list();
    let message = if report["loading"].flag() || report.is_null() {
      Some(self.t("Loading…"))
    } else if let Some(error) = report["error"].as_str() {
      Some(format!("{} · {error}", self.t("Usage data is not available")))
    } else if monthly && rows.is_empty() {
      Some(self.t("No token records yet."))
    } else {
      None
    };
    if let Some(msg) = message {
      activity = activity.child(
        div().py(ui_size(24.)).text_center().text_size(ui_size(12.)).text_color(c.muted).child(msg),
      );
    } else {
      let series = chart["series"].list();
      let max = series.iter().map(|v| v["value"].number(0.)).fold(1_f32, f32::max);
      let mut bars = row().gap(ui_size(6.)).h(ui_size(140.)).items_end();
      for (i, item) in series.iter().enumerate() {
        let n = item["value"].number(0.);
        let description = if item["tokens"].is_null() {
          self.t("No records")
        } else {
          format!("{} tokens", item["value"])
        };
        let title =
          format!("{} · {description}", item["fullLabel"].as_str().unwrap_or(item["label"].text()));
        let bar = column()
          .id(("bar", i))
          .h_full()
          .min_w_0()
          .flex_1()
          .gap(ui_size(4.))
          .justify_end()
          .tooltip(move |win, cx| gpui_component::tooltip::Tooltip::new(title.clone()).build(win, cx))
          .when(!item["tokens"].is_null(), |d| {
            d.child(
              div()
                .w_full()
                .rounded_t(ui_size(3.))
                .bg(if n > 0. { c.accent } else { c.active })
                .h(px((120. * n / max).max(if n > 0. { 4.8 } else { 2.4 }))),
            )
          })
          .child(
            div()
              .h(ui_size(16.))
              .text_center()
              .text_size(ui_size(10.))
              .whitespace_nowrap()
              .text_color(c.muted)
              .child(item["label"].text().to_owned()),
          );
        bars = bars.child(bar);
      }
      let mut history =
        column().rounded(ui_size(12.)).border_1().border_color(c.light).text_size(ui_size(12.)).child(
          row()
            .text_color(c.muted)
            .text_size(ui_size(11.))
            .px(ui_size(12.))
            .py(ui_size(8.))
            .child(self.t(if monthly { "Monthly totals" } else { "Recent daily records" }))
            .child(space())
            .child(self.t("Tokens")),
        );
      if rows.is_empty() {
        history =
          history.child(div().p(ui_size(12.)).text_color(c.muted).child(self.t("No token records yet.")));
      }
      for entry in rows {
        let current = monthly && series.last().is_some_and(|last| last["key"] == entry["key"]);
        history = history.child(
          row()
            .px(ui_size(12.))
            .py(ui_size(8.))
            .gap(ui_size(8.))
            .border_t_1()
            .border_color(c.light)
            .child(entry["fullLabel"].as_str().unwrap_or(entry["label"].text()).to_owned())
            .when(current, |d| d.child(div().text_color(c.muted).child(self.t("Month to date"))))
            .child(space())
            .child(tokens(&entry["tokens"])),
        );
      }
      activity = activity.child(bars).child(history);
    }
    let mut insights = self.card("Activity insights");
    let reasoning = report["reasoning"]
      .as_str()
      .map_or_else(|| "—".into(), |r| format!("{} · {}%", self.t(r), report["percent"]));
    for (title, value) in [
      ("Most used reasoning", reasoning),
      ("Skills explored", report["skills"].as_u64().map_or_else(|| "—".to_owned(), |n| n.to_string())),
      ("Total chats", report["chats"].as_str().unwrap_or("—").into()),
    ] {
      insights = insights.child(
        row()
          .px(ui_size(16.))
          .py(ui_size(12.))
          .border_t_1()
          .border_color(c.light)
          .child(self.t(title))
          .child(space())
          .child(value),
      );
    }
    column()
      .text_size(ui_size(13.))
      .gap(ui_size(24.))
      .child(identity)
      .child(tiles)
      .child(self.card("Token activity").child(activity))
      .child(insights)
  }
}
