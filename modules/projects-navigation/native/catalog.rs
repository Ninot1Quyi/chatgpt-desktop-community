use super::*;

impl Desktop {
  pub fn catalog_art(&self, item: &Value, size: f32) -> Div {
    let c = self.colors;
    let color = item["color"]
      .text()
      .strip_prefix('#')
      .filter(|s| s.len() == 6)
      .and_then(|v| u32::from_str_radix(v, 16).ok())
      .map(|v| Hsla::from(rgb(v)));
    let tile = row()
      .size(ui_size(size))
      .justify_center()
      .flex_none()
      .rounded(ui_size(size * 0.23))
      .overflow_hidden();
    let initial = item["name"].text().chars().next().unwrap_or(' ').to_uppercase().to_string();
    let icon_name = if item["slug"].is_string() { "IconSkillCube" } else { "IconPluginFallback" };
    let fallback = move || {
      let icon_box = row().size(ui_size(size)).justify_center().rounded(ui_size(size * 0.23));
      if let Some(color) = color {
        icon_box
          .bg(color)
          .text_color(white())
          .text_size(ui_size(size / 2.))
          .font_weight(FontWeight::SEMIBOLD)
          .child(initial.clone())
          .into_any_element()
      } else {
        icon_box.bg(c.surface).child(icon(icon_name, size * 0.8).text_color(c.sub)).into_any_element()
      }
    };
    let remote = logos::remote(item["logoUrl"].text());
    let remote_or_fallback = move || match &remote {
      Some(source) => img(source.clone())
        .size(ui_size(size))
        .object_fit(ObjectFit::Contain)
        .with_fallback(fallback.clone())
        .into_any_element(),
      None => fallback(),
    };
    if let Some(source) = crate::conversations::image_source(item["image"].text()) {
      return tile
        .child(img(source).size_full().object_fit(ObjectFit::Contain).with_fallback(remote_or_fallback));
    }
    tile.child(remote_or_fallback())
  }

  fn catalog_heading(&self, title: &str) -> Div {
    row()
      .flex_none()
      .pl(ui_size(8.))
      .h(ui_size(42.))
      .text_size(ui_size(16.))
      .font_weight(FontWeight::MEDIUM)
      .border_b_1()
      .border_color(self.colors.light)
      .child(self.t(title))
  }

  fn catalog_match(&self, item: &Value, query: &str) -> bool {
    query.is_empty()
      || ["name", "desc", "slug"].into_iter().any(|key| {
        let text = item[key].text();
        text.to_lowercase().contains(query) || self.t(text).to_lowercase().contains(query)
      })
  }

  fn catalog_card(&self, key: String, item: &Value, full: bool, cx: &Cx) -> Button {
    let c = self.colors;
    let skill = item["slug"].is_string();
    let mut card = self
      .button(key.clone(), run("catalog", json!(["detail", item["id"]])), cx)
      .h(ui_size(67.))
      .p(ui_size(12.))
      .gap(ui_size(10.))
      .min_w_0()
      .justify_start()
      .rounded(ui_size(16.))
      .when(!full, |d| d.border_1().border_color(c.light).bg(c.under))
      .child(self.catalog_art(item, 32.))
      .child(
        column()
          .flex_1()
          .min_w_0()
          .child(
            label(self.t(item["name"].text())).font_weight(FontWeight::MEDIUM).text_size(ui_size(13.)),
          )
          .child(label(self.t(item["desc"].text())).text_size(ui_size(12.)).text_color(c.muted)),
      );
    if skill && item["enabled"].flag() {
      card = card.child(icon("Check", 14.).text_color(c.success));
    }
    if !skill && item["installed"].flag() {
      card = card.child(
        self
          .button(format!("options-{key}"), Intent::Menu("plugin-options", item.clone()), cx)
          .size(ui_size(24.))
          .px_0()
          .rounded_full()
          .child(icon("Ellipsis", 14.).text_color(c.muted)),
      );
    }
    card
  }

