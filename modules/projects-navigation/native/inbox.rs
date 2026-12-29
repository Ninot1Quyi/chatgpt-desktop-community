use super::*;

fn age(when: &Value) -> String {
  let stamp = when
    .as_i64()
    .map(|n| if n > 1_000_000_000_000 { n / 1000 } else { n })
    .or_else(|| chrono::DateTime::parse_from_rfc3339(when.text()).ok().map(|d| d.timestamp()));
  let Some(stamp) = stamp else {
    return String::new();
  };
  let n = (chrono::Utc::now().timestamp() - stamp).max(0) as f64;
  for (threshold, unit, name) in [
    (3600., 60., "m"),
    (86400., 3600., "h"),
    (604800., 86400., "d"),
    (2592000., 604800., "w"),
    (31536000., 2592000., "mo"),
    (f64::INFINITY, 31536000., "y"),
  ] {
    if n < threshold {
      return format!("{}{name}", (n / unit).round().max(1.));
    }
  }
  String::new()
}

impl Desktop {
  fn nav_tabs(&self, items: &[(&str, &str)], cx: &Cx) -> Div {
    let color = self.colors.fg;
    let mut tabs = row().gap(ui_size(16.)).text_size(ui_size(13.)).flex_none();
    for &(id, title) in items {
      let selected = self.nav.tab == id;
      tabs = tabs.child(
        self
          .control(format!("nav-tab-{id}"), command("nav-tab", json!(id)), cx)
          .px_0()
          .h(ui_size(19.5))
          .hover(move |d| d.text_color(color))
          .text_color(if selected { self.colors.fg } else { self.colors.muted })
          .when(selected, |d| d.font_weight(FontWeight::MEDIUM))
          .child(self.t(title)),
      );
    }
    tabs
  }

  pub(super) fn sites_view(&self, cx: &Cx) -> Stateful<Div> {
    let c = self.colors;
    let data = &self.state["navigation"];
    let new_site = self
      .button("create-site", run("openSites", json!([false])), cx)
      .rounded(ui_size(12.5))
      .border_1()
      .border_color(c.border)
      .bg(c.hover)
      .h(ui_size(32.))
      .px(ui_size(16.))
      .child(self.t("Create new site"));
    let buttons = row()
      .flex_wrap()
      .justify_center()
      .gap(ui_size(8.))
      .when(data["plugin"].is_object(), |d| {
        d.child(
          self
            .button("open-site", run("openSites", json!([true])), cx)
            .rounded(ui_size(12.5))
            .h(ui_size(32.))
            .px(ui_size(12.))
            .gap(ui_size(8.))
            .bg(c.under)
            .border_1()
            .border_color(c.border)
            .child(icon("IconNavSites", 18.))
            .child(self.t("Open Sites")),
        )
      })
      .child(new_site);
    let content = column()
      .flex_none()
      .mx_auto()
      .w_full()
      .max_w(ui_size(768.))
      .px(ui_size(28.))
      .pt(ui_size(20.))
      .gap(ui_size(8.))
      .child(div().text_size(ui_size(28.)).line_height(ui_size(34.)).child(self.t("Sites")))
      .child(
        div()
          .text_size(ui_size(16.))
          .text_color(c.sub)
          .child(self.t("Turn your ideas into live websites.")),
      )
      .child(
        column()
          .mt(ui_size(16.))
          .min_h(ui_size(420.))
          .gap(ui_size(12.))
          .justify_center()
          .items_center()
          .child(icon("IconNavSites", 32.).text_color(c.sub))
          .child(buttons)
          .when_some(data["error"].as_str(), |d, msg| {
            d.child(
              div()
                .text_size(ui_size(12.))
                .text_color(c.muted)
                .child(self.t("Sites plugin status unavailable: {error}").replace("{error}", msg)),
            )
          }),
      );
    column()
      .id("sites")
      .overflow_y_scroll()
      .flex_1()
      .min_h_0()
      .border_t_1()
      .border_color(c.light)
      .child(content)
  }

