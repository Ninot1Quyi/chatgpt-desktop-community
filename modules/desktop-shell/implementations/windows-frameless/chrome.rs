use crate::{
  desktop::*,
  layout::{Workspace, drag_surface},
  projects_navigation::CAPTION_MENUS,
};

// GPUI reports these hitboxes to WM_NCHITTEST. Windows owns dragging,
// snapping, the system menu and double-click maximize/restore.
pub fn draggable(view: Div) -> Div {
  view.window_control_area(WindowControlArea::Drag)
}

impl Desktop {
  pub fn top_bar(&self, window: &Window, cx: &Cx) -> Div {
    let c = self.colors;
    let mut bar = row().h(ui_size(46.)).flex_none().pl(ui_size(12.)).gap(ui_size(4.));
    if !self.ui()["settingsOpen"].flag() {
      bar = self.navigation_buttons(bar, cx);
    }
    {
      for (index, name) in CAPTION_MENUS.into_iter().enumerate() {
        let anchor = self.sidebar_state.menu_anchors[index].clone();
        let current = self.popup.as_ref().map(|p| p.name);
        bar = bar.child(
          self
            .button(name, menu(name), cx)
            .relative()
            .px(ui_size(6.))
            .text_size(ui_size(13.))
            .child(self.t(name))
            .text_color(c.sub)
            .when(current == Some(name), |item| item.bg(c.hover).text_color(c.fg))
            .child(canvas(|_, _, _| (), move |rect, _, _, _| anchor.set(rect)).absolute().inset_0())
            .on_hover(cx.listener(move |app, inside: &bool, window, cx| {
              if *inside
                && app.popup.as_ref().is_some_and(|p| CAPTION_MENUS.contains(&p.name) && p.name != name)
              {
                app.trigger(menu(name), Point::default(), window, cx);
              }
            })),
        );
      }
    }
    bar = bar.child(drag_surface());
    #[cfg(debug_assertions)]
    if self.client.backend.sample_data && !crate::fixture_background() {
      bar = bar.child(draggable(self.sample_badge()));
    }
    let zoomed = window.is_maximized();
    let mut buttons = row().h_full().flex_none();
    for (id, area, name, glyph) in [
      ("min", WindowControlArea::Min, "Minimize", "Minus"),
      (
        "max",
        WindowControlArea::Max,
        if zoomed { "Restore" } else { "Maximize" },
        if zoomed { "Copy" } else { "Square" },
      ),
      ("close", WindowControlArea::Close, "Close", "X"),
    ] {
      let hint = self.t(name);
      buttons = buttons.child(
        row()
          .id(id)
          .justify_center()
          .w(ui_size(40.))
          .h(ui_size(30.))
          .text_color(c.sub)
          .window_control_area(area)
          .hover(move |s| {
            if id == "close" {
              s.bg(rgb(0xe81123)).text_color(white())
            } else {
              s.bg(c.hover).text_color(c.fg)
            }
          })
          .child(icon(glyph, if id == "max" { 12. } else { 15. }))
          .tooltip(move |win, cx| gpui_component::tooltip::Tooltip::new(hint.clone()).build(win, cx)),
      );
    }
    bar.child(buttons)
  }

  pub fn frame(&self, workspace: Workspace, window: &Window, cx: &Cx) -> Div {
    let c = self.colors;
    let Workspace { body, heading, content, side, sidebar } = workspace;
    let heading = heading.pl(ui_size(if sidebar > 0. { 12. } else { 0. }));
    let main = column().flex_1().min_w_0().overflow_hidden().child(heading).child(content);
    let mut panel = row()
      .items_stretch()
      .min_w_0()
      .flex_1()
      .bg(c.surface)
      .overflow_hidden()
      .rounded_l(ui_size(10.))
      .border_l_1()
      .border_t_1()
      .border_color(c.light)
      .child(main);
    if let Some(side) = side {
      panel = panel
        .children(side.grip)
        .child(side.frame.w(px(side.width)).child(side.heading).child(side.content));
    }
    column()
      .size_full()
      .child(self.top_bar(window, cx))
      .child(body.child(panel.when(!self.ui()["sidebarOpen"].flag(), |p| p.ml(ui_size(8.)))))
  }
}