  fn catalog_group(&self, group: &Value, query: &str, whole: bool, key: &str, cx: &Cx) -> Div {
    let c = self.colors;
    let title = group["title"].text();
    let rows = self.state["catalog"]["rows"].list();
    let list = group["ids"]
      .list()
      .iter()
      .filter_map(|i| rows.get(i.as_u64()? as usize))
      .filter(|item| self.catalog_match(item, query))
      .collect::<Vec<_>>();
    if list.is_empty() && title != "Installed" {
      return div();
    }
    let mut content =
      column().flex_none().gap(ui_size(8.)).pt(ui_size(12.)).child(self.catalog_heading(title));
    if list.is_empty() {
      return content.child(div().text_size(ui_size(12.)).text_color(c.muted).child(
        self.t(if query.is_empty() { "No skills installed yet" } else { "No skills match your search" }),
      ));
    }
    let toggle = format!("catalog-{key}-{title}");
    let expanded = self.expanded.contains(&toggle);
    let limit = if whole || expanded || !query.is_empty() { list.len() } else { list.len().min(6) };
    for (r, group) in list[..limit].chunks(if whole { 1 } else { 2 }).enumerate() {
      let mut items = row().gap(ui_size(8.));
      for (index, item) in group.iter().enumerate() {
        items = items.child(self.catalog_card(format!("{toggle}-{r}-{index}"), item, whole, cx).flex_1());
      }
      content = content.child(items.when(!whole && group.len() == 1, |d| d.child(space())));
    }
    if list.len() > 6 && !whole && query.is_empty() {
      let remaining = list.len() - 6;
      let names = list
        .iter()
        .skip(6)
        .take(2)
        .map(|item| self.t(item["name"].text()))
        .collect::<Vec<_>>()
        .join(", ");
      let more = if expanded {
        self.t("Show less")
      } else if remaining <= 2 {
        self.tr(&format!("See {names}"), &format!("查看 {names}"))
      } else {
        self.tr(
          &format!("See {names}, and {} more", remaining - 2),
          &format!("查看 {names} 等 {remaining} 项"),
        )
      };
      content = content.child(
        self
          .button(format!("more-{toggle}"), command("expand", json!(toggle)), cx)
          .justify_start()
          .text_size(ui_size(13.))
          .text_color(c.sub)
          .child(icon(if expanded { "ChevronUp" } else { "ChevronDown" }, 13.))
          .child(label(more)),
      );
    }
    content
  }

  fn scope_chip(&self, id: usize, name: &str, active: bool, cx: &Cx) -> Button {
    self
      .button(format!("scope-{id}"), command("plugin-scope", json!(id)), cx)
      .h(ui_size(24.))
      .px(ui_size(12.))
      .text_size(ui_size(12.))
      .rounded_full()
      .text_color(if active { self.colors.fg } else { self.colors.muted })
      .when(active, |d| d.bg(self.colors.active))
      .child(self.t(name))
  }