  pub(super) fn scheduled_view(&self, cx: &Cx) -> Stateful<Div> {
    let c = self.colors;
    let data = &self.state["navigation"];
    let query = self.nav.search.read(cx).value().trim().to_lowercase();
    let active = self.nav.tab == "active";
    let paused = self.nav.tab == "paused";
    let mut page = column()
      .mx_auto()
      .flex_none()
      .w_full()
      .px(ui_size(24.))
      .pt(ui_size(20.))
      .pb(ui_size(24.))
      .gap(ui_size(12.))
      .child(div().text_size(ui_size(28.)).line_height(ui_size(42.)).child(self.t("Scheduled tasks")))
      .child(
        row()
          .gap(ui_size(16.))
          .flex_wrap()
          .child(div().flex_1().min_w(ui_size(185.)).child(self.nav_search(14.)))
          .child(self.nav_tabs(&[("all", "All"), ("active", "Active"), ("paused", "Paused")], cx)),
      );
    let mut rows = column().gap(ui_size(2.));
    let mut count = 0usize;
    for item in data["rows"].list() {
      if active && item["status"] != "ACTIVE"
        || paused && item["status"] != "PAUSED"
        || !item["name"].text().to_lowercase().contains(&query)
      {
        continue;
      }
      count += 1;
      let item_row = row()
        .id(("scheduled-item", count))
        .px(ui_size(10.))
        .py(ui_size(12.))
        .gap(ui_size(12.))
        .rounded(ui_size(12.))
        .hover(move |d| d.bg(c.hover))
        .child(
          row()
            .size(ui_size(30.))
            .rounded_full()
            .justify_center()
            .bg(c.under)
            .child(icon("Clock", 14.).text_color(c.sub)),
        )
        .child(
          column()
            .min_w_0()
            .flex_1()
            .text_size(ui_size(13.))
            .gap(ui_size(2.))
            .child(label(item["name"].text().to_owned()))
            .child(
              label(self.t(item["schedule"].as_str().unwrap_or("No schedule")))
                .text_size(ui_size(12.))
                .text_color(c.muted),
            ),
        )
        .when(paused, |d| {
          d.child(
            div()
              .rounded_full()
              .bg(c.under)
              .px(ui_size(8.))
              .text_size(ui_size(11.))
              .text_color(c.sub)
              .child(self.t("Paused")),
          )
        })
        .when_some(item["cwd"].as_str(), |d, path| {
          let hint = path.to_owned();
          d.tooltip(move |win, cx| gpui_component::tooltip::Tooltip::new(hint.clone()).build(win, cx))
        });
      rows = rows.child(item_row);
    }
    if count == 0 {
      let empty = if data["loading"].flag() {
        "Loading…"
      } else if data["error"].is_string() {
        data["error"].text()
      } else if data["rows"].list().is_empty() {
        "No scheduled tasks yet"
      } else {
        "No tasks match your filters"
      };
      rows = rows.child(
        div()
          .pt(ui_size(56.))
          .text_center()
          .text_size(ui_size(13.))
          .text_color(c.muted)
          .child(self.t(empty)),
      );
    }
    page = page.child(rows);
    column()
      .id("scheduled")
      .overflow_y_scroll()
      .flex_1()
      .min_h_0()
      .border_t_1()
      .border_color(c.light)
      .child(page)
  }

  fn pr_style(&self, pr: &Value) -> (&'static str, &'static str, Hsla) {
    let c = self.colors;
    if pr["isDraft"].flag() {
      return ("Draft", "GitPullRequestDraft", c.muted);
    }
    match pr["state"].text() {
      "CLOSED" => ("Closed", "GitPullRequestClosed", c.danger),
      "MERGED" => ("Merged", "GitMerge", rgb(if c.dark { 0xb997ff } else { 0x8957e5 }).into()),
      _ => ("Open", "GitPullRequest", c.success),
    }
  }

