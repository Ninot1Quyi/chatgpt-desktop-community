use super::*;
use std::{cell::Cell, time::Instant};

#[derive(IntoElement)]
pub(crate) struct Toggle {
  key: SharedString,
  button: Button,
  active: bool,
  track: Hsla,
  accent: Hsla,
  reduced: bool,
}

#[derive(Clone, Copy)]
struct Slide {
  start: f32,
  target: f32,
  since: Instant,
}

impl Slide {
  fn at(self, now: Instant) -> f32 {
    let t = (now.duration_since(self.since).as_secs_f32() / 0.15).min(1.);
    if t == 1. || self.start == self.target {
      return self.target;
    }
    self.start + (self.target - self.start) * cubic_bezier(t, [0.4, 0., 0.2, 1.])
  }
}

impl RenderOnce for Toggle {
  fn render(self, window: &mut Window, cx: &mut App) -> impl IntoElement {
    let target = if self.active { 1. } else { 0. };
    let now = Instant::now();
    // A newly mounted switch is already settled. Only state changes animate.
    let settled = Slide { start: target, target, since: now };
    let state = window.use_keyed_state(self.key, cx, |_, _| Cell::new(settled));
    let state = state.read(cx);
    let previous = state.get();
    if self.reduced {
      state.set(settled);
    } else if target != previous.target {
      state.set(Slide { start: previous.at(now), target, since: now });
    }
    let progress = state.get().at(now);
    if progress != target {
      window.request_animation_frame();
    }
    self
      .button
      .relative()
      .w(ui_size(36.))
      .h(ui_size(20.))
      .px_0()
      .rounded_full()
      .bg(self.track)
      .child(div().absolute().inset_0().rounded_full().bg(self.accent.opacity(progress)))
      .child(
        div()
          .absolute()
          .left(ui_size(2. + progress * 16.))
          .top(ui_size(2.))
          .rounded_full()
          .bg(white())
          .shadow_sm()
          .size(ui_size(16.)),
      )
  }
}

pub(super) struct SettingsCard {
  heading: Option<Div>,
  body: Div,
  divider: Option<Hsla>,
  populated: bool,
}

impl SettingsCard {
  pub(super) fn inline(body: Div) -> Self {
    Self { heading: None, body, divider: None, populated: false }
  }

  pub(super) fn child(mut self, row: impl IntoElement) -> Self {
    if self.populated
      && let Some(border) = self.divider
    {
      self.body = self.body.child(div().flex_none().h(px(1.)).bg(border));
    }
    self.body = self.body.child(row);
    self.populated = true;
    self
  }
}

impl IntoElement for SettingsCard {
  type Element = Div;

  fn into_element(self) -> Div {
    if let Some(heading) = self.heading {
      column().flex_none().child(heading).child(self.body)
    } else {
      self.body
    }
  }
}

