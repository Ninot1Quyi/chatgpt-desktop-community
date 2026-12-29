use crate::desktop::*;
use std::time::Instant;

// Animate the panel frame independently of its content. In particular, text,
// tabs and terminal columns must not reflow while a drag previews a collapse.
#[derive(Default)]
struct Slide {
  from: f32,
  target: f32,
  since: Option<Instant>,
}

impl Slide {
  fn sample(&self, now: Instant, duration: f32) -> f32 {
    let Some(start) = self.since else {
      return self.target;
    };
    let progress = now.saturating_duration_since(start).as_secs_f32() / duration;
    self.from + (self.target - self.from) * cubic_bezier(progress, [0.2, 0., 0.13, 1.])
  }

  fn update(&mut self, on: bool, animate: bool, duration: f32, window: &Window) -> f32 {
    let target = if on { 1. } else { 0. };
    let now = Instant::now();
    if target != self.target {
      self.from = self.sample(now, duration);
      self.target = target;
      self.since = Some(now);
    }
    if !animate || self.since.is_some_and(|t| now.duration_since(t).as_secs_f32() >= duration) {
      self.since = None;
    }
    if self.since.is_some() {
      window.request_animation_frame();
    }
    self.sample(now, duration)
  }
}

#[derive(Clone, Copy, PartialEq)]
enum Side {
  Left,
  Right,
}

impl Side {
  fn limits(self) -> (f32, f32) {
    match self {
      Self::Left => (0.11, 0.30),
      Self::Right => (0.18, 0.60),
    }
  }
}

struct Drag {
  side: Side,
  start: f32,
  base: f32,
  pending: Option<f32>,
  collapse: bool,
}
impl Drag {
  fn new(side: Side, x: f32, ratio: f32) -> Self {
    let (min, max) = side.limits();
    Self { side, start: x, base: ratio.clamp(min, max), pending: None, collapse: false }
  }

  fn track(&mut self, x: f32, total: f32) {
    let (min, max) = self.side.limits();
    let delta = (x - self.start) / total.max(1.);
    let raw = self.base + if self.side == Side::Left { delta } else { -delta };
    self.collapse = raw < min * 0.5;
    if !self.collapse {
      self.pending = Some(raw.clamp(min, max));
    }
  }

  fn commit(self) -> Option<Value> {
    let (show, ratio) = match self.side {
      Side::Left => ("sidebarOpen", "sidebarRatio"),
      Side::Right => ("rightOpen", "rightPanelRatio"),
    };
    if self.collapse {
      Some(json!({(show):false}))
    } else {
      self.pending.map(|next| json!({(ratio):next}))
    }
  }
}

#[derive(Default)]
pub struct Layout {
  drag: Option<Drag>,
  peek: Slide,
  left: Slide,
  right: Slide,
  bottom: Slide,
  closing_left: Slide,
  closing_right: Slide,
}

#[derive(Default, Clone, Copy)]
pub struct Geometry {
  pub rail: f32,
  pub peek: f32,
  pub left_enter: f32,
  pub left_close: f32,
  pub sidebar: f32,
  right: f32,
  right_enter: f32,
  right_close: f32,
  bottom_enter: f32,
}

pub struct Workspace {
  pub body: Div,
  pub sidebar: f32,
  pub heading: Div,
  pub content: Div,
  pub side: Option<WorkspacePanel>,
}

pub struct WorkspacePanel {
  pub grip: Option<Stateful<Div>>,
  pub frame: Div,
  pub width: f32,
  pub heading: Div,
  pub content: Div,
}

pub fn drag_surface() -> Div {
  shell::draggable(space().h_full())
}

impl Desktop {
  pub fn navigation_buttons(&self, bar: Div, cx: &Cx) -> Div {
    bar
      .child(self.tool(
        "sidebar",
        "IconHeaderSidebar",
        set(json!({"sidebarOpen":!self.ui()["sidebarOpen"].flag(),"sidebarPeek":false})),
        cx,
      ))
      .child(
        self
          .tool("back", "IconHeaderBack", run("goBack", json!([])), cx)
          .when(self.state["back"] == 0, |e| e.opacity(0.45)),
      )
      .child(
        self
          .tool("forward", "IconHeaderForward", run("goForward", json!([])), cx)
          .when(self.state["forward"] == 0, |e| e.opacity(0.45)),
      )
  }

  fn pane_ratio(&self, side: Side) -> f32 {
    let (name, default) = match side {
      Side::Left => ("sidebarRatio", 0.16),
      Side::Right => ("rightPanelRatio", 0.28),
    };
    let (min, max) = side.limits();
    self
      .layout
      .drag
      .as_ref()
      .filter(|d| d.side == side)
      .and_then(|d| d.pending)
      .unwrap_or(self.ui()[name].number(default))
      .clamp(min, max)
  }