  fn pull_request(&self, pr: &Value, cx: &Cx) -> Div {
    let c = self.colors;
    let (status, glyph, tint) = self.pr_style(pr);
    let body = pr["body"].text().trim();
    let mut description = body.lines().take(8).collect::<Vec<_>>().join("\n");
    if body.lines().nth(8).is_some() {
      description.push_str("\n…");
    }
    let mut metadata = row()
      .gap(ui_size(10.))
      .flex_wrap()
      .text_size(ui_size(12.))
      .text_color(c.muted)
      .child(icon("GitBranch", 13.))
      .child(label(pr["headRefName"].text().to_string()).max_w(ui_size(172.)))
      .child(icon("ArrowRight", 12.))
      .child(label(pr["baseRefName"].as_str().unwrap_or("main").to_owned()))
      .child(icon("Folder", 13.))
      .child(label(pr["repo"].text().rsplit(['/', '\\']).next().unwrap_or_default().to_owned()));
    if let Some(name) = pr["author"]["login"].as_str() {
      metadata = metadata.child(icon("User", 13.)).child(name.to_owned());
    }
    column()
      .flex_none()
      .p(ui_size(24.))
      .gap(ui_size(18.))
      .child(
        div()
          .font_weight(FontWeight::MEDIUM)
          .text_size(ui_size(20.))
          .line_height(ui_size(28.))
          .child(pr["title"].text().to_owned()),
      )
      .child(
        row()
          .gap(ui_size(10.))
          .child(
            row()
              .px(ui_size(8.))
              .py(ui_size(2.))
              .gap(ui_size(6.))
              .rounded_full()
              .bg(tint.opacity(0.12))
              .text_size(ui_size(12.))
              .text_color(tint)
              .child(icon(glyph, 14.))
              .child(self.t(status)),
          )
          .child(div().text_color(c.muted).child(format!("#{}", pr["number"]))),
      )
      .child(metadata)
      .child(
        row()
          .flex_wrap()
          .gap(ui_size(8.))
          .text_size(ui_size(13.))
          .child(
            self
              .button("open-pr", run("api", json!(["openExternal", pr["url"]])), cx)
              .border_1()
              .border_color(c.border)
              .child(icon("ExternalLink", 13.))
              .child(self.t("Open in browser")),
          )
          .child(
            self
              .solid_button("review-pr", run("navReview", json!([pr["url"]])), cx)
              .text_color(c.surface)
              .bg(c.fg)
              .child(icon("Sparkles", 13.))
              .child(self.t("Review changes")),
          ),
      )
      .when(!description.is_empty(), |d| {
        d.child(
          column()
            .gap(ui_size(8.))
            .pt(ui_size(12.))
            .border_t_1()
            .border_color(c.light)
            .child(self.t("Description"))
            .child(div().text_size(ui_size(13.)).text_color(c.sub).child(description)),
        )
      })
  }

