use super::*;

fn matches_project(project: &Value, query: &str) -> bool {
  query.is_empty()
    || project["name"].text().to_lowercase().contains(query)
    || project["roots"].list().iter().any(|root| root.text().to_lowercase().contains(query))
}

impl Desktop {
  pub fn conversation_header(&self, cx: &Cx) -> Div {
    let c = self.colors;
    if self.active().is_empty() {
      return space();
    }
    let runtime = self.state["threadAgent"].text();
    let external = matches!(runtime, "claude" | "kimi" | "antigravity");
    let mut heading = row()
      .flex_shrink(1.)
      .min_w_0()
      .gap(ui_size(9.))
      .pl(ui_size(6.))
      .child(if external {
        agent_icon(runtime, 16., c.fg)
      } else {
        icon("IconFolderFilled", 16.).text_color(c.sub)
      })
      .child(label(self.title()).font_weight(FontWeight::MEDIUM));
    if external {
      let ink = if runtime == "claude" {
        if c.dark { 0xe39a80 } else { 0xb85f43 }
      } else if c.dark {
        0xaaaaf4
      } else {
        0x6262ce
      };
      heading = heading.child(
        div()
          .flex_none()
          .rounded_full()
          .text_size(ui_size(10.))
          .line_height(ui_size(16.))
          .bg(rgb(ink).opacity(0.1))
          .text_color(rgb(ink))
          .px(ui_size(6.))
          .child(agent_name(runtime)),
      );
    }
    row()
      .flex_1()
      .min_w_0()
      .gap(ui_size(4.))
      .child(heading)
      .child(
        self
          .tool("conversation", "Ellipsis", menu("conversation"), cx)
          .relative()
          .child(crate::projects_navigation::SidebarState::menu_area(
            &self.sidebar_state.conversation_anchor,
          ))
          .when(self.popup.as_ref().is_some_and(|p| p.name == "conversation"), |item| {
            item.bg(self.colors.hover)
          }),
      )
      .child(space())
      .child(self.header_context(cx))
  }

  pub(super) fn home(&self, empty_thread: bool) -> Div {
    let c = self.colors;
    let mut hero = column()
      .flex_1()
      .min_h_0()
      .w_full()
      .items_center()
      .justify_center()
      .gap(ui_size(if empty_thread { 20. } else { 24. }))
      .px(ui_size(20.));
    if empty_thread && self.state["chat"]["readOnly"].flag() {
      return hero.child(agent_icon("claude", 48., c.fg).opacity(0.7)).child(
        column()
          .items_center()
          .gap(ui_size(4.))
          .child(
            div()
              .text_center()
              .text_size(ui_size(20.))
              .line_height(ui_size(32.))
              .font_weight(FontWeight::MEDIUM)
              .child(self.t("No displayable messages")),
          )
          .child(
            div()
              .text_size(ui_size(13.))
              .text_center()
              .text_color(c.muted)
              .child(self.t("This Claude Code transcript is available as read-only history.")),
          ),
      );
    }
    let (mark, opacity) = self.lighting.mark();
    hero = hero
      .child(agent_icon(mark, 56., c.fg).opacity(opacity * if mark == "claude" { 0.4 } else { 0.24 }));
    let title = div()
      .max_w_full()
      .text_center()
      .text_size(ui_size(28.))
      .line_height(ui_size(if empty_thread { 36. } else { 34. }));
    if empty_thread {
      let folder = self.state["threadProject"].as_str().or_else(|| {
        self.cwd().trim_end_matches(['\\', '/']).rsplit(['\\', '/']).next().filter(|p| !p.is_empty())
      });
      let folder = folder.map(str::to_owned).unwrap_or_else(|| self.t("this folder"));
      return hero.child(
        title
          .font_weight(FontWeight::MEDIUM)
          .child(self.t("What should we build in {project}?").replace("{project}", &folder)),
      );
    }
    let Some(project) = self.draft_project() else {
      return hero.child(title.child(self.t("What should we build?")));
    };
    let name = project["name"].text();
    let localized = self.t(if self.data("git")["inside"].flag() {
      "What should we build in {project}?"
    } else {
      "What should we work on in {project}?"
    });
    let (a, b) = localized.split_once("{project}").unwrap_or((&localized, ""));
    let highlight = HighlightStyle {
      underline: Some(UnderlineStyle { thickness: px(1.), color: Some(c.muted), wavy: false }),
      ..Default::default()
    };
    hero.child(
      title.child(
        StyledText::new(format!("{a}{name}{b}"))
          .with_highlights([(a.len()..a.len() + name.len(), highlight)]),
      ),
    )
  }

