use super::*;

impl Desktop {
  pub fn add_menu(&self, win: &Window, cx: &Cx) -> Button {
    let c = self.colors;
    let anchor = self.popup.as_ref().unwrap().point;
    let size = win.viewport_size();
    let scale = self.ui_scale();
    let width = (320. * scale).min(f32::from(size.width) - 16.);
    let x = f32::from(anchor.x - px(15. * scale)).clamp(8., (f32::from(size.width) - width - 8.).max(8.));
    let bottom = (f32::from(size.height - anchor.y) + 20. * scale)
      .clamp(8., (f32::from(size.height) - 80. * scale).max(8.));
    let heading = |text: &str| {
      div()
        .px(ui_size(10.))
        .pt(ui_size(8.))
        .pb(ui_size(5.))
        .text_color(c.muted)
        .text_size(ui_size(12.))
        .child(self.t(text))
    };
    let row_item = |id: String, action: Intent| {
      self
        .button(id, action, cx)
        .w_full()
        .gap(ui_size(8.))
        .h(ui_size(32.))
        .justify_start()
        .px(ui_size(10.))
        .text_size(ui_size(13.))
    };
    let hint = |text: &str| label(self.t(text)).text_size(ui_size(12.)).text_color(c.muted);
    let mut list = column()
      .id("attach-list")
      .absolute()
      .left(px(x))
      .bottom(px(bottom))
      .max_h(px((f32::from(size.height) - bottom - 12.).clamp(60. * scale, 440. * scale)))
      .w(px(width))
      .max_w_full()
      .overflow_y_scroll()
      .occlude()
      .rounded(ui_size(14.))
      .p(ui_size(5.))
      .bg(c.raised)
      .border_1()
      .border_color(c.light)
      .shadow(shadow(c.dark))
      .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
      .child(heading("Add"))
      .child(
        row_item("files".into(), cmd("attach"))
          .child(icon("IconPaperclip", 14.))
          .child(self.t("Files and folders")),
      );
    let browser = &self.panels.web;
    if !browser.url.is_empty() && self.panels.browser.is_some() {
      let title = if browser.title.is_empty() { &browser.url } else { &browser.title };
      let text = format!("Browser tab: {title} ({})", browser.url);
      list = list.child(
        row_item("browser-tab".into(), command("attach-text", json!(text)))
          .child(icon("Globe", 14.))
          .child(self.t("Attach browser tab")),
      );
    }
    let plan = self.state["planMode"].flag();
    list = list
      .child(
        row_item("goal".into(), cmd("goal"))
          .child(icon("IconCmdGoal", 14.))
          .child(self.t("Goal"))
          .child(space())
          .child(hint("Set a goal to keep pursuing")),
      )
      .child(
        row_item("plan-mode".into(), run("setPlanMode", json!([!plan])))
          .child(icon("IconList", 14.))
          .child(self.t("Plan mode"))
          .child(space())
          .child(hint(if plan { "Turn plan mode off" } else { "Turn plan mode on" })),
      );
    let data = self.data("additions");
    for (group, title, glyph) in
      [("plugins", "Plugins", ""), ("agents", "Agents", "Bot"), ("chats", "Chats", "IconChat")]
    {
      let items = data[group].list();
      if items.is_empty() {
        continue;
      }
      list = list.child(heading(title));
      for (i, item) in items.iter().enumerate() {
        let action = if item["prompt"].is_string() {
          command("attach-text", item["prompt"].clone())
        } else {
          cmd("focus-editor")
        };
        let mut entry = row_item(format!("{group}-{i}"), action);
        entry = if group == "plugins" {
          entry.child(self.catalog_art(item, 16.))
        } else {
          entry.child(icon(glyph, 16.))
        };
        let detail = if group == "chats" { "ChatGPT conversation" } else { item["desc"].text() };
        let name = item["name"].text();
        list = list.child(
          entry
            .child(label(if name == "Untitled chat" { self.t(name) } else { name.to_owned() }).flex_1())
            .child(hint(detail).max_w(ui_size(148.))),
        );
      }
    }
    div()
      .id("attach-overlay")
      .absolute()
      .inset_0()
      .occlude()
      .on_mouse_down(
        MouseButton::Left,
        cx.listener(|app, _, _, cx| {
          app.popup = None;
          cx.stop_propagation();
          cx.notify();
        }),
      )
      .child(list)
  }
}
