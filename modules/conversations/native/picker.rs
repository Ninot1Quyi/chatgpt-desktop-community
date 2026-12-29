use super::*;
use std::{
  cell::Cell,
  rc::Rc,
  time::{Duration, Instant},
};

const MENU: f32 = 224.;
const TRACK: f32 = MENU - 24.;
const PICKER_EASE: [f32; 4] = [0.23, 1., 0.32, 1.];
const OPEN_WIDTH: f32 = 225.15625;
type Anchor = Rc<Cell<Bounds<Pixels>>>;

#[derive(Default)]
struct ChipWidth {
  current: f32,
  from: f32,
  target: f32,
  started: Option<Instant>,
}

impl ChipWidth {
  fn update(&mut self, target: f32, now: Instant, motion: bool) {
    if self.target != target {
      self.started = (motion && self.current > 0.).then_some(now);
      self.from = self.current;
      self.target = target;
    }
    if motion && let Some(started) = self.started {
      let t = now.duration_since(started).as_secs_f32() / 0.32;
      if t < 1. {
        self.current = self.from + (self.target - self.from) * cubic_bezier(t, PICKER_EASE);
        return;
      }
    }
    self.current = target;
    self.started = None;
  }
}

#[derive(Default)]
pub struct Picker {
  chip: Anchor,
  width: ChipWidth,
  project: Anchor,
  permissions: Anchor,
  track: Anchor,
  pub dragging: bool,
  advanced: bool,
  from: f32,
  start: Option<Instant>,
  fly: Option<&'static str>,
  over_parent: bool,
  over_fly: bool,
  leave: Option<Task<()>>,
}

fn anchor(bounds: &Anchor) -> impl IntoElement + use<> {
  let bounds = bounds.clone();
  canvas(|_, _, _| (), move |rect, _, _, _| bounds.set(rect)).absolute().inset_0()
}

fn short_name(raw: &str) -> String {
  let normalized = if raw.get(..3).is_some_and(|s| s.eq_ignore_ascii_case("gpt")) {
    raw[3..].trim_start_matches(['-', ' '])
  } else {
    raw
  };
  normalized.replace('-', " ")
}
fn effort_label(value: &str) -> &str {
  match value {
    "none" => "None",
    "minimal" => "Minimal",
    "low" => "Light",
    "medium" => "Medium",
    "high" => "High",
    "xhigh" => "Extra High",
    "max" => "Max",
    "ultra" => "Ultra",
    v => v,
  }
}
fn slider_value(frac: f32, len: usize) -> usize {
  ((frac.clamp(0., 1.) * len.saturating_sub(1) as f32).round() as usize).saturating_sub(1)
}

impl Picker {
  pub fn project_anchor(&self) -> impl IntoElement + use<> {
    anchor(&self.project)
  }
  pub fn project_origin(&self, fallback: Point<Pixels>) -> Point<Pixels> {
    let r = self.project.get();
    if r.size.width > px(0.) { r.origin } else { fallback }
  }
  pub fn permission_anchor(&self) -> impl IntoElement + use<> {
    anchor(&self.permissions)
  }
  pub fn reset(&mut self) {
    // The view toggle belongs to the model button. It survives menu closes.
    self.start = None;
    self.dragging = false;
    self.fly = None;
    self.over_parent = false;
    self.over_fly = false;
    self.leave = None;
  }
  fn progress(&self, win: &Window) -> f32 {
    let target = if self.advanced { 1. } else { 0. };
    let Some(start) = self.start else {
      return target;
    };
    let time = (start.elapsed().as_secs_f32() / 0.3).min(1.);
    if time >= 1. {
      return target;
    }
    win.request_animation_frame();
    // Match the menu's cubic-bezier(.23, 1, .32, 1) opening and collapse.
    let t = cubic_bezier(time, PICKER_EASE);
    self.from + (target - self.from) * t
  }
}

