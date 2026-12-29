use super::*;

impl Desktop {
  pub(super) fn plugins_section(&self, cx: &Cx) -> Div {
    let c = self.colors;
    let data = &self.state["catalog"];
    if self.state["catalogDetail"].is_object() && !self.state["catalogDetail"]["skill"].flag() {
      return self.plugin_page(cx);
    }
    let tab = data["tab"].as_str().unwrap_or("plugins");
    let mut tabs = row()
      .flex_wrap()
      .flex_none()
      .max_w_full()
      .rounded(ui_size(16.))
      .border_1()
      .border_color(c.light)
      .bg(c.under)
      .p(ui_size(2.))
      .text_size(ui_size(12.));
    for (id, title) in [
      ("plugins", "Plugins"),
      ("apps", "Apps"),
      ("mcps", "MCPs"),
      ("skills", "Skills"),
      ("marketplace", "Marketplace"),
    ] {
      if id == "marketplace" && data["marketplaceCount"] == 0 && tab != id {
        continue;
      }
      let count = if id == "marketplace" { &data["marketplaceCount"] } else { &data["counts"][id] };
      let mut caption = self.t(title);
      if let Some(n) = count.as_u64() {
        caption.push_str(&format!(" {n}"));
      }
      tabs = tabs.child(
        self
          .control(format!("manager-{id}"), run("catalog", json!(["tab", id])), cx)
          .rounded_full()
          .px(ui_size(12.))
          .h(ui_size(24.))
          .text_color(c.muted)
          .hover(move |r| r.text_color(c.fg))
          .when(tab == id, |b| b.bg(c.active).text_color(c.fg))
          .child(caption),
      );
    }
    let mut page = column()
      .mt(ui_size(-12.))
      .gap(ui_size(16.))
      .text_size(ui_size(13.))
      .child(
        label(self.t("Manage plugins, skills, and MCPs")).text_color(c.muted).line_height(ui_size(19.5)),
      )
      .child(
        row().flex_wrap().items_center().justify_between().gap(ui_size(12.)).child(tabs).child(
          row()
            .flex_1()
            .min_w(ui_size(128.))
            .max_w(ui_size(220.))
            .h(ui_size(28.))
            .rounded_full()
            .border_1()
            .border_color(c.light)
            .px(ui_size(10.))
            .gap(ui_size(6.))
            .text_size(ui_size(12.))
            .child(icon("IconSearch", 12.).text_color(c.faint))
            .child(
              div()
                .flex_1()
                .min_w_0()
                .child(Input::new(&self.nav.management).appearance(false).cleanable(true)),
            ),
        ),
      );
    if data["loading"].flag() || data.is_null() {
      return page.child(div().text_center().text_color(c.muted).child(self.t("Loading…")));
    }
    if let Some(msg) = data["error"].as_str() {
      return page.child(
        row()
          .justify_center()
          .gap(ui_size(12.))
          .py(ui_size(24.))
          .text_size(ui_size(12.))
          .child(label(self.t(msg)).text_color(c.muted))
          .child(
            self
              .button("retry-plugins", run("catalog", json!(["reload"])), cx)
              .underline()
              .child(self.t("Retry")),
          ),
      );
    }
    let query = self.nav.management.read(cx).value().trim().to_lowercase();
    let mut content = self.card("");
    let rows = data[if tab == "marketplace" { "marketplaces" } else { "rows" }].list();
    let plugins = tab == "plugins";
    let skills = tab == "skills";
    let mut count = 0;
    for (i, item) in rows.iter().enumerate() {
      let name = self.t(item["name"].text());
      let mut desc = self.t(item["desc"].text());
      if !query.is_empty()
        && !name.to_lowercase().contains(&query)
        && !desc.to_lowercase().contains(&query)
      {
        continue;
      }
      count += 1;
      if let Some(n) = item["tools"].as_u64() {
        let tools = self.tr(&format!("{n} tools"), &format!("{n} 个工具"));
        desc = if desc.is_empty() { tools } else { format!("{desc} · {tools}") };
      }
      let mut heading = row().gap(ui_size(6.)).child(label(name).font_weight(FontWeight::MEDIUM));
      if plugins && matches!(item["market"].text(), "personal" | "ponytail") {
        heading = heading.child(label(item["market"].text().to_owned()).text_color(c.muted));
      }
      let title = column()
        .flex_1()
        .min_w_0()
        .child(heading)
        .child(label(desc).text_size(ui_size(12.)).line_height(ui_size(18.)).text_color(c.muted));
      let mut line = row().flex_none().px(ui_size(16.)).py(ui_size(12.)).gap(ui_size(12.));
      if plugins || skills {
        line = line.child(
          self
            .button(format!("open-managed-{i}"), run("catalog", json!(["detail", item["id"]])), cx)
            .h(ui_size(37.5))
            .px_0()
            .gap(ui_size(12.))
            .min_w_0()
            .flex_1()
            .justify_start()
            .child(self.catalog_art(item, if plugins { 34. } else { 32. }))
            .child(title),
        );
        if plugins {
          line = line.child(
            self
              .button(format!("manage-{i}"), Intent::Menu("plugin-options", item.clone()), cx)
              .size(ui_size(24.))
              .px_0()
              .child(icon("Ellipsis", 14.)),
          );
        }
        line = line.child(self.toggle(
          format!("switch-{i}"),
          item["enabled"].flag(),
          run("catalog", json!(["toggle", item["id"]])),
          cx,
        ));
      } else {
        let art = if item["logoUrl"].is_string() {
          self.catalog_art(item, 32.)
        } else {
          row()
            .size(ui_size(32.))
            .rounded(ui_size(8.))
            .justify_center()
            .flex_none()
            .bg(c.active)
            .text_size(ui_size(12.))
            .font_weight(FontWeight::MEDIUM)
            .child(item["name"].text().chars().next().unwrap_or(' ').to_uppercase().to_string())
        };
        line = line.child(art).child(title);
      }
      content = content.child(line);
    }
    if count == 0 {
      let text = match tab {
        "apps" => "No installed apps",
        "mcps" => "No MCP servers configured",
        "skills" => "No skills installed",
        "marketplace" => "No marketplaces",
        _ => "No installed plugins",
      };
      content = content.child(
        div()
          .p(ui_size(24.))
          .text_size(ui_size(12.))
          .text_center()
          .text_color(c.faint)
          .child(self.t(if query.is_empty() { text } else { "No matches" })),
      );
    }
    page = page.child(content);
    page
  }
}