impl Desktop {
  pub(super) fn tile(&self, title: &str, desc: &str, control: impl IntoElement) -> Div {
    let c = self.colors;
    row()
      .flex_none()
      .py(ui_size(14.))
      .px(ui_size(16.))
      .gap(ui_size(24.))
      .line_height(ui_size(19.5))
      .child(column().min_w_0().flex_1().gap(ui_size(2.)).child(self.t(title)).when(
        !desc.is_empty(),
        |d| {
          d.child(
            div()
              .text_color(c.muted)
              .text_size(ui_size(12.))
              .line_height(ui_size(20.))
              .line_clamp(2)
              .child(self.t(desc)),
          )
        },
      ))
      .child(div().flex_none().child(control))
  }
  pub(super) fn card(&self, name: &str) -> SettingsCard {
    SettingsCard {
      heading: (!name.is_empty()).then(|| {
        div()
          .px(ui_size(4.))
          .mb(ui_size(8.))
          .text_size(ui_size(13.))
          .line_height(ui_size(19.5))
          .text_color(self.colors.sub)
          .font_weight(FontWeight::MEDIUM)
          .child(self.t(name))
      }),
      body: column()
        .rounded(ui_size(16.))
        .border_1()
        .border_color(self.colors.light)
        .bg(self.colors.under)
        .overflow_hidden()
        .flex_none(),
      divider: Some(self.colors.light),
      populated: false,
    }
  }
  pub fn toggle(&self, id: impl Into<SharedString>, on: bool, action: Intent, cx: &Cx) -> Toggle {
    let id = id.into();
    Toggle {
      key: format!("toggle-motion-{id}").into(),
      button: self.control(id, action, cx),
      active: on,
      track: self.colors.active,
      accent: self.colors.accent,
      reduced: self.reduce_motion(cx),
    }
  }
  pub(super) fn settings_button(
    &self,
    id: impl Into<SharedString>,
    title: &str,
    action: Intent,
    cx: &Cx,
  ) -> Button {
    let disabled = matches!(action, Intent::Disabled);
    self
      .button(id, action, cx)
      .h(ui_size(33.5))
      .px(ui_size(12.))
      .text_size(ui_size(13.))
      .border_1()
      .border_color(self.colors.border)
      .when(disabled, |s| s.opacity(0.5).cursor_default())
      .child(self.t(title))
  }
  pub(super) fn choice(&self, id: &'static str, text: &str, action: Intent, cx: &Cx) -> Button {
    self
      .button(id, action, cx)
      .bg(self.colors.surface)
      .border_1()
      .border_color(self.colors.light)
      .px(ui_size(10.))
      .gap(ui_size(6.))
      .text_size(ui_size(12.))
      .text_color(self.colors.sub)
      .child(self.t(text))
      .child(icon("IconChevronDown", 12.).text_color(self.colors.muted))
  }
  pub fn settings_content(&self, cx: &Cx) -> Div {
    let c = self.colors;
    let s = &self.state;
    let mut page = column().gap(ui_size(24.)).text_size(ui_size(13.));
    match self.section.as_str() {
      "general" => {
        let mut permissions = self.card("Permissions");
        for (id, name, desc) in [
          (
            "ask",
            "Default permissions",
            "ChatGPT can read and edit files in its workspace, and asks for approval before running commands or accessing anything outside the workspace.",
          ),
          (
            "approve",
            "Auto-review",
            "ChatGPT automatically reviews requests for additional access and approves low-risk ones for you. Auto-review can make mistakes. Learn more about elevated risks.",
          ),
          (
            "full",
            "Full access",
            "ChatGPT gets unrestricted access to read, edit, and run commands without asking first. This significantly increases the risk of unintended changes or data loss.",
          ),
        ] {
          permissions = permissions.child(self.tile(
            name,
            desc,
            self.toggle(id, s["permission"] == id, run("setPermission", json!([id])), cx),
          ));
        }
        let right = self.ui()["terminalLocation"] == "right";
        let fast = !s["serviceTier"].is_null();
        page = page.child(permissions).child(
          self
            .card("General")
            .child(self.tile(
              "Language",
              "Language for the app UI",
              self.choice(
                "language",
                if self.zh { "简体中文" } else { "English (United States)" },
                menu("language"),
                cx,
              ),
            ))
            .child(self.tile(
              "Bottom panel",
              "Show the terminal below the chat",
              self.toggle("toggle-bottom", self.ui()["bottomOpen"].flag(), self.toggle_bottom(), cx),
            ))
            .child(self.tile(
              "Default terminal location",
              "Choose where the terminal shortcut and environment actions open terminal tabs",
              self.segmented(
                "terminalLocation",
                if right { "right" } else { "bottom" },
                &[("bottom", "Bottom"), ("right", "Right")],
                cx,
              ),
            ))
            .child(self.tile(
              "Prevent sleep while running",
              "Keep your computer awake while ChatGPT is running a task",
              self.toggle(
                "prevent-sleep",
                s["preferences"]["settings.preventSleep"].flag(),
                command(
                  "pref",
                  json!(["settings.preventSleep", !s["preferences"]["settings.preventSleep"].flag()]),
                ),
                cx,
              ),
            ))
            .child(self.tile(
              "Speed",
              "Choose how quickly ChatGPT runs across chats, subagents, and compaction",
              self.choice("speed", if fast { "Fast" } else { "Standard" }, menu("speed"), cx),
            )),
        );
        page = page.child(self.update_controls(cx));
      }
      "appearance" => return self.appearance_view(cx),
      "profile" => return self.profile_section(cx),
      "account" => return self.account_section(cx),
      "configuration" => return self.configuration(cx),
      "personalization" => {
        page = page.child(
          self.card("Custom instructions").child(
            column()
              .px(ui_size(16.))
              .pt(ui_size(22.))
              .pb(ui_size(14.))
              .gap(ui_size(14.))
              .child(
                Textarea::new(&self.panels.instructions)
                  .h(ui_size(112.))
                  .rounded(ui_size(8.))
                  .bg(c.surface),
              )
              .child(row().justify_end().child(self.settings_button(
                "save-instructions",
                "Save",
                cmd("save-instructions"),
                cx,
              ))),
          ),
        );
      }
      "voice" => {
        let mic = self.microphone_name();
        page = page.child(
          self
            .card("GPT Live")
            .child(
              self.tile(
                "Microphone",
                "",
                self
                  .choice(
                    "microphone",
                    if mic == "default" { "System default" } else { mic },
                    menu("microphones"),
                    cx,
                  )
                  .max_w(ui_size(340.))
                  .overflow_hidden(),
              ),
            )
            .child(self.tile(
              "Response voice",
              "Saved preference for realtime audio sessions",
              self.choice(
                "voice",
                &crate::conversations::Voice::label(self.selected_voice()),
                menu("voices"),
                cx,
              ),
            )),
        );
      }
      "shortcuts" => return self.shortcut_settings(cx),
      "usage" => return self.billing_section(cx),
      "hooks" => return self.hooks_section(cx),
      "connections" => return self.connections_section(cx),
      "plugins" => return self.plugins_section(cx),
      _ => {}
    }
    page
  }
}