  pub(super) fn catalog_view(&self, cx: &Cx) -> Stateful<Div> {
    let c = self.colors;
    let data = &self.state["catalog"];
    let skill = self.ui()["pluginsTab"] == "skills";
    let detail = &self.state["catalogDetail"];
    if detail.is_object() && !detail["skill"].flag() {
      return column()
        .id("catalog-detail")
        .flex_1()
        .min_h_0()
        .overflow_y_scroll()
        .border_t_1()
        .border_color(c.light)
        .child(
          self.plugin_page(cx).max_w(ui_size(768.)).w_full().mx_auto().p(ui_size(20.)).pb(ui_size(60.)),
        );
    }
    let query = self.nav.search.read(cx).value().trim().to_lowercase();
    let mut page = column()
      .flex_none()
      .w_full()
      .max_w(ui_size(768.))
      .mx_auto()
      .py(ui_size(24.))
      .px(ui_size(20.))
      .gap(ui_size(10.))
      .child(div().text_size(ui_size(28.)).line_height(ui_size(34.)).child(self.t(if skill {
        "Skills"
      } else {
        "Plugins"
      })))
      .child(div().text_color(c.sub).text_size(ui_size(16.)).child(self.t(if skill {
        "Extend ChatGPT with task-specific skills"
      } else {
        "Work with ChatGPT across your favorite tools"
      })))
      .child(self.nav_search(14.));
    if data.is_null() || data["loading"].flag() {
      page =
        page.child(div().mt(ui_size(48.)).text_center().text_color(c.muted).child(self.t("Loading…")));
    } else if let Some(error) = data["error"].as_str() {
      page = page.child(
        row()
          .text_color(c.muted)
          .gap(ui_size(12.))
          .child(label(self.t(error)))
          .child(self.button("retry", cmd("reload"), cx).text_color(c.accent).child(self.t("Retry"))),
      );
    } else if skill {
      page = page.child(self.catalog_group(&data["installed"], &query, false, "installed", cx));
      let scopes = data["scopes"].list();
      let selected = self.nav.scope.min(scopes.len().saturating_sub(1));
      if let Some(group) = scopes.get(selected) {
        let mut chips = row().id("scopes").gap(ui_size(4.)).mt(ui_size(16.)).overflow_x_scroll();
        for (i, scope) in scopes.iter().enumerate() {
          chips = chips.child(self.scope_chip(i, scope["title"].text(), selected == i, cx));
        }
        page = page.child(chips).child(self.catalog_group(group, &query, false, "skills", cx));
      }
    } else {
      let installed = data["rows"]
        .list()
        .iter()
        .filter(|r| r["installed"].flag() && self.catalog_match(r, &query))
        .collect::<Vec<_>>();
      page = page.child(
        row()
          .mt(ui_size(8.))
          .text_size(ui_size(11.))
          .text_color(c.muted)
          .child(self.t("Installed"))
          .child(space())
          .child(
            self.tool("manage", "Settings", command("settings", json!("plugins")), cx).size(ui_size(20.)),
          ),
      );
      if installed.is_empty() {
        page = page.child(div().text_size(ui_size(12.)).text_color(c.muted).child(self.t(
          if query.is_empty() {
            "No plugins installed yet"
          } else {
            "No installed plugins match your search"
          },
        )));
      } else {
        let mut icons = row().id("installed").overflow_x_scroll().gap(ui_size(8.)).h(ui_size(38.));
        for (i, item) in installed.iter().enumerate() {
          let title = self.t(item["name"].text());
          icons = icons.child(
            self
              .button(format!("p-{i}"), run("catalog", json!(["detail", item["id"]])), cx)
              .size(ui_size(32.))
              .px_0()
              .child(self.catalog_art(item, 32.))
              .tooltip(move |win, cx| {
                gpui_component::tooltip::Tooltip::new(title.clone()).build(win, cx)
              }),
          );
        }
        page = page.child(icons);
      }
      let personal = self.nav.scope == 1;
      page = page.child(
        row().mt(ui_size(6.)).child(
          row()
            .rounded_full()
            .p(ui_size(2.))
            .bg(c.under)
            .border_1()
            .border_color(c.light)
            .child(self.scope_chip(0, "Public", !personal, cx))
            .child(self.scope_chip(1, "Personal", personal, cx)),
        ),
      );
      let mut any = false;
      for (i, group) in data[if personal { "personal" } else { "sections" }].list().iter().enumerate() {
        if !group["ids"]
          .list()
          .iter()
          .filter_map(|i| data["rows"].list().get(i.as_u64()? as usize))
          .any(|item| self.catalog_match(item, &query))
        {
          continue;
        }
        any = true;
        page = page.child(self.catalog_group(group, &query, personal, &format!("section-{i}"), cx));
      }
      if !any {
        page = page.child(div().text_color(c.muted).text_size(ui_size(12.)).child(self.t(
          if query.is_empty() { "Nothing to show here yet" } else { "No plugins match your search" },
        )));
      }
    }
    column()
      .id(if skill { "skills" } else { "plugins" })
      .overflow_y_scroll()
      .flex_1()
      .min_h_0()
      .border_t_1()
      .border_color(c.light)
      .child(page)
  }