  fn sidebar_width(&self, total: f32) -> f32 {
    (total * self.pane_ratio(Side::Left))
      .clamp(220. * self.ui_scale(), 520. * self.ui_scale())
      .min(total * 0.45)
  }

  pub fn pane_geometry(&mut self, visible: bool, window: &Window, cx: &Cx) -> Geometry {
    if !visible {
      self.layout = Layout::default();
      return Geometry::default();
    }
    let scale = self.ui_scale();
    let total = f32::from(window.viewport_size().width);
    let open = self.ui()["sidebarOpen"].flag();
    let peek = !open && self.ui()["sidebarPeek"].flag();
    let right = self.ui()["rightOpen"].flag() && self.ui()["navView"] == "chats";
    let expanded = self.ui()["rightExpanded"].flag();
    let bottom = self.ui()["bottomOpen"].flag();
    let motion = !self.reduce_motion(cx);
    let collapse = self.layout.drag.as_ref().filter(|d| d.collapse).map(|d| d.side);
    let mut g = Geometry {
      peek: self.layout.peek.update(peek, motion && !open, 0.20, window),
      left_enter: self.layout.left.update(open, motion && open, 0.18, window),
      right_enter: self.layout.right.update(right, motion && right, 0.18, window),
      bottom_enter: self.layout.bottom.update(bottom, motion && bottom, 0.18, window),
      left_close: self.layout.closing_left.update(
        collapse == Some(Side::Left),
        motion && open,
        0.18,
        window,
      ),
      right_close: self.layout.closing_right.update(
        collapse == Some(Side::Right),
        motion && right,
        0.18,
        window,
      ),
      ..Default::default()
    };
    if open {
      g.sidebar = self.sidebar_width(total);
      g.rail = g.sidebar + shell::SIDEBAR_OVERHANG * scale;
    } else if peek || g.peek > 0. {
      g.rail = self.sidebar_width(total);
    }
    if right {
      let room = total - g.sidebar * (1. - g.left_close);
      let ratio = if expanded { 0.52 } else { self.pane_ratio(Side::Right) };
      let min = if expanded { 448. } else { 320. };
      g.right = (total * ratio)
        .clamp(min * scale, 768. * scale)
        .min((room - 365. * scale).max(235. * scale).min(room * 0.65));
    }
    g
  }

  pub fn workspace_view(
    &mut self,
    g: Geometry,
    light: Option<Div>,
    window: &mut Window,
    cx: &mut Cx,
  ) -> Div {
    let c = self.colors;
    let chat = self.ui()["navView"] == "chats";
    let mut body = row().flex_1().min_h_0().items_stretch();
    if g.sidebar > 0. {
      let left =
        self.sidebar(cx).w(px(g.sidebar)).h_full().relative().left(ui_size(-14. * (1. - g.left_enter)));
      body = body
        .child(
          div()
            .flex_none()
            .w(px(g.sidebar * (1. - g.left_close)))
            .overflow_hidden()
            .opacity((0.4 + 0.6 * g.left_enter) * (1. - g.left_close))
            .child(left),
        )
        .child(self.grip(Side::Left, g.sidebar, cx));
    }
    let mut heading = row().flex_none().h(ui_size(46.)).gap(ui_size(4.)).pr(ui_size(8.));
    if g.sidebar == 0. {
      heading = heading.child(self.tool("new", "SquarePen", cmd("newChat"), cx));
    }
    let mut content = column().flex_1().min_h_0().min_w_0().overflow_hidden();
    if chat {
      heading = heading.child(self.conversation_header(cx));
      if g.right == 0. {
        heading = heading.child(self.header_panels(cx));
      }
      content = content.child(self.conversation_view(window, cx));
    } else {
      heading = heading.child(self.nav_header(cx));
      content = content.child(self.nav_view(cx));
    }
    if self.ui()["bottomOpen"].flag() {
      content = content.child(
        self
          .bottom_view(window, cx)
          .relative()
          .top(ui_size(10. * (1. - g.bottom_enter)))
          .opacity(0.4 + 0.6 * g.bottom_enter),
      );
    }
    let side = if g.right > 0. {
      self.panels.width = g.right;
      let width = g.right * (1. - g.right_close);
      let frame = column()
        .relative()
        .flex_none()
        .h_full()
        .overflow_hidden()
        .border_l_1()
        .border_color(c.light)
        .left(ui_size(14. * (1. - g.right_enter)))
        .opacity((0.4 + 0.6 * g.right_enter) * (1. - g.right_close));
      Some(WorkspacePanel {
        grip: (!self.ui()["rightExpanded"].flag()).then(|| self.grip(Side::Right, g.right, cx)),
        width,
        frame,
        heading: self.panel_header(cx).w(px(g.right)),
        content: self.panel_view(window, cx).w(px(g.right)),
      })
    } else {
      None
    };
    let mut workspace = self.frame(
      Workspace { body, heading, content, side, sidebar: g.sidebar * (1. - g.left_close) },
      window,
      cx,
    );
    if g.sidebar == 0. {
      workspace = workspace.child(
        div().id("peek-edge").absolute().left_0().top_0().bottom_0().w(ui_size(10.)).on_hover(
          cx.listener(|app, hover: &bool, _, _| {
            if *hover && app.layout.drag.is_none() && app.popup.is_none() {
              app.act("ui", json!([{"sidebarPeek":true}]));
            }
          }),
        ),
      );
      if g.rail > 0. {
        let controls = self
          .navigation_buttons(
            row().flex_none().h(ui_size(46.)).gap(ui_size(6.)).pl(ui_size(shell::PEEK_INSET)),
            cx,
          )
          .child(drag_surface());
        let peek = column()
          .id("peek-sidebar")
          .absolute()
          .top_0()
          .bottom_0()
          .left(px(-g.rail * (1. - g.peek)))
          .w(px(g.rail))
          .occlude()
          .overflow_hidden()
          .bg(c.surface)
          .border_r_1()
          .border_color(c.light)
          .shadow(shadow(c.dark))
          .on_hover(cx.listener(|app, inside: &bool, _, _| {
            if !*inside && app.popup.is_none() && app.ui()["sidebarPeek"].flag() {
              app.act("ui", json!([{"sidebarPeek":false}]));
            }
          }))
          .children(light)
          .child(controls)
          .child(self.sidebar(cx).flex_1().min_h_0());
        workspace = workspace.child(peek);
      }
    }
    workspace
  }

