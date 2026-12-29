use crate::{
  desktop::*,
  layout::{Workspace, drag_surface},
};

pub fn draggable(view: Div) -> Div {
  view.on_mouse_down(MouseButton::Left, |e, w, _| {
    if e.click_count == 2 {
      w.zoom_window();
    } else {
      w.start_window_move();
    }
  })
}

impl Desktop {
  fn mac_controls(&self, cx: &Cx) -> Div {
    super::menus::language(self.zh, cx);
    let bar = row().flex_none().h(ui_size(46.)).pl(ui_size(88.)).gap(ui_size(4.));
    if self.ui()["settingsOpen"].flag() { bar } else { self.navigation_buttons(bar, cx) }
  }

  pub fn top_bar(&self, _: &Window, cx: &Cx) -> Div {
    self.mac_controls(cx).child(drag_surface())
  }

  pub fn frame(&self, workspace: Workspace, _: &Window, cx: &Cx) -> Div {
    let Workspace { body, heading, content, side, sidebar } = workspace;
    let inset = (sidebar - 180. * self.ui_scale()).max(0.);
    let mut toolbar = self
      .mac_controls(cx)
      .child(drag_surface().flex_none().w(px(inset)))
      .child(heading.flex_1().min_w_0());
    let mut body =
      body.child(column().flex_1().min_w_0().bg(self.colors.surface).overflow_hidden().child(content));
    if let Some(side) = side {
      toolbar = toolbar.child(side.heading.w(px(side.width))).pr(ui_size(12.));
      body = body.children(side.grip).child(side.frame.w(px(side.width)).child(side.content));
    }
    let top = div()
      .relative()
      .h(ui_size(46.))
      .flex_none()
      .when(!self.state["agentTheme"].is_string(), |d| {
        d.child(div().absolute().inset_0().left(px(sidebar)).bg(self.colors.surface))
      })
      .child(toolbar);
    column().size_full().child(top).child(body)
  }
}