  fn draft_project(&self) -> Option<&Value> {
    self.state["sidebar"]["destinations"].list().iter().find(|p| p["id"] == self.state["draftProject"])
  }

  fn root_count(&self, p: &Value) -> Option<String> {
    let n = p["roots"].list().len();
    (n > 1).then(|| self.t("{count} repositories").replace("{count}", &n.to_string()))
  }

  pub(super) fn home_context(&self, cx: &Cx) -> Div {
    let c = self.colors;
    let current = self.draft_project();
    let title = current.map(|p| p["name"].text().to_owned()).unwrap_or_else(|| self.t("Select project"));
    let mut button = self
      .button("project-picker", menu("cwd"), cx)
      .group("project-picker")
      .min_w_0()
      .flex_shrink(1.)
      .relative()
      .rounded_full()
      .gap(ui_size(6.))
      .px(ui_size(8.))
      .child(self.compose.picker.project_anchor())
      .child(
        div()
          .relative()
          .flex_none()
          .size(ui_size(15.))
          .flex()
          .justify_center()
          .items_center()
          .child(
            div()
              .when(current.is_some(), |d| d.group_hover("project-picker", |s| s.opacity(0.)))
              .child(icon("IconFolder", 13.).text_color(c.muted)),
          )
          .when(current.is_some(), |d| {
            d.child(
              self
                .solid_button("clear-project", run("setCwd", json!([self.state["appInfo"]["home"]])), cx)
                .absolute()
                .inset_0()
                .size(ui_size(15.))
                .px_0()
                .opacity(0.)
                .group_hover("project-picker", |s| s.opacity(1.))
                .child(icon("IconCircleXFill", 15.).text_color(c.muted)),
            )
          }),
      )
      .child(label(title));
    if let Some(count) = current.and_then(|p| self.root_count(p)) {
      button = button.child(label(format!("· {count}")).text_color(c.muted));
    }
    let mut bar = row()
      .mx(ui_size(13.))
      .h(ui_size(61.))
      .mb(ui_size(-26.))
      .gap(ui_size(8.))
      .rounded_t(ui_size(20.))
      .bg(if c.dark { c.raised } else { c.under })
      .p(ui_size(6.))
      .pb(ui_size(27.))
      .text_color(c.sub)
      .text_size(ui_size(13.))
      .child(button);
    if let Some(project) = current {
      bar = bar.child(
        row()
          .flex_none()
          .gap(ui_size(6.))
          .px(ui_size(8.))
          .child(icon("IconMonitor", 13.).text_color(c.muted))
          .child(self.t("Local")),
      );
      if project["roots"].list().len() == 1
        && let Some(branch) = self.data("git")["branch"].as_str().filter(|v| !v.is_empty())
      {
        bar = bar.child(
          row()
            .min_w_0()
            .gap(ui_size(6.))
            .px(ui_size(8.))
            .child(icon("IconBranch", 13.).text_color(c.muted))
            .child(label(branch.to_owned())),
        );
      }
    }
    bar
  }

  pub fn start_project_search(&mut self, window: &mut Window, cx: &mut Cx) {
    let hint = self.t("Search projects");
    self.field.update(cx, |s, cx| {
      s.set_value("", window, cx);
      s.set_placeholder(hint, window, cx);
      s.focus(window, cx);
    });
  }