  fn grip(&self, side: Side, width: f32, cx: &Cx) -> Stateful<Div> {
    let c = self.colors;
    let left = side == Side::Left;
    div()
      .id(("grip", if left { 0usize } else { 1 }))
      .flex_none()
      .relative()
      .w(ui_size(if left { shell::SIDEBAR_GUTTER } else { 4. }))
      .cursor_col_resize()
      .hover(move |el| el.bg(c.hover))
      .on_mouse_down(
        MouseButton::Left,
        cx.listener(move |app, e: &MouseDownEvent, win, cx| {
          let total = f32::from(win.viewport_size().width).max(1.);
          app.layout.drag = Some(Drag::new(side, f32::from(e.position.x), width / total));
          cx.stop_propagation();
        }),
      )
  }

  pub fn drag_move(&mut self, e: &MouseMoveEvent, win: &mut Window, cx: &mut Cx) {
    if self.compose.picker.dragging {
      if e.pressed_button == Some(MouseButton::Left) {
        self.drag_effort(e.position.x);
      } else {
        self.compose.picker.dragging = false;
      }
      return;
    }
    if let Some((x, start)) = self.panels.files.drag {
      if e.pressed_button.is_none() {
        self.panels.files.drag = None;
        return;
      }
      self.panels.files.tree_ratio =
        (start + (x - f32::from(e.position.x)) / self.panels.width.max(1.)).clamp(0.24, 0.74);
      cx.notify();
      return;
    }
    if let Some(drag) = &mut self.layout.drag {
      if e.pressed_button.is_none() {
        self.finish_resize(cx);
        return;
      }
      drag.track(f32::from(e.position.x), f32::from(win.viewport_size().width));
      cx.notify();
    }
  }
  pub fn drag_end(&mut self, _: &MouseUpEvent, _: &mut Window, cx: &mut Cx) {
    self.finish_resize(cx);
  }
  fn finish_resize(&mut self, cx: &mut Cx) {
    self.compose.picker.dragging = false;
    self.panels.files.drag = None;
    self.stop_tab_drag();
    if let Some(patch) = self.layout.drag.take().and_then(Drag::commit) {
      self.act("ui", json!([patch]));
      cx.notify();
    }
  }
}

#[cfg(test)]
mod tests {
  use super::{Drag, Side};
  use serde_json::json;
  #[test]
  fn collapse_does_not_overwrite_the_width_and_can_be_reversed() {
    for (side, x, edge, open, ratio) in [
      (Side::Left, 220., 0., "sidebarOpen", "sidebarRatio"),
      (Side::Right, 780., 1000., "rightOpen", "rightPanelRatio"),
    ] {
      let mut drag = Drag::new(side, x, 0.22);
      drag.track(edge, 1000.);
      assert_eq!(drag.commit(), Some(json!({(open):false})));
      let mut drag = Drag::new(side, x, 0.22);
      drag.track(edge, 1000.);
      drag.track(x, 1000.);
      assert_eq!(drag.commit(), Some(json!({(ratio):0.22_f32})));
    }
  }
}