impl Desktop {
  pub fn reduce_motion(&self, cx: &App) -> bool {
    match self.state["preferences"]["appearance.reduceMotion"].text() {
      "on" => true,
      "off" => false,
      _ => cx.reduce_motion(),
    }
  }
  fn selected_model(&self) -> &Value {
    self.state["models"].list().iter().find(|m| m["model"] == self.state["model"]).unwrap_or(&Value::Null)
  }
  fn selected_effort(&self) -> &str {
    self.state["effort"].as_str().unwrap_or(self.selected_model()["defaultReasoningEffort"].text())
  }
  fn display_model(&self) -> String {
    let name =
      short_name(self.selected_model()["displayName"].as_str().unwrap_or(self.state["model"].text()));
    if name.is_empty() {
      return self.t("Model");
    }
    if self.state["runtime"] == "claude" { name.trim_start_matches("Claude ").to_owned() } else { name }
  }
  fn power_levels(&self) -> Vec<&str> {
    self.selected_model()["supportedReasoningEfforts"]
      .list()
      .iter()
      .filter_map(|v| v["reasoningEffort"].as_str())
      .filter(|&v| v != "ultra")
      .collect()
  }
  pub fn drag_effort(&self, x: Pixels) {
    if !self.popup.as_ref().is_some_and(|p| p.name == "model") {
      return;
    }
    let rect = self.compose.picker.track.get();
    let levels = self.power_levels();
    if levels.len() < 2 || rect.size.width <= px(0.) {
      return;
    }
    let pos = f32::from(x - rect.origin.x) / f32::from(rect.size.width);
    let selected = levels[slider_value(pos, levels.len())];
    if self.selected_effort() != selected {
      self.act("setEffort", json!([selected]));
    }
  }
  pub fn picker_key(&mut self, key: &Keystroke) -> bool {
    if !self.popup.as_ref().is_some_and(|p| p.name == "model") || key.modifiers.modified() {
      return false;
    }
    if self.compose.picker.advanced {
      return false;
    }
    let step = match key.key.as_str() {
      "left" => -1,
      "right" => 1,
      _ => return false,
    };
    let levels = self.power_levels();
    let i = levels.iter().position(|v| *v == self.selected_effort()).unwrap_or_default();
    if let Some(level) = levels.get(i.saturating_add_signed(step)) {
      self.act("setEffort", json!([level]));
    }
    true
  }
  fn chip_name(&self) -> String {
    let provider = agent_name(self.state["runtime"].text()).trim_end_matches(" Code");
    format!("{provider} · {}", self.display_model())
  }

  pub fn sync_model_button(&mut self, window: &Window, cx: &App) {
    let scale = self.ui_scale();
    let open = self.popup.as_ref().is_some_and(|p| p.name == "model");
    let target = if open {
      OPEN_WIDTH
    } else {
      let mut style = window.text_style();
      style.font_family = self.ui_font().into();
      let measure = |s: String| {
        let run = style.to_run(s.len());
        let w = window.text_system().shape_line(s.into(), px(13. * scale), &[run], None).width;
        f32::from(w).ceil() / scale
      };
      let effort = effort_label(self.selected_effort());
      // Padding, border, chevron and gap follow the closed composer chip.
      40.
        + measure(self.chip_name())
        + if effort.is_empty() { 0. } else { 4. + measure(effort.to_owned()) }
    };
    let motion = self.ready() && !self.reduce_motion(cx);
    let picker = &mut self.compose.picker;
    picker.width.update(target, Instant::now(), motion);
    if picker.width.started.is_some() {
      window.request_animation_frame();
    }
  }

  fn model_hover(&mut self, kind: &'static str, parent: bool, inside: bool, cx: &mut Cx) {
    let p = &mut self.compose.picker;
    if !p.advanced {
      return;
    }
    if inside && parent && p.fly != Some(kind) {
      p.fly = Some(kind);
      p.over_fly = false;
      cx.notify();
    }
    if p.fly != Some(kind) {
      return;
    }
    if parent {
      p.over_parent = inside;
    } else {
      p.over_fly = inside;
    }
    p.leave = (!p.over_parent && !p.over_fly).then(|| {
      cx.spawn(async move |this, cx| {
        cx.background_executor().timer(Duration::from_millis(150)).await;
        let _ = this.update(cx, |app, cx| {
          let p = &mut app.compose.picker;
          if p.fly == Some(kind) && !p.over_parent && !p.over_fly {
            p.fly = None;
            cx.notify();
          }
        });
      })
    });
  }