  pub(super) fn inbox_view(&self, cx: &Cx) -> Stateful<Div> {
    let c = self.colors;
    let data = &self.state["navigation"];
    let mut left = column()
      .flex_none()
      .w(ui_size(400.))
      .max_w(relative(0.52))
      .min_h_0()
      .border_r_1()
      .border_color(c.light)
      .child(
        column()
          .flex_none()
          .gap(ui_size(10.))
          .px(ui_size(12.))
          .pt(ui_size(12.))
          .pb(ui_size(8.))
          .child(
            self
              .nav_tabs(&[("all", "All"), ("reviewing", "Reviewing"), ("authored", "Authored")], cx)
              .pl(ui_size(4.)),
          )
          .child(
            row().gap(ui_size(8.)).child(div().flex_1().min_w_0().child(self.nav_search(12.))).child(
              self
                .tool("filter-status", "ListFilter", menu("pr-status"), cx)
                .when(self.nav.status != "all", |d| d.bg(c.accent_soft).text_color(c.accent)),
            ),
          ),
      );
    let rows = data["rows"].list();
    let query = self.nav.search.read(cx).value().trim().to_lowercase();
    let me = data["me"].text();
    let flat = me.is_empty() && rows.iter().any(|r| r["_bucket"].is_null());
    let mut list =
      column().id("pr-rows").flex_1().min_h_0().overflow_y_scroll().px(ui_size(8.)).pb(ui_size(12.));
    let mut count = 0;
    for (id, title) in [
      ("flat", ""),
      ("reviewing", "Review requested"),
      ("reviewed", "Previously reviewed"),
      ("authored", "Authored"),
    ] {
      if flat != (id == "flat") || (!flat && self.nav.tab != "all" && self.nav.tab != id) {
        continue;
      }
      let mut first = true;
      for pr in rows {
        let belongs = match id {
          "reviewing" => {
            pr["_bucket"] == "review-requested:@me"
              || (!me.is_empty() && pr["reviewRequests"].list().iter().any(|r| r["login"] == me))
          }
          "authored" => pr["_bucket"] == "author:@me" || (!me.is_empty() && pr["author"]["login"] == me),
          "reviewed" => pr["_bucket"] == "reviewed-by:@me",
          _ => true,
        };
        if !belongs || self.nav.status != "all" && pr["state"] != self.nav.status {
          continue;
        }
        if !query.is_empty()
          && !(pr["number"].to_string().contains(&query)
            || ["title", "headRefName", "repo"]
              .iter()
              .any(|k| pr[*k].text().to_lowercase().contains(&query)))
        {
          continue;
        }
        if first && self.nav.tab == "all" && !flat {
          list = list.child(
            div()
              .text_size(ui_size(11.))
              .px(ui_size(8.))
              .pt(ui_size(12.))
              .pb(ui_size(4.))
              .text_color(c.muted)
              .child(self.t(title)),
          );
        }
        first = false;
        count += 1;
        let (_, glyph, tint) = self.pr_style(pr);
        let mut metadata = row()
          .text_size(ui_size(12.))
          .text_color(c.muted)
          .gap(ui_size(8.))
          .child(label(pr["repo"].text().to_owned()).max_w(relative(0.35)))
          .child(label(pr["headRefName"].text().to_owned()).flex_1().font_family(self.mono_font()));
        if pr["additions"].is_number() || pr["deletions"].is_number() {
          metadata = metadata
            .child(
              div()
                .text_color(c.success)
                .child(format!("+{}", pr["additions"].as_u64().unwrap_or_default())),
            )
            .child(
              div()
                .text_color(c.danger)
                .child(format!("-{}", pr["deletions"].as_u64().unwrap_or_default())),
            );
        }
        let selected = pr["url"] == self.nav.selected;
        list = list.child(
          self
            .button(format!("pr-{count}"), command("pr", pr["url"].clone()), cx)
            .when(selected, |b| b.bg(c.active))
            .h(ui_size(62.))
            .px(ui_size(9.))
            .gap(ui_size(10.))
            .child(icon(glyph, 16.).text_color(tint))
            .child(
              column()
                .flex_1()
                .min_w_0()
                .gap(ui_size(3.))
                .child(
                  row().gap(ui_size(8.)).child(label(pr["title"].text().to_owned()).flex_1()).child(
                    div().text_size(ui_size(12.)).text_color(c.muted).child(age(&pr["updatedAt"])),
                  ),
                )
                .child(metadata),
            ),
        );
      }
    }
    if count == 0 {
      let loading = data["loading"].flag() || data.is_null();
      let msg = if loading {
        "Loading…"
      } else if rows.is_empty() {
        "No pull requests found"
      } else {
        "No pull requests match your filters"
      };
      let detail = if data["errors"].as_u64().unwrap_or_default() > 0 {
        self.tr(
          &format!("Could not read {} of {} folders", data["errors"], data["count"]),
          &format!("{} 个文件夹中有 {} 个无法读取", data["count"], data["errors"]),
        )
      } else {
        self.t("PRs in your project repos will appear here")
      };
      list = list.child(
        column()
          .items_center()
          .gap(ui_size(5.))
          .pt(ui_size(34.))
          .text_color(c.muted)
          .child(self.t(msg))
          .when(!loading, |d| d.child(div().text_size(ui_size(12.)).child(detail))),
      );
    }
    left = left.child(list);
    let mut right = column().id("pr-details").flex_1().min_w_0().overflow_y_scroll();
    if let Some(pr) = rows.iter().find(|r| r["url"] == self.nav.selected) {
      right = right.child(self.pull_request(pr, cx));
    } else {
      right = right
        .items_center()
        .justify_center()
        .text_color(c.muted)
        .child(self.t("Select pull request to view"));
    }
    row()
      .id("pr-view")
      .items_stretch()
      .flex_1()
      .min_h_0()
      .border_t_1()
      .border_color(c.light)
      .text_size(ui_size(13.))
      .child(left)
      .child(right)
  }
}