  pub fn plugin_page(&self, cx: &Cx) -> Div {
    let c = self.colors;
    let detail = &self.state["catalogDetail"];
    let name = self.t(detail["name"].text());
    let busy = self.state["catalogBusy"].list();
    let mut actions = row().gap(ui_size(6.)).flex_wrap();
    if detail["installed"].flag() {
      actions = actions
        .child(
          self
            .solid_button("try-plugin", run("catalog", json!(["prompt", 0, name])), cx)
            .bg(c.fg)
            .text_color(c.surface)
            .rounded_full()
            .px(ui_size(14.))
            .child(self.t("Try now")),
        )
        .child(
          self
            .button("uninstall-plugin", command("uninstall", detail.clone()), cx)
            .border_1()
            .border_color(c.border)
            .rounded_full()
            .px(ui_size(12.))
            .child(self.t("Uninstall from Codex")),
        );
    }
    if detail["installed"].flag() {
      actions = actions.child(self.tool(
        "plugin-options",
        "Ellipsis",
        Intent::Menu("plugin-options", detail.clone()),
        cx,
      ));
    }
    let mut page = column()
      .flex_none()
      .gap(ui_size(14.))
      .text_size(ui_size(13.))
      .child(
        row().child(
          self
            .button("back-plugins", run("catalog", json!(["close"])), cx)
            .child(icon("ChevronLeft", 14.))
            .child(self.t("Back")),
        ),
      )
      .child(
        row().gap(ui_size(14.)).child(self.catalog_art(detail, 56.)).child(
          column()
            .min_w_0()
            .flex_1()
            .gap(ui_size(4.))
            .child(
              label(name.clone())
                .text_size(ui_size(22.))
                .line_height(ui_size(28.))
                .font_weight(FontWeight::MEDIUM),
            )
            .child(div().text_size(ui_size(14.)).text_color(c.sub).child(self.t(detail["desc"].text()))),
        ),
      )
      .when(detail["installed"].flag(), |d| d.child(actions));
    if detail["loading"].flag() {
      return page
        .child(div().text_center().text_color(c.muted).child(self.t("Checking compatibility…")));
    }
    page = page.child(self.catalog_heading("Install for"));
    let mut targets = column().rounded(ui_size(14.)).border_1().border_color(c.light);
    let mut available = 0;
    for target in detail["targets"].list() {
      let id = target["id"].text();
      if self.state["providers"][id] != "enabled" {
        continue;
      }
      let installed = target["installed"].flag();
      let ready = target["available"].flag();
      let pending = busy.contains(&json!("all")) || busy.contains(&target["id"]);
      let desc = target["reason"].as_str().unwrap_or(target["description"].text());
      let mut line = row()
        .p(ui_size(12.))
        .gap(ui_size(12.))
        .border_b_1()
        .border_color(c.light)
        .child(agent_icon(id, 24., c.fg))
        .child(
          column()
            .flex_1()
            .min_w_0()
            .gap(ui_size(2.))
            .child(label(agent_name(id)).font_weight(FontWeight::MEDIUM))
            .when(!desc.is_empty(), |d| {
              d.child(
                div()
                  .text_size(ui_size(12.))
                  .line_height(ui_size(16.))
                  .text_color(c.muted)
                  .child(self.t(desc)),
              )
            }),
        );
      if !installed && ready {
        available += 1;
      }
      if installed {
        line = line.child(
          row()
            .gap(ui_size(5.))
            .text_color(c.success)
            .child(icon("Check", 14.))
            .child(self.t("Installed")),
        );
      } else if ready && busy.is_empty() {
        line = line.child(
          self
            .solid_button(format!("install-{id}"), run("catalog", json!(["install", id])), cx)
            .bg(c.fg)
            .text_color(c.surface)
            .rounded_full()
            .px(ui_size(14.))
            .child(self.t("Install")),
        );
      } else {
        line = line.child(div().text_color(c.muted).child(self.t(if pending && ready {
          "Installing…"
        } else if ready {
          "Install"
        } else {
          "Unavailable"
        })));
      }
      targets = targets.child(line);
    }
    if available > 0 {
      targets = targets.child(
        row()
          .p(ui_size(12.))
          .gap(ui_size(12.))
          .child(icon("Layers", 22.))
          .child(
            column().flex_1().min_w_0().child(self.t("All compatible providers")).child(
              div()
                .text_color(c.muted)
                .text_size(ui_size(12.))
                .child(self.t("Install this plugin everywhere a compatible package is available.")),
            ),
          )
          .when(busy.is_empty(), |d| {
            d.child(
              self
                .button("install-all", run("catalog", json!(["install", "all"])), cx)
                .rounded_full()
                .border_1()
                .border_color(c.border)
                .child(self.t("Install all")),
            )
          }),
      );
    }
    page = page.child(targets);
    for (i, prompt) in detail["prompts"].list().iter().enumerate() {
      page = page.child(
        self
          .button(format!("prompt-{i}"), run("catalog", json!(["prompt", i, name])), cx)
          .h(ui_size(46.))
          .px(ui_size(12.))
          .gap(ui_size(10.))
          .rounded(ui_size(12.))
          .bg(c.under)
          .border_1()
          .border_color(c.light)
          .justify_start()
          .child(self.catalog_art(detail, 18.))
          .child(name.clone())
          .child(label(self.t(prompt.text())).text_color(c.sub)),
      );
    }
    if let Some(description) = detail["long"].as_str() {
      page = page.child(
        div()
          .text_color(c.sub)
          .text_size(ui_size(14.))
          .line_height(ui_size(22.))
          .child(self.t(description)),
      );
    }
    for (key, title) in [("apps", "Apps"), ("skills", "Skills")] {
      let entries = detail[key].list();
      if entries.is_empty() {
        continue;
      }
      page = page.child(self.catalog_heading(&format!("{} · {}", self.t(title), entries.len())));
      for item in entries {
        page = page.child(
          row()
            .gap(ui_size(12.))
            .px(ui_size(10.))
            .child(self.catalog_art(item, 24.))
            .child(column().min_w_0().flex_1().child(label(self.t(item["name"].text()))).child(
              div().text_size(ui_size(12.)).text_color(c.muted).child(self.t(item["desc"].text())),
            ))
            .when(key == "apps", |d| d.child(div().text_color(c.success).child(self.t("Connected")))),
        );
      }
    }
    page = page.child(self.catalog_heading("Information"));
    for (key, title) in [
      ("developer", "Developer"),
      ("version", "Version"),
      ("market", "Marketplace"),
      ("website", "Website"),
      ("privacy", "Privacy policy"),
      ("terms", "Terms of service"),
    ] {
      let Some(value) = detail[key].as_str().filter(|s| !s.is_empty()) else {
        continue;
      };
      let mut line = row().px(ui_size(8.)).child(self.t(title)).child(space());
      if matches!(key, "website" | "privacy" | "terms") {
        let text = if key == "website" {
          value.trim_start_matches("https://").trim_end_matches('/')
        } else {
          title
        };
        line = line.child(
          self
            .button(key, run("api", json!(["openExternal", value])), cx)
            .text_color(c.accent)
            .max_w(relative(0.7))
            .child(label(self.t(text)))
            .child(icon("ArrowUpRight", 13.)),
        );
      } else {
        line = line.child(label(value.to_owned()).text_color(c.sub));
      }
      page = page.child(line);
    }
    page
  }