  pub(super) fn model_chip(&self, cx: &Cx) -> Button {
    let c = self.colors;
    let active = self.popup.as_ref().is_some_and(|p| p.name == "model");
    let effort = effort_label(self.selected_effort());
    let hint = self.t("Model, effort, and speed");
    self
      .control("model", menu("model"), cx)
      .min_w_0()
      .flex_shrink(1.)
      .gap(ui_size(4.))
      .pl(ui_size(9.))
      .pr(ui_size(13.))
      .w(ui_size(self.compose.picker.width.current))
      .rounded_full()
      .relative()
      .hover(move |s| s.bg(c.row))
      .when(active, |s| s.bg(c.row))
      .when(!active, |s| {
        s.tooltip(move |win, cx| gpui_component::tooltip::Tooltip::new(hint.clone()).build(win, cx))
      })
      .child(anchor(&self.compose.picker.chip))
      .child(label(self.chip_name()))
      .when(!effort.is_empty(), |s| s.child(div().text_color(c.muted).child(effort.to_owned())))
      .child(icon("IconComposerChevronDown", 14.).text_color(c.muted))
  }
  fn picker_overlay(&self, cx: &Cx) -> Stateful<Div> {
    div().id("picker").absolute().inset_0().occlude().on_mouse_down(
      MouseButton::Left,
      cx.listener(|app, _, _, cx| {
        app.popup = None;
        app.compose.picker.reset();
        cx.stop_propagation();
        cx.notify();
      }),
    )
  }
  fn picker_card(&self, id: &'static str, width: f32, x: f32, y: f32) -> Stateful<Div> {
    let c = self.colors;
    column()
      .id(id)
      .absolute()
      .top(px(y))
      .left(px(x))
      .w(px(width))
      .rounded(ui_size(15.))
      .p(ui_size(4.))
      .bg(c.raised)
      .text_size(ui_size(13.))
      .shadow(shadow(c.dark))
      .occlude()
      .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
  }
  pub fn permission_menu(&self, win: &Window, cx: &Cx) -> Stateful<Div> {
    let c = self.colors;
    let w = (f32::from(win.viewport_size().width) - 16.).min(400. * self.ui_scale());
    let rect = self.compose.picker.permissions.get();
    let x = f32::from(rect.left()).clamp(8., (f32::from(win.viewport_size().width) - w - 8.).max(8.));
    let bottom = (f32::from(win.viewport_size().height - rect.top()) + 1.).max(8.);
    let mut menu = self
      .picker_card("permission-list", w, x, 0.)
      .top_auto()
      .bottom(px(bottom))
      .max_h(px((f32::from(rect.top()) - 16.).max(120.)))
      .overflow_y_scroll()
      .child(
        row()
          .px(ui_size(12.))
          .pt(ui_size(6.))
          .pb(ui_size(4.))
          .text_size(ui_size(12.))
          .text_color(c.muted)
          .child(label(self.t("How should ChatGPT actions be approved?")).flex_1())
          .child(
            self
              .button(
                "permission-help",
                run("api", json!(["openExternal", "https://developers.openai.com/codex/"])),
                cx,
              )
              .h(ui_size(20.))
              .px_0()
              .underline()
              .child(self.t("Learn more")),
          ),
      );
    for (id, glyph, help) in [
      ("ask", "Hand", "Always ask to edit external files and use the internet"),
      ("approve", "IconShield", "Only ask for actions detected as potentially unsafe"),
      ("full", "ShieldAlert", "Unrestricted access to the internet and any file on your computer"),
      ("custom", "IconGear", "Uses permissions defined in config.toml"),
    ] {
      let warn = id == "full";
      menu = menu.child(
        self
          .button(id, run("setPermission", json!([id])), cx)
          .justify_start()
          .items_start()
          .w_full()
          .h_auto()
          .px(ui_size(12.))
          .py(ui_size(8.))
          .gap(ui_size(10.))
          .child(div().pt(ui_size(2.)).child(icon(glyph, 14.).text_color(if warn {
            c.warning
          } else {
            c.muted
          })))
          .child(
            column()
              .flex_1()
              .min_w_0()
              .child(div().when(warn, |d| d.text_color(c.warning)).child(self.t(permission_label(id))))
              .child(
                div()
                  .text_size(ui_size(12.))
                  .line_height(ui_size(16.))
                  .text_color(c.muted)
                  .child(self.t(help)),
              ),
          )
          .when(self.state["permission"] == id, |s| s.child(icon("Check", 14.).text_color(c.accent))),
      );
    }
    self.picker_overlay(cx).child(menu)
  }
  pub fn model_menu(&self, win: &Window, cx: &Cx) -> Stateful<Div> {
    let c = self.colors;
    let picker = &self.compose.picker;
    let rect = picker.chip.get();
    let progress = picker.progress(win);
    let scale = self.ui_scale();
    let h = (84. + 50. * progress) * scale;
    let vw = f32::from(win.viewport_size().width);
    let vh = f32::from(win.viewport_size().height);
    let width = (MENU * scale).min(vw - 16.);
    let x = (f32::from(rect.right()) - width - 0.5).clamp(8., (vw - width - 8.).max(8.));
    let y = (f32::from(rect.top()) - h - 9. * scale).max(8.);
    let mut card = self.picker_card("model-picker", width, x, y).h(px(h)).overflow_hidden();
    let mut choices =
      column().absolute().left(ui_size(4.)).right(ui_size(4.)).top(ui_size(4. - 90. * (1. - progress)));
    for (kind, label_text, value) in [
      ("model", "Model", self.display_model()),
      (
        "effort",
        "Effort",
        if self.selected_effort().is_empty() {
          self.t("Default")
        } else {
          effort_label(self.selected_effort()).to_owned()
        },
      ),
      (
        "speed",
        "Speed",
        self.t(if self.state["serviceTier"] == "priority" { "Fast" } else { "Standard" }),
      ),
    ] {
      choices = choices.child(
        row()
          .id(kind)
          .w_full()
          .h(ui_size(30.))
          .flex_none()
          .rounded(ui_size(8.))
          .px(ui_size(8.))
          .gap(ui_size(5.))
          .cursor_pointer()
          .hover(move |s| s.bg(c.hover))
          .when(picker.fly == Some(kind), |s| s.bg(c.hover))
          .on_hover(
            cx.listener(move |app, inside: &bool, _, cx| app.model_hover(kind, true, *inside, cx)),
          )
          .on_click(cx.listener(move |app, _, _, cx| {
            app.model_hover(kind, true, true, cx);
            cx.stop_propagation();
          }))
          .child(self.t(label_text))
          .child(space())
          .child(
            label(if kind == "effort" { self.t(&value) } else { value })
              .text_color(c.muted)
              .max_w(ui_size(118.)),
          )
          .child(icon("IconComposerChevronRight", 12.).text_color(c.muted)),
      );
    }
    if progress > 0. {
      card = card.child(choices);
    }
    if picker.advanced {
      card = card.child(
        div()
          .absolute()
          .left(ui_size(12.))
          .right(ui_size(12.))
          .top(ui_size(94.))
          .h(ui_size(1.))
          .bg(c.light),
      );
    }
    let advanced = row()
      .id("advanced")
      .absolute()
      .left(ui_size(4.))
      .top(ui_size(3.71 + 94. * progress))
      .px(ui_size(8.))
      .gap(ui_size(4.))
      .h(ui_size(32.))
      .rounded(ui_size(8.))
      .cursor_pointer()
      .hover(move |s| s.bg(c.hover))
      .text_color(c.muted)
      .child(self.t("Advanced"))
      .child(icon(if picker.advanced { "ChevronUp" } else { "IconComposerChevronRight" }, 12.))
      .on_click(cx.listener(|app, _, w, cx| {
        let reduced = app.reduce_motion(cx);
        let picker = &mut app.compose.picker;
        picker.from = picker.progress(w);
        picker.start = (!reduced).then(Instant::now);
        picker.advanced = !picker.advanced;
        picker.fly = None;
        picker.over_parent = false;
        picker.over_fly = false;
        picker.leave = None;
        picker.dragging = false;
        cx.stop_propagation();
        cx.notify();
      }));
    card = card.child(advanced);
    if !picker.advanced {
      card = card.child(
        div()
          .absolute()
          .right(ui_size(12.))
          .top(ui_size(11.7))
          .text_color(c.muted)
          .child(icon("IconModelPower", 16.)),
      );
      if let Some(track) = self.effort_track(cx) {
        card = card.child(track);
      }
    }
    let card = if self.reduce_motion(cx) {
      card.into_any_element()
    } else {
      let open = Animation::new(Duration::from_millis(350))
        .with_easing(|t| cubic_bezier(((350. * t - 30.) / 320.).clamp(0., 1.), PICKER_EASE));
      card
        .with_animation("model-menu-in", open, move |card, t| {
          let inset = (1. - t) * 0.02;
          card
            .opacity(t)
            .top(px(y + h * inset))
            .left(px(x + width * inset))
            .w(px(width * (1. - inset)))
            .h(px(h * (1. - inset)))
        })
        .into_any_element()
    };
    let mut layer = self.picker_overlay(cx).child(card);
    if let Some(kind) = picker.fly.filter(|_| picker.advanced) {
      let (fly_width, dy): (f32, f32) = match kind {
        "effort" => (204., 30.),
        "speed" => (233., 60.),
        _ => (320., 0.),
      };
      let fly_width = (fly_width * scale).min(vw - 16.);
      let left =
        if x + width + fly_width + 9. <= vw { x + width + 1. } else { (x - fly_width - 1.).max(8.) };
      let max = (vh - 16.).min(420. * scale);
      let (fly, estimated) = self.model_flyout(kind, fly_width, left, max, cx);
      let y = (y + dy * scale).clamp(8., (vh - (estimated * scale).min(max) - 8.).max(8.));
      layer = layer.child(fly.top(px(y)).on_hover(cx.listener(move |app, inside: &bool, _, cx| {
        app.model_hover(kind, false, *inside, cx);
      })));
    }
    layer
  }
  fn effort_track(&self, cx: &Cx) -> Option<Stateful<Div>> {
    let c = self.colors;
    let levels = self.power_levels();
    if levels.is_empty() {
      return None;
    }
    let selected = levels.iter().position(|&level| level == self.selected_effort()).unwrap_or_default();
    let power = (selected + 1).min(levels.len() - 1);
    let offset = |i: usize| 13. + i as f32 / (levels.len() - 1).max(1) as f32 * (TRACK - 26.);
    let pos = offset(power);
    let mut track = row()
      .id("effort-track")
      .absolute()
      .top(ui_size(41.7))
      .left(ui_size(12.))
      .w(ui_size(TRACK))
      .h(ui_size(28.))
      .cursor_pointer()
      .on_mouse_down(
        MouseButton::Left,
        cx.listener(|app, e: &MouseDownEvent, _, cx| {
          app.compose.picker.dragging = true;
          app.drag_effort(e.position.x);
          cx.stop_propagation();
        }),
      )
      .child(anchor(&self.compose.picker.track))
      .child(
        div()
          .h(ui_size(24.))
          .w_full()
          .bg(c.active)
          .rounded_full()
          .overflow_hidden()
          .child(div().h_full().w(ui_size(pos)).rounded_l_full().bg(rgb(0x0169cc))),
      );
    for i in 0..levels.len() {
      track = track.child(
        div()
          .absolute()
          .top(ui_size(12.))
          .left(ui_size(offset(i) - 2.))
          .size(ui_size(4.))
          .rounded_full()
          .bg(if i <= power { white().opacity(0.3) } else { c.fg.opacity(0.25) }),
      );
    }
    Some(
      track.child(
        div()
          .absolute()
          .left(ui_size(pos - 16.))
          .top(ui_size(-2.))
          .size(ui_size(32.))
          .rounded_full()
          .bg(white())
          .shadow(shadow(false)),
      ),
    )
  }
  fn model_flyout(&self, kind: &str, width: f32, x: f32, max: f32, cx: &Cx) -> (Stateful<Div>, f32) {
    let c = self.colors;
    let mut panel = self.picker_card("model-flyout", width, x, 0.).max_h(px(max)).overflow_y_scroll();
    let mut h = 8.;
    let option = |id: String, name: String, description: &str, checked: bool, action: Intent| {
      self
        .button(id, action, cx)
        .w_full()
        .h_auto()
        .min_h(ui_size(30.))
        .justify_start()
        .gap(ui_size(8.))
        .px(ui_size(8.))
        .py(ui_size(5.))
        .child(column().flex_1().min_w_0().child(label(name)).when(!description.is_empty(), |d| {
          d.child(
            div()
              .text_size(ui_size(12.))
              .line_height(ui_size(16.))
              .text_color(c.muted)
              .child(self.t(description)),
          )
        }))
        .when(checked, |r| r.child(icon("Check", 14.).text_color(c.accent)))
    };
    let s = &self.state;
    if kind == "model" {
      let mut count = 0;
      for id in ["codex", "claude", "kimi", "antigravity"] {
        if (!s["canSwitchAgent"].flag() && s["runtime"] != id)
          || !s["connected"].list().iter().any(|k| k == id)
        {
          continue;
        }
        let available = s["runtimeCatalog"][id]["available"] != false;
        let models = s["modelsByRuntime"][id].list().iter().filter(|v| available && !v["hidden"].flag());
        let empty = models.clone().next().is_none();
        panel = panel.child(
          row()
            .px(ui_size(8.))
            .h(ui_size(28.))
            .flex_none()
            .text_size(ui_size(11.))
            .text_color(c.muted)
            .child(agent_name(id).to_uppercase())
            .child(space())
            .when(empty, |row| {
              row.child(
                self
                  .button(
                    format!("refresh-{id}"),
                    run(
                      if id == "codex" { "refreshCodexModels" } else { "refreshRuntimeCatalog" },
                      json!([]),
                    ),
                    cx,
                  )
                  .h(ui_size(24.))
                  .text_size(ui_size(13.))
                  .child(self.t("Retry")),
              )
            }),
        );
        h += 28.;
        count += 1;
        for model in models {
          let value = &model["model"];
          let name = short_name(model["displayName"].as_str().unwrap_or(value.text()));
          panel = panel.child(option(
            format!("{id}:{}", value.text()),
            name,
            "",
            s["runtime"] == id && s["model"] == *value,
            run("setModel", json!([value, id])),
          ));
          h += 30.;
        }
      }
      if count == 0 {
        panel = panel.child(self.t("Unavailable"));
        h += 30.;
      }
    } else {
      panel = panel.child(
        div().text_color(c.muted).px(ui_size(8.)).py(ui_size(4.)).child(self.t(if kind == "speed" {
          "Speed"
        } else {
          "Effort"
        })),
      );
      h += 28.;
      let model = self.selected_model();
      if kind == "effort" {
        for effort in model["supportedReasoningEfforts"].list() {
          let id = effort["reasoningEffort"].text();
          let desc = if id == "ultra" { "Consumes usage limits faster" } else { "" };
          panel = panel.child(option(
            id.to_owned(),
            self.t(effort_label(id)),
            desc,
            self.selected_effort() == id,
            run("setEffort", json!([id])),
          ));
          h += if desc.is_empty() { 30. } else { 46. };
        }
      } else {
        let fast = s["serviceTier"] == "priority";
        panel = panel.child(option(
          "standard".into(),
          self.t("Standard"),
          "Default speed",
          !fast,
          run("setServiceTier", json!([null])),
        ));
        h += 46.;
        if model["serviceTiers"].list().iter().any(|v| v["id"] == "priority")
          || model["additionalSpeedTiers"].list().iter().any(|v| v == "fast")
        {
          panel = panel.child(option(
            "fast".into(),
            self.t("Fast"),
            "1.5x speed, more usage",
            fast,
            run("setServiceTier", json!(["priority"])),
          ));
          h += 46.;
        }
      }
    }
    (panel, h)
  }
}