  pub fn choose_first_project(&mut self, window: &mut Window, cx: &mut Cx) {
    let q = self.field.read(cx).value().trim().to_lowercase();
    if let Some(p) = self.state["sidebar"]["local"].list().iter().find(|p| matches_project(p, &q)) {
      self.trigger(run("setCwd", json!([p["path"], p["id"]])), Point::default(), window, cx);
    }
  }

  pub fn project_menu(&self, window: &Window, cx: &Cx) -> Button {
    let c = self.colors;
    let size = window.viewport_size();
    let point = self.compose.picker.project_origin(self.popup.as_ref().unwrap().point);
    let scale = self.ui_scale();
    let width = (256. * scale).min(f32::from(size.width) - 16.);
    let x = f32::from(point.x).clamp(8., (f32::from(size.width) - width - 8.).max(8.));
    let bottom = (f32::from(size.height - point.y) + 8. * scale)
      .clamp(8., (f32::from(size.height) - 140. * scale).max(8.));
    let q = self.field.read(cx).value().trim().to_lowercase();
    let mut results = column()
      .id("project-matches")
      .overflow_y_scroll()
      .max_h(px((f32::from(size.height) - bottom - 96. * scale).clamp(36. * scale, 280. * scale)))
      .p(ui_size(4.));
    let mut count = 0;
    for p in self.state["sidebar"]["local"].list().iter().filter(|p| matches_project(p, &q)) {
      let item = self
        .button(format!("project-option-{count}"), run("setCwd", json!([p["path"], p["id"]])), cx)
        .group("project-result")
        .justify_start()
        .gap(ui_size(8.))
        .h(ui_size(32.))
        .child(icon("IconFolder", 14.).text_color(c.muted))
        .child(label(p["name"].text().to_owned()).flex_1())
        .when_some(self.root_count(p), |item, n| {
          item.child(label(n).text_size(ui_size(11.)).text_color(c.muted))
        })
        .child(
          self
            .button(format!("hide-{count}"), run("hideProject", json!([p["id"], true])), cx)
            .size(ui_size(20.))
            .px_0()
            .opacity(0.)
            .group_hover("project-result", |s| s.opacity(1.))
            .child(icon("X", 12.)),
        );
      results = results.child(item);
      count += 1;
    }
    if count == 0 {
      results =
        results.child(div().p(ui_size(10.)).text_color(c.muted).child(self.t("No matching projects")));
    }
    let popup = column()
      .id("project-chooser")
      .absolute()
      .bottom(px(bottom))
      .left(px(x))
      .w(px(width))
      .text_size(ui_size(13.))
      .occlude()
      .rounded(ui_size(12.))
      .bg(c.raised)
      .border_1()
      .border_color(c.light)
      .shadow(shadow(c.dark))
      .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
      .child(
        row()
          .pl(ui_size(12.))
          .border_b_1()
          .border_color(c.light)
          .child(icon("Search", 13.).text_color(c.muted))
          .child(Input::new(&self.field).appearance(false)),
      )
      .child(results)
      .child(
        column().p(ui_size(4.)).border_t_1().border_color(c.light).child(
          self
            .button("new-project", run("pickCwd", json!([])), cx)
            .justify_start()
            .child(icon("Plus", 14.))
            .child(self.t("New project…")),
        ),
      );
    div()
      .id("project-overlay")
      .absolute()
      .inset_0()
      .occlude()
      .on_mouse_down(
        MouseButton::Left,
        cx.listener(|app, _, win, cx| {
          app.popup = None;
          app.editor.update(cx, |s, cx| s.focus(win, cx));
          cx.stop_propagation();
          cx.notify();
        }),
      )
      .child(popup)
  }
}

#[cfg(test)]
mod tests {
  use super::{json, matches_project};
  #[test]
  fn project_search_includes_all_local_roots() {
    let project = json!({"name":"构建工具","roots":["D:/app","D:/Linked"]});
    assert!(matches_project(&project, "工具"));
    assert!(matches_project(&project, "linked"));
    assert!(!matches_project(&project, "other"));
  }
}