  pub fn skill_dialog(&self, win: &Window, cx: &Cx) -> Stateful<Div> {
    let c = self.colors;
    let detail = &self.state["catalogDetail"];
    let name = self.t(detail["name"].text());
    let close = run("catalog", json!(["close"]));
    let mut card = column()
      .id("skill-detail")
      .bg(c.raised)
      .rounded(ui_size(20.))
      .shadow(shadow(c.dark))
      .w(ui_size(620.))
      .max_w(relative(0.94))
      .max_h(relative(0.85))
      .gap(ui_size(18.))
      .py(ui_size(20.))
      .occlude()
      .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
      .child(
        row()
          .flex_none()
          .px(ui_size(22.))
          .gap(ui_size(12.))
          .child(self.catalog_art(detail, 36.))
          .child(label(name.clone()).flex_1().text_size(ui_size(18.)).font_weight(FontWeight::SEMIBOLD))
          .child(self.toggle(
            "skill-enabled",
            detail["enabled"].flag(),
            run("catalog", json!(["toggle", detail["id"]])),
            cx,
          ))
          .child(self.tool("open-skill", "FileText", command("read-skill", detail["path"].clone()), cx))
          .child(self.tool("close-skill", "X", close, cx)),
      );
    let mut article = column()
      .id("skill-document")
      .min_h_0()
      .overflow_y_scroll()
      .px(ui_size(22.))
      .text_size(ui_size(14.))
      .line_height(ui_size(22.));
    if detail["loading"].flag() {
      article = article.child(self.t("Loading…"));
    } else {
      article = article.child(self.markdown(
        format!("skill-{}", detail["id"]).into(),
        detail["body"].text(),
        win,
      ));
    }
    card = card.child(article).child(
      row()
        .flex_none()
        .px(ui_size(22.))
        .gap(ui_size(8.))
        .when(detail["folder"].is_string(), |d| {
          d.child(
            self
              .button("remove-skill", command("uninstall", detail.clone()), cx)
              .text_color(c.danger)
              .child(self.t("Uninstall")),
          )
        })
        .child(space())
        .child(
          self
            .solid_button("try-skill", run("catalog", json!(["prompt", 0, name])), cx)
            .rounded_full()
            .bg(c.fg)
            .text_color(c.surface)
            .px(ui_size(16.))
            .child(self.t("Try now")),
        ),
    );
    div()
      .id("skill-mask")
      .absolute()
      .inset_0()
      .bg(rgba(0x00000035))
      .flex()
      .items_center()
      .justify_center()
      .occlude()
      .on_mouse_down(
        MouseButton::Left,
        cx.listener(|app, _, _, cx| {
          app.act("catalog", json!(["close"]));
          cx.notify();
        }),
      )
      .child(card)
  }
}