#[cfg(test)]
mod tests {
  use super::{ChipWidth, Duration, Instant, OPEN_WIDTH, Picker, effort_label, short_name, slider_value};
  #[test]
  fn model_button_can_reverse_and_advanced_survives_reopen() {
    let mut width = ChipWidth::default();
    let start = Instant::now();
    width.update(144., start, true);
    width.update(OPEN_WIDTH, start, true);
    assert_eq!(width.current, 144.);
    let now = start + Duration::from_millis(90);
    width.update(OPEN_WIDTH, now, true);
    let mid = width.current;
    assert!(mid > 144. && mid < OPEN_WIDTH);
    width.update(170., now, true);
    assert_eq!(mid, width.current);
    width.update(170., now + Duration::from_millis(325), true);
    assert_eq!(width.current, 170.);
    width.update(OPEN_WIDTH, now, false);
    assert_eq!(width.current, OPEN_WIDTH);
    let mut picker = Picker { advanced: true, fly: Some("model"), ..Default::default() };
    picker.reset();
    assert!(picker.advanced && picker.fly.is_none());
  }
  #[test]
  fn composer_uses_original_model_names_and_power_steps() {
    assert_eq!(short_name("GPT-5.6-Sol"), "5.6 Sol");
    assert_eq!(effort_label("low"), "Light");
    assert_eq!(effort_label("xhigh"), "Extra High");
    assert_eq!(slider_value(0., 4), 0);
    assert_eq!(slider_value(0.6, 4), 1);
    assert_eq!(slider_value(1., 4), 2);
    assert_eq!(slider_value(1., 1), 0);
  }
}
