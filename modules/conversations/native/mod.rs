use crate::desktop::*;
use std::path::Path;

pub mod attachments;
pub mod journal;
pub mod rollout;
mod suggestions;
pub use suggestions::Composer;
mod activity;
mod additions;
mod composer;
mod home;
mod markdown;
mod picker;
mod progress;
mod viewer;
pub use markdown::image_source;
mod find;
pub use composer::permission_label;
pub use find::Find;
mod approvals;
pub use approvals::Answers;
mod voice;
pub use voice::Voice;

impl Desktop {
  pub fn header_context(&self, cx: &Cx) -> Div {
    let c = self.colors;
    let mut context = row().gap(ui_size(4.));
    let readonly = self.state["chat"]["readOnly"].flag();
    if !readonly || self.state["chat"]["thread"]["cwd"].as_str().is_some_and(|s| !s.is_empty()) {
      context = context.child(
        row()
          .h(ui_size(28.))
          .w(ui_size(52.))
          .bg(c.under)
          .rounded(ui_size(13.))
          .border_1()
          .border_color(c.border)
          .child(
            self
              .button("open-editor", cmd("editor"), cx)
              .px_0()
              .w(ui_size(28.))
              .h(ui_size(26.))
              .rounded_l(ui_size(13.))
              .rounded_r_none()
              .child(icon("VSCode", 16.)),
          )
          .child(
            self
              .button("open-in", menu("open-in"), cx)
              .px_0()
              .w(ui_size(22.))
              .h(ui_size(26.))
              .rounded_l_none()
              .rounded_r(ui_size(13.))
              .child(icon("ChevronDown", 12.).text_color(c.muted)),
          ),
      );
    }
    if readonly {
      return context;
    }
    context.child(
      self
        .tool(
          "outputs",
          "IconHeaderOutputs",
          set(json!({"outputsOpen":!self.ui()["outputsOpen"].flag()})),
          cx,
        )
        .when(self.ui()["outputsOpen"].flag(), |b| b.bg(c.hover)),
    )
  }
  pub fn header_panels(&self, cx: &Cx) -> Div {
    row()
      .gap(ui_size(4.))
      .child(
        self
          .tool("bottom", "IconHeaderPanelBottom", self.toggle_bottom(), cx)
          .when(self.ui()["bottomOpen"].flag(), |btn| btn.bg(self.colors.hover)),
      )
      .child(
        self
          .tool("right", "IconHeaderPanelSide", cmd("right"), cx)
          .when(self.ui()["rightOpen"].flag(), |btn| btn.bg(self.colors.hover)),
      )
  }

  pub fn conversation_view(&self, _window: &mut Window, cx: &Cx) -> Div {
    let c = self.colors;
    let mut page = column().flex_1().min_h_0().items_center();
    let chat = &self.state["chat"];
    if self.active().is_empty() {
      page = page.child(self.home(false));
    } else if self.turns.is_empty()
      && !chat["loading"].flag()
      && chat["error"].is_null()
      && !self.state["waiting"].is_object()
    {
      page = page.child(self.home(true));
    } else {
      let mut body = column().relative().flex_1().min_h_0().w_full().items_center().on_mouse_down(
        MouseButton::Left,
        cx.listener(|app, event: &MouseDownEvent, _, _| {
          // Suspend anchoring before the first selected character. A streaming
          // item may grow between mouse-down and the first pointer movement.
          if app.scroll.is_following_tail() {
            app.message_press = Some(event.position);
            app.scroll.pause_following_tail();
          }
        }),
      );
      if chat["loading"].flag() {
        body = body.child(div().mt(ui_size(30.)).text_color(c.muted).child(self.t("Loading…")));
      }
      if let Some(error) = chat["error"].as_str() {
        body = body.child(
          column().gap(ui_size(8.)).p(ui_size(24.)).text_color(c.danger).child(error.to_owned()).child(
            self
              .button("reload-thread", run("openThread", json!([self.active()])), cx)
              .child(self.t("Retry")),
          ),
        );
      }
      if let Some(parent) = chat["thread"]["forkedFromId"].as_str() {
        body = body.child(
          self
            .button("fork-origin", run("openThread", json!([parent])), cx)
            .text_color(c.accent)
            .child(icon("GitFork", 15.))
            .child(self.t("Continued from chat")),
        );
      }
      let view = cx.weak_entity();
      body = body.child(
        list(self.scroll.clone(), move |i, window, cx| {
          view
            .update(cx, |app, cx| {
              let Some(turn) = app.turns.get(i) else {
                return div().into_any_element();
              };
              column()
                .w_full()
                .items_center()
                .child(app.turn_view(i, turn, window, cx))
                .when(i + 1 == app.turns.len(), |d| {
                  d.pb(ui_size(44.))
                    .when(app.state["waiting"].is_object(), |d| d.child(app.waiting_view(cx)))
                })
                .into_any_element()
            })
            .unwrap_or_else(|_| div().into_any_element())
        })
        .flex_1()
        .min_h_0()
        .w_full(),
      );
      if self.turns.is_empty() && self.state["waiting"].is_object() {
        body = body.child(self.waiting_view(cx));
      }
      if let Some(rail) = self.message_rail(cx) {
        body = body.child(rail);
      }
      if !self.following && !self.turns.is_empty() {
        body = body.child(
          self
            .tool("latest", "ArrowDown", cmd("scrollBottom"), cx)
            .rounded_full()
            .size(ui_size(32.))
            .absolute()
            .bottom(ui_size(14.))
            .shadow(shadow(c.dark))
            .bg(c.raised),
        );
      }
      if self.find.open {
        body = body.child(self.find_bar(cx));
      }
      page = page.child(body);
    }
    if !chat["readOnly"].flag() {
      page = page.relative().child(self.composer(cx));
      if self.ui()["outputsOpen"].flag() {
        page = page.child(self.outputs_view(cx));
      }
    }
    page
  }
}
