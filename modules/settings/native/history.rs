use super::*;
use gpui_component::Sizable;

pub struct History {
  search: Entity<InputState>,
  tabs: FocusHandle,
}

impl History {
  pub fn new(window: &mut Window, cx: &mut Cx) -> Self {
    let search = cx.new(|cx| InputState::new(window, cx));
    cx.subscribe(&search, |app, input, event: &InputEvent, cx| {
      if matches!(event, InputEvent::Change)
        && app.ui()["settingsOpen"].flag()
        && matches!(app.section.as_str(), "archived" | "removed-projects")
      {
        app.settings_scroll.set_offset(Point::default());
        app.act("history", json!(["search", input.read(cx).value().as_str()]));
        cx.notify();
      }
    })
    .detach();
    Self { search, tabs: cx.focus_handle() }
  }
}

fn project_title(project: &Value) -> &str {
  project["label"].as_str().unwrap_or(project["name"].text())
}

fn history_date(row: &Value, zh: bool) -> String {
  row["updatedAt"]
    .as_i64()
    .filter(|s| *s != 0)
    .and_then(|s| chrono::DateTime::from_timestamp(s, 0))
    .map(|v| {
      v.with_timezone(&chrono::Local)
        .format(if zh { "%Y年%-m月%-d日 %H:%M" } else { "%b %-d, %Y, %-I:%M %p" })
        .to_string()
    })
    .unwrap_or_default()
}

impl Desktop {
  pub fn history_placeholder(&self, win: &mut Window, cx: &mut Cx) {
    let label = self.t(if self.section == "removed-projects" {
      "Search projects"
    } else {
      "Search archived chats"
    });
    self.history.search.update(cx, |edit, cx| edit.set_placeholder(label, win, cx));
  }

  pub(super) fn reset_history(&self, win: &mut Window, cx: &mut Cx) {
    self.settings_scroll.set_offset(Point::default());
    self.history.search.update(cx, |edit, cx| edit.set_value("", win, cx));
    self.history_placeholder(win, cx);
  }

  pub(super) fn archive_tab(&self, id: &str, win: &mut Window, cx: &mut Cx) {
    self.history.tabs.focus(win, cx);
    self.settings_scroll.set_offset(Point::default());
    if self.state["history"]["runtime"] != id {
      self.act("history", json!(["tab", id]));
      self.reset_history(win, cx);
    }
  }

  pub fn history_key(&self, key: &str, win: &mut Window, cx: &mut Cx) -> bool {
    if self.section != "archived"
      || !self.ui()["settingsOpen"].flag()
      || self.popup.is_some()
      || self.modal.is_some()
      || !self.history.tabs.is_focused(win)
      || self.state["pendingChatRemoval"].is_object()
    {
      return false;
    }
    let h = &self.state["history"];
    let order = h["order"].list();
    let Some(i) = order.iter().position(|id| id == &h["runtime"]) else {
      return false;
    };
    let next = match key {
      "left" => (i + order.len() - 1) % order.len(),
      "right" => (i + 1) % order.len(),
      _ => return false,
    };
    self.archive_tab(order[next].text(), win, cx);
    true
  }

  pub(super) fn history_menu(&self, name: &str) -> Vec<Entry> {
    let h = &self.state["history"];
    if name == "archive-page" {
      return (0..h["pages"].as_u64().unwrap_or(0))
        .map(|page| {
          (String::new(), (page + 1).to_string(), command("archive-page", json!(page)), h["page"] == page)
        })
        .collect();
    }
    let selected = &h["selected"];
    let mut entries = vec![(
      String::new(),
      self.t("All projects"),
      command("archive-project", json!("")),
      !selected.is_object(),
    )];
    let projects = h["projects"].list();
    let missing = selected.is_object() && !projects.iter().any(|p| p["id"] == selected["id"]);
    for project in missing.then_some(selected).into_iter().chain(projects) {
      entries.push((
        String::new(),
        project_title(project).to_owned(),
        command("archive-project", project["id"].clone()),
        project["id"] == selected["id"],
      ));
    }
    entries
  }

  fn history_controls(&self, h: &Value, narrow: bool, cx: &Cx) -> (Div, f32) {
    let c = self.colors;
    let removed = h["removed"].flag();
    let mut height = 48.;
    let mut header = column().bg(c.surface).pb(ui_size(12.)).text_size(ui_size(13.)).occlude();
    if !removed {
      let mut tabs = row()
        .id("archive-tabs")
        .track_focus(&self.history.tabs)
        .overflow_x_scroll()
        .gap(ui_size(16.))
        .h(ui_size(44.))
        .mb(ui_size(16.))
        .border_b_1()
        .border_color(c.light);
      for id in h["order"].list().iter().map(Data::text) {
        let selected = h["runtime"] == id;
        tabs = tabs.child(
          self
            .button(format!("archived-{id}"), command("archive-tab", json!(id)), cx)
            .h_full()
            .px(ui_size(4.))
            .pt(ui_size(4.))
            .pb(ui_size(10.))
            .rounded_none()
            .gap(ui_size(6.))
            .border_b_2()
            .border_color(if selected { c.fg } else { transparent_black() })
            .when(selected, |r| r.font_weight(FontWeight::MEDIUM))
            .when(!selected, |r| r.text_color(c.sub))
            .child(agent_icon(id, 15., c.sub))
            .child(agent_name(id)),
        );
      }
      header = header.child(tabs);
      height += 60.;
    }
    let mut filters = if narrow && !removed {
      height += 40.;
      column()
    } else {
      row()
    };
    filters = filters.pt(ui_size(4.)).gap(ui_size(8.)).child(
      row()
        .when(!narrow || removed, |s| s.flex_1())
        .min_w_0()
        .rounded_full()
        .border_1()
        .border_color(c.border)
        .h(ui_size(32.))
        .px(ui_size(12.))
        .gap(ui_size(8.))
        .child(icon("IconSearch", 13.).text_color(c.muted))
        .child(
          div()
            .flex_1()
            .min_w_0()
            .child(Input::new(&self.history.search).appearance(false).px_0().text_size(ui_size(13.))),
        ),
    );
    if !removed {
      let project = if h["selected"].is_object() {
        project_title(&h["selected"]).to_owned()
      } else {
        self.t("All projects")
      };
      filters = filters.child(
        row()
          .gap(ui_size(8.))
          .child(
            self
              .button("archive-filter", menu("archive-project"), cx)
              .w(ui_size(192.))
              .max_w_full()
              .h(ui_size(32.))
              .border_1()
              .border_color(c.border)
              .rounded_full()
              .px(ui_size(12.))
              .gap(ui_size(8.))
              .child(icon("Folder", 14.).text_color(c.sub))
              .child(label(project).flex_1())
              .child(icon("ChevronDown", 13.)),
          )
          .when(h["loading"].flag(), |d| d.child(gpui_component::spinner::Spinner::new().small())),
      );
    }
    header = header.child(filters);
    let pages = h["pages"].as_u64().unwrap_or_default();
    if pages > 1 {
      let page = h["page"].as_u64().unwrap_or_default();
      let first = h["start"].as_u64().unwrap_or_default() + 1;
      let step = |id: &'static str, tip: &str, glyph: &str, next: u64, enabled: bool| {
        let tip = self.t(tip);
        let action = if enabled { command("archive-page", json!(next)) } else { Intent::Disabled };
        self
          .button(id, action, cx)
          .size(ui_size(28.))
          .px_0()
          .child(icon(glyph, 14.))
          .when(!enabled, |s| s.opacity(0.3).cursor_default())
          .tooltip(move |win, cx| gpui_component::tooltip::Tooltip::new(tip.clone()).build(win, cx))
      };
      height += 36.;
      header = header.child(
        row()
          .justify_end()
          .mt(ui_size(8.))
          .gap(ui_size(8.))
          .text_size(ui_size(12.))
          .text_color(c.muted)
          .child(format!("{first}–{} / {}", h["end"], h["count"]))
          .child(step(
            "history-prev",
            "Previous page",
            "IconChevronLeft",
            page.saturating_sub(1),
            page > 0,
          ))
          .child(
            self
              .button("history-pager", menu("archive-page"), cx)
              .text_color(c.fg)
              .bg(c.under)
              .h(ui_size(26.))
              .px(ui_size(6.))
              .rounded(ui_size(6.))
              .child((page + 1).to_string())
              .child(icon("IconChevronDown", 12.)),
          )
          .child(step("history-next", "Next page", "IconChevronRight", page + 1, page + 1 < pages)),
      );
    }
    (header, height)
  }

  fn history_row(&self, item: &Value, removed: bool, cx: &Cx) -> Div {
    let c = self.colors;
    let busy = &self.state["history"]["busy"];
    let id = item["id"].text();
    let title = item["title"].text().to_owned();
    let cwd = item["cwd"].text().to_owned();
    let detail = if removed { cwd.clone() } else { history_date(item, self.zh) };
    let mut line = row()
      .gap(ui_size(12.))
      .py(ui_size(12.))
      .flex_none()
      .when(removed, |r| r.child(icon("Folder", 15.).text_color(c.sub)))
      .child(
        column()
          .flex_1()
          .min_w_0()
          .gap(ui_size(2.))
          .child(
            label(title.clone())
              .id(SharedString::from(format!("archive-title-{id}")))
              .font_weight(FontWeight::MEDIUM)
              .line_height(ui_size(19.5))
              .tooltip(move |win, cx| {
                gpui_component::tooltip::Tooltip::new(title.clone()).build(win, cx)
              }),
          )
          .child(
            label(detail)
              .id(SharedString::from(format!("archive-path-{id}")))
              .text_size(ui_size(12.))
              .line_height(ui_size(18.))
              .text_color(c.muted)
              .tooltip(move |win, cx| gpui_component::tooltip::Tooltip::new(cwd.clone()).build(win, cx)),
          ),
      );
    let button = |prefix: &str, action: Intent| {
      let disabled = matches!(action, Intent::Disabled);
      self
        .button(format!("{prefix}-{id}"), action, cx)
        .bg(c.under)
        .h(ui_size(30.))
        .text_size(ui_size(12.))
        .font_weight(FontWeight::MEDIUM)
        .px(ui_size(10.))
        .when(disabled, |b| b.opacity(0.5).cursor_default())
    };
    if removed {
      line = line.child(
        button("restore", run("setSidebarEdit", json!(["hiddenProjects", id, null])))
          .child(self.t("Restore to sidebar")),
      );
    } else {
      let restore =
        if busy.is_string() { Intent::Disabled } else { run("history", json!(["restore", id])) };
      let remove = if busy == id { Intent::Disabled } else { run("requestChatRemoval", json!([item])) };
      line = line.child(
        row()
          .max_w(relative(0.65))
          .flex_wrap()
          .justify_end()
          .gap(ui_size(8.))
          .child(
            button("unarchive", restore)
              .when(busy == id, |b| b.child(gpui_component::spinner::Spinner::new().small()))
              .when(busy != id, |b| {
                b.child(self.t(if item["nativeArchive"].flag() {
                  "Restore in Codex"
                } else {
                  "Unarchive"
                }))
              }),
          )
          .child(button("remove", remove).text_color(c.danger).child(self.t("Remove from this app"))),
      );
    }
    line
  }

  pub(super) fn history_section(&self, win: &Window, cx: &Cx) -> Div {
    let c = self.colors;
    let h = &self.state["history"];
    let removed = h["removed"].flag();
    let mut view = column().relative().text_size(ui_size(13.)).flex_none();
    if !h.is_object() {
      return view.child(self.t("Loading…"));
    }
    if !removed && !h["runtime"].is_string() {
      return view.text_color(c.muted).child(self.t("No providers enabled"));
    }
    let scale = self.ui_scale();
    let narrow = f32::from(win.viewport_size().width) / scale - 294.
      < 392. + if h["loading"].flag() { 24. } else { 0. };
    let (header, height) = self.history_controls(h, narrow, cx);
    view = view.child(div().flex_none().h(ui_size(height)));
    if h["failed"].flag() {
      view = view.child(
        self
          .button("retry-archive", run("history", json!(["reload"])), cx)
          .text_color(c.danger)
          .mb(ui_size(12.))
          .child(self.t("Some archives could not be loaded. Retry")),
      );
    } else if !h["loading"].flag() && h["count"] == 0 {
      let empty = if !h["query"].text().trim().is_empty() || h["selected"].is_object() {
        "No matches"
      } else if removed {
        "No removed projects"
      } else {
        "No archived chats"
      };
      view = view.child(div().text_color(c.muted).text_center().py(ui_size(24.)).child(self.t(empty)));
    }
    for group in h["visible"].list() {
      let mut section = column().mb(ui_size(20.)).flex_none();
      if let Some(id) = group["project"]["id"].as_str() {
        let project = h["projects"].list().iter().find(|p| p["id"] == id).unwrap_or(&group["project"]);
        let count = group["count"].as_u64().unwrap_or(0);
        let path = project["path"].text().to_owned();
        section = section.child(
          row()
            .h(ui_size(44.))
            .gap(ui_size(8.))
            .border_b_1()
            .border_color(c.light)
            .child(icon("Folder", 14.).text_color(c.sub))
            .child(
              label(project_title(project).to_owned())
                .id(SharedString::from(format!("archive-project-{id}")))
                .flex_1()
                .font_weight(FontWeight::MEDIUM)
                .tooltip(move |win, cx| {
                  gpui_component::tooltip::Tooltip::new(path.clone()).build(win, cx)
                }),
            )
            .child(
              div().text_size(ui_size(12.)).text_color(c.muted).child(
                self
                  .t(if count == 1 { "{count} chat" } else { "{count} chats" })
                  .replace("{count}", &count.to_string()),
              ),
            ),
        );
      }
      for (i, item) in group["rows"].list().iter().enumerate() {
        section = section.child(
          self.history_row(item, removed, cx).when(i > 0, |r| r.border_t_1().border_color(c.light)),
        );
      }
      view = view.child(section);
    }
    // Keep the tab strip and filters in the same scroll surface. They stick
    // once the heading above them has moved beyond the viewport.
    let top = (-f32::from(self.settings_scroll.offset().y) - super::HEADING_HEIGHT * scale).max(0.);
    view.child(header.absolute().left_0().right_0().top(px(top)))
  }
}
