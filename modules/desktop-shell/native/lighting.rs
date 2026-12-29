//! Compositor for the two clipped strips in shared/agent-light.css.
//! All token values come from the shipped styles, including reduced-motion
//! timing. Only the optical pass translates. The document never slides.
use crate::ui::{Colors, Data};
use gpui::{prelude::*, *};
use image::{Frame, RgbaImage};
use serde_json::Value;
use std::{
  collections::HashMap,
  sync::{Arc, LazyLock},
  time::Instant,
};
include!(concat!(env!("OUT_DIR"), "/lighting.rs"));

const AGENTS: [&str; 4] = ["codex", "claude", "kimi", "antigravity"];
type Weights = [f32; 4];
type Tint = [f32; 3];
type Texture = Arc<RenderImage>;

fn ease(time: f32) -> f32 {
  crate::ui::cubic_bezier(time, CURVE)
}
fn envelope(t: f32) -> f32 {
  if t <= PEAK { ease(t / PEAK) } else { 1. - ease((t - PEAK) / (1. - PEAK)) }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Default)]
struct Mode {
  agent: usize,
  matched: bool,
  dark: bool,
}

impl Mode {
  fn from(state: &Value) -> Self {
    let agent = AGENTS.iter().position(|&a| state["runtime"] == a).unwrap_or(0);
    Self { agent, matched: state["agentTheme"].is_string(), dark: state["dark"].flag() }
  }
  fn weights(self) -> Weights {
    std::array::from_fn(|i| if i == self.agent { 1. } else { 0. })
  }
}

struct Transition {
  to: Mode,
  colors: Weights,
  presence: Weights,
  changed: Option<Instant>,
  sweep: bool,
  rail: bool,
}
#[derive(Clone, Copy)]
pub struct Stage {
  colors: Weights,
  presence: Weights,
  progress: f32,
  sweep: f32,
  rail: bool,
}

impl Transition {
  fn new(to: Mode) -> Self {
    Self { to, colors: to.weights(), presence: to.weights(), changed: None, sweep: false, rail: false }
  }
  fn stage(&self, now: Instant) -> Stage {
    let t = self
      .changed
      .map_or(1., |at| (now.saturating_duration_since(at).as_secs_f32() * 1000. / FADE_MS).clamp(0., 1.));
    self.at(t)
  }
  fn at(&self, t: f32) -> Stage {
    let p = ease(t);
    let target = self.to.weights();
    let interpolate = |weights: Weights| std::array::from_fn(|i| weights[i] * (1. - p) + target[i] * p);
    Stage {
      colors: interpolate(self.colors),
      presence: interpolate(self.presence),
      progress: p,
      sweep: if self.sweep { AMPLITUDE * envelope(t) } else { 0. },
      rail: self.rail,
    }
  }
  fn switch(&mut self, next: Mode, now: Instant, motion: bool, rail: bool) {
    if !motion || self.to.dark != next.dark {
      *self = Self::new(next);
      return;
    }
    // The label can fade without matching the window colors. Opening a rail,
    // switching a preference or mounting a window never triggers a pass.
    if self.to.agent == next.agent {
      if self.to.matched != next.matched {
        *self = Self::new(next);
      }
      if !rail {
        self.rail = false;
      }
      return;
    }
    let before = self.stage(now);
    self.sweep = next.matched && self.to.matched;
    self.rail = rail && self.sweep;
    self.colors = if self.sweep { before.colors } else { next.weights() };
    self.presence = before.presence;
    self.changed = Some(now);
    self.to = next;
  }
}

impl Stage {
  pub fn mark(&self) -> (&'static str, f32) {
    let (id, value) = self.presence.iter().enumerate().max_by(|(_, a), (_, b)| a.total_cmp(b)).unwrap();
    (AGENTS[id], (value * 2. - 1.).max(0.))
  }
}

pub struct Lighting {
  #[cfg(all(feature = "visual-tests", debug_assertions))]
  pub sample_time: Option<Instant>,
  transition: Transition,
  stage: Stage,
  mounted: bool,
  was_open: bool,
  dimensions: (f32, f32, f32),
  scale: f32,
  textures: HashMap<(usize, usize), Texture>,
  rail_top: Option<(u32, Texture)>,
}

impl Default for Lighting {
  fn default() -> Self {
    let transition = Transition::new(Mode::default());
    let stage = transition.at(1.);
    Self {
      #[cfg(all(feature = "visual-tests", debug_assertions))]
      sample_time: None,
      transition,
      stage,
      mounted: false,
      was_open: false,
      dimensions: (0., 0., 0.),
      scale: 1.,
      textures: HashMap::new(),
      rail_top: None,
    }
  }
}

fn rgb8(color: u32) -> Tint {
  [(color >> 16) as f32, ((color >> 8) & 255) as f32, (color & 255) as f32]
}
fn mix(a: Tint, b: Tint, p: f32) -> Tint {
  let p = p.clamp(0., 1.);
  std::array::from_fn(|i| a[i] + (b[i] - a[i]) * p)
}
fn range(v: f32, start: f32, end: f32) -> f32 {
  ((v - start) / (end - start)).clamp(0., 1.)
}
fn diagonal(angle: f32, width: f32, height: f32) -> impl Fn(f32, f32) -> f32 {
  let (sx, cy) = angle.to_radians().sin_cos();
  let (dx, dy) = (width * sx, -height * cy);
  let denom = dx.abs() + dy.abs();
  move |x, y| 0.5 + ((x - 0.5) * dx + (y - 0.5) * dy) / denom
}

// Reproduce the CSS background stack in reverse paint order. These smooth
// fields are sampled once at a lower resolution. Crisp folds and tile grain
// are independent, full-resolution layers. Palette interpolation is affine
// in the stops so switching only needs texture opacity changes.
fn field(kind: usize, agent: usize, dark: bool, w: f32, h: f32, scale: f32) -> Texture {
  let [start, middle, end] =
    if kind == 2 { SHELL[dark as usize] } else { PALETTES[agent * 2 + dark as usize] }.map(rgb8);
  let paper = rgb8(if dark { DARK_PAPER } else { 0xffffff });
  let neutral = mix(paper, middle, 0.30);
  let base = diagonal([164., 115., 155.][kind], w, h);
  let veil = diagonal(110., w, h);
  let (cols, rows) = match kind {
    0 => (96, 256),
    1 => (384, 24),
    _ => (120, 80),
  };
  // Extend the edge by one texel so bilinear sampling never blends a
  // neighboring atlas entry into the boundary between the two strips.
  let data = RgbaImage::from_fn(cols + 2, rows + 2, |i, j| {
    let x = (i as f32 - 0.5) / cols as f32;
    let y = (j as f32 - 0.5) / rows as f32;
    let radial = |cx: f32, cy: f32, rx: f32, ry: f32, stop: f32| {
      1. - (((x - cx) / rx).powi(2) + ((y - cy) / ry).powi(2)).sqrt() / stop
    };
    let p = base(x, y);
    let mut color = match kind {
      0 => {
        let mut color = if p < 0.51 {
          mix(start, neutral, range(p, 0.08, 0.51))
        } else {
          mix(neutral, end, range(p, 0.51, 1.35))
        };
        color = mix(color, end, radial(1.04, 0.98, 1.35, 0.61, 0.90));
        color = mix(color, middle, radial(1., 0.26, 1.30, 0.44, 0.86));
        color = mix(color, paper, 0.48 * range(y, 0.78, 1.));
        let bar = TOOLBAR * scale / h;
        mix(color, start, 1. - range(y, bar, 0.32_f32.max(bar + 0.0001)))
      }
      1 => mix(mix(start, end, range(p, 0.28, 1.)), middle, radial(0.66, 1.80, 0.44, 4.30, 0.90)),
      _ => {
        if p < 0.52 {
          mix(start, middle, p / 0.52)
        } else {
          mix(middle, end, range(p, 0.52, 1.))
        }
      }
    };
    if kind != 2 {
      color = mix(color, paper, DEPTH * (1. - range(veil(x, y), 0.24, 1.33)));
    }
    image::Rgba([color[2].round() as u8, color[1].round() as u8, color[0].round() as u8, 255])
  });
  Arc::new(RenderImage::new([Frame::new(data)]))
}

fn paint_field(texture: Texture, w: f32, h: f32) -> Img {
  let pixels = texture.size(0);
  let x = w / (pixels.width.0 - 2) as f32;
  let y = h / (pixels.height.0 - 2) as f32;
  img(texture)
    .absolute()
    .left(px(-x))
    .top(px(-y))
    .w(px(w + 2. * x))
    .h(px(h + 2. * y))
    .object_fit(ObjectFit::Fill)
}

static GRAIN: LazyLock<Arc<Image>> = LazyLock::new(|| {
  Arc::new(Image::from_bytes(
    ImageFormat::Png,
    include_bytes!(concat!(env!("OUT_DIR"), "/grain.png")).to_vec(),
  ))
});
static GLASS: LazyLock<[Arc<Image>; 2]> = LazyLock::new(|| {
  [
    Arc::new(Image::from_bytes(
      ImageFormat::Png,
      include_bytes!(concat!(env!("OUT_DIR"), "/rail.png")).to_vec(),
    )),
    Arc::new(Image::from_bytes(
      ImageFormat::Png,
      include_bytes!(concat!(env!("OUT_DIR"), "/bar.png")).to_vec(),
    )),
  ]
});
static TOP: LazyLock<RgbaImage> = LazyLock::new(|| {
  let mut image = image::load_from_memory(include_bytes!(concat!(env!("OUT_DIR"), "/rail-top.png")))
    .unwrap()
    .to_rgba8();
  for pixel in image.pixels_mut() {
    pixel.0.swap(0, 2);
  }
  image
});

fn rail_opacity(y: f32, height: f32, scale: f32) -> f32 {
  let top = TOOLBAR * scale / height;
  range(y, top, RAIL_FADE_END.max(top + 0.0001))
}

fn mask_top(height: f32, scale: f32) -> Texture {
  let mut image = TOP.clone();
  let rows = image.height() as f32;
  for (index, row) in image.rows_mut().enumerate() {
    let y = (index as f32 + 0.5) * RAIL_FADE_END / rows;
    let alpha = rail_opacity(y, height, scale);
    if alpha >= 1. {
      break;
    }
    for pixel in row {
      pixel[3] = (pixel[3] as f32 * alpha).round() as u8;
    }
  }
  Arc::new(RenderImage::new([Frame::new(image)]))
}

impl Lighting {
  pub fn mark(&self) -> (&'static str, f32) {
    self.stage.mark()
  }

  pub fn sync(&mut self, state: &Value, window: &Window, cx: &App, ready: bool) {
    let next = Mode::from(state);
    let animate = match state["preferences"]["appearance.reduceMotion"].text() {
      "on" => false,
      "off" => true,
      _ => !cx.reduce_motion(),
    };
    let rail = (state["ui"]["sidebarOpen"].flag() || state["ui"]["sidebarPeek"].flag())
      && !state["ui"]["settingsOpen"].flag();
    let now = Instant::now();
    #[cfg(all(feature = "visual-tests", debug_assertions))]
    let now = self.sample_time.unwrap_or(now);
    if !self.mounted || !ready {
      self.transition = Transition::new(next);
    } else {
      self.transition.switch(next, now, animate, rail && self.was_open);
    }
    self.was_open = rail;
    self.mounted = ready;
    self.stage = self.transition.stage(now);
    if self.stage.progress < 1. {
      window.request_animation_frame();
    } else {
      self.transition.changed = None;
    }
  }

  pub fn apply(&self, colors: &mut Colors) {
    if !self.transition.to.matched {
      return;
    }
    let dark = colors.dark as usize;
    let mut tint = Rgba { r: 0., g: 0., b: 0., a: 1. };
    let mut soft = 0.;
    for (id, weight) in self.stage.colors.iter().copied().enumerate() {
      let target = if id == 0 { colors.accent.to_rgb() } else { rgb(ACCENTS[(id - 1) * 2 + dark]) };
      tint.r += target.r * weight;
      tint.g += target.g * weight;
      tint.b += target.b * weight;
      if id != 0 {
        soft += weight;
      }
    }
    let codex = colors.accent.to_rgb();
    colors.accent = tint.into();
    colors.accent_soft = colors.accent.opacity(if colors.dark { 0.16 - 0.04 * soft } else { 0.12 });
    if soft <= 0. {
      return;
    }
    // The Codex endpoints have no tint on bubbles or active rows. In a
    // crossfade only the other agents contribute a premultiplied accent.
    let amount = self.stage.colors[0];
    let wash = Rgba {
      r: (tint.r - codex.r * amount) / soft,
      g: (tint.g - codex.g * amount) / soft,
      b: (tint.b - codex.b * amount) / soft,
      a: 1.,
    };
    let blend = |base: Hsla| {
      let b = base.to_rgb();
      let alpha = b.a * (1. - 0.2 * soft);
      let a = alpha + 0.024 * soft;
      let mut color = b.blend(wash.opacity(0.024 * soft / a));
      color.a = a;
      Hsla::from(color)
    };
    colors.row = blend(colors.row);
    colors.bubble = blend(colors.bubble);
  }

  fn texture(&mut self, kind: usize, index: usize) -> Texture {
    let (width, height, rail) = self.dimensions;
    let (w, h) = match kind {
      0 => (rail, height),
      1 => (width, TOOLBAR * self.scale),
      _ => (width, height),
    };
    self
      .textures
      .entry((kind, index))
      .or_insert_with(|| field(kind, index / 2, index % 2 == 1, w, h, self.scale))
      .clone()
  }

  fn strip(&mut self, kind: usize, w: f32, h: f32, dpi: f32) -> Div {
    let dark = self.transition.to.dark;
    let mut layer = div().absolute().left_0().top_0().w(px(w)).h(px(h)).overflow_hidden();
    let mut weight = 0.;
    let weights =
      if kind == 0 && !self.stage.rail { self.transition.to.weights() } else { self.stage.colors };
    for (i, v) in weights.into_iter().enumerate() {
      if v <= 0.00001 {
        continue;
      }
      weight += v;
      let gradient = self.texture(kind, i * 2 + dark as usize);
      layer = layer.child(paint_field(gradient, w, h).opacity(v / weight));
    }
    let tile = (384. * self.scale * dpi).round() / dpi;
    let margin = tile / 384.;
    for x in 0..(w / tile).ceil() as usize {
      for y in 0..(h / tile).ceil() as usize {
        layer = layer.child(
          div()
            .absolute()
            .overflow_hidden()
            .left(px(x as f32 * tile))
            .top(px(y as f32 * tile))
            .size(px(tile))
            .child(
              img(GRAIN.clone())
                .absolute()
                .left(px(-margin))
                .top(px(-margin))
                .size(px(tile + 2. * margin)),
            ),
        );
      }
    }
    let folds = if dark { DARK_FOLDS } else { FOLDS[kind] };
    let (start, span) = if kind == 0 { (-0.1, 1.5) } else { (0.406, 0.81) };
    let split = if kind == 0 { (h * RAIL_FADE_END * dpi).round() / dpi } else { 0. };
    let glass = |movement: f32, opacity: f32| {
      let mut view = div()
        .absolute()
        .top_0()
        .left(relative(start + span * movement))
        .w(relative(span))
        .h_full()
        .opacity(opacity);
      if kind == 0
        && let Some((_, texture)) = &self.rail_top
      {
        view = view.child(
          img(texture.clone())
            .absolute()
            .top_0()
            .left_0()
            .w_full()
            .h(px(split))
            .object_fit(ObjectFit::Fill),
        );
      }
      view.child(
        img(GLASS[kind].clone())
          .absolute()
          .top(px(split))
          .left_0()
          .w_full()
          .h(px(h - split))
          .object_fit(ObjectFit::Fill),
      )
    };
    layer = layer.child(glass(0., folds));
    if self.stage.sweep > 0. && (kind == 1 || self.stage.rail) {
      layer = layer.child(glass(TRAVEL[kind] * (1. - self.stage.progress), folds * self.stage.sweep));
    }
    layer
  }

  pub fn background(
    &mut self,
    window: &mut Window,
    layout: crate::layout::Geometry,
    blurred: bool,
  ) -> (Div, Option<Div>) {
    let rail = layout.rail;
    let mut preview = None;
    let size = window.viewport_size();
    let (w, h) = (f32::from(size.width).max(1.), f32::from(size.height).max(1.));
    let (before_w, before_h, before_rail) = self.dimensions;
    let scale = f32::from(window.rem_size()) / 16.;
    if self.scale != scale
      || (before_w - w).abs() > 12.
      || (before_h - h).abs() > 12.
      || (before_rail - rail).abs() > 6.
    {
      for (_, tex) in self.textures.drain() {
        let _ = window.drop_image(tex);
      }
      self.dimensions = (w, h, rail.max(1.));
      self.scale = scale;
    }
    let mut backdrop = div().absolute().inset_0().overflow_hidden();
    if !blurred {
      let base = self.texture(2, self.transition.to.dark as usize);
      backdrop = backdrop.child(paint_field(base, w, h));
    }
    if self.transition.to.matched {
      let dpi = window.scale_factor();
      if rail > 0. {
        // Cache the small, size-dependent slice. Agent changes do not
        // rebuild it, and both the static and travelling folds share it.
        let key = (h / self.scale).round() as u32;
        if self.rail_top.as_ref().is_none_or(|&(old, _)| old != key) {
          if let Some((_, old)) = self.rail_top.take() {
            let _ = window.drop_image(old);
          }
          self.rail_top = Some((key, mask_top(h, self.scale)));
        }
        let light = self.strip(0, rail, h, dpi);
        if layout.sidebar == 0. {
          preview = Some(light);
        } else {
          let offset = -14. * self.scale * (1. - layout.left_enter) - rail * layout.left_close;
          backdrop = backdrop.child(
            light.left(px(offset)).opacity((0.4 + 0.6 * layout.left_enter) * (1. - layout.left_close)),
          );
        }
      }
      backdrop = backdrop.child(self.strip(1, w, TOOLBAR * self.scale, dpi));
    }
    (backdrop, preview)
  }
}

#[cfg(test)]
mod tests {
  use super::{AMPLITUDE, FADE_MS, Mode, PEAK, Transition, ease, envelope};
  use std::time::{Duration, Instant};
  #[test]
  fn codex_to_kimi_matches_the_original_rail_at_each_sample() {
    // getComputedStyle on .agent-light-rail > span::after at fixed
    // Web Animations currentTime values, 1280x820, 100% zoom, light mode.
    let start = Instant::now();
    let codex = Mode { matched: true, ..Default::default() };
    let mut transition = Transition::new(codex);
    transition.switch(Mode { agent: 2, ..codex }, start, true, true);
    for (ms, x, opacity) in [
      (80., -302.784, 0.126106),
      (160., -269.054, 0.406787),
      (240., -218.005, 0.609694),
      (268.8, -196.780, 0.627),
      (320., -157.281, 0.598488),
      (400., -96.5578, 0.453950),
      (480., -45.5087, 0.245433),
      (560., -11.7789, 0.0682091),
    ] {
      let stage = transition.stage(start + Duration::from_secs_f32(ms / 1000.));
      let offset = 449.375 * super::TRAVEL[0] * (1. - stage.progress);
      assert!((offset - x).abs() < 0.08, "x at {ms} ms = {offset}");
      assert!((super::FOLDS[0] * stage.sweep - opacity).abs() < 0.0001, "opacity at {ms} ms");
    }
    let mid = transition.stage(start + Duration::from_millis(320));
    for (stop, expected) in
      [[242., 244., 241.], [207., 206., 213.], [154., 194., 201.]].into_iter().enumerate()
    {
      let actual = super::mix(
        super::rgb8(super::PALETTES[0][stop]),
        super::rgb8(super::PALETTES[4][stop]),
        mid.colors[2],
      );
      for (value, channel) in actual.into_iter().zip(expected) {
        assert!((value - channel).abs() <= 0.501);
      }
    }
    assert_eq!(transition.stage(start + Duration::from_millis(640)).sweep, 0.);
  }
  #[test]
  fn presence_and_pass_follow_the_shared_keyframes() {
    let start = Instant::now();
    let codex = Mode { matched: true, ..Default::default() };
    let mut t = Transition::new(codex);
    assert_eq!(t.stage(start).sweep, 0.);
    t.switch(Mode { agent: 1, ..codex }, start, true, true);
    assert_eq!(t.at(0.).mark(), ("codex", 1.));
    assert!((t.at(PEAK).sweep - AMPLITUDE).abs() < 0.0001);
    assert!(t.at(0.5).mark().1 < 0.0001);
    assert_eq!(t.at(1.).mark(), ("claude", 1.));
    assert_eq!(envelope(1.), 0.);
    assert!((ease(0.375) + ease(0.625) - 1.).abs() < 0.0001);
    let interrupted = start + Duration::from_secs_f32(FADE_MS * 0.00027);
    let before = t.stage(interrupted);
    t.switch(Mode { agent: 2, ..codex }, interrupted, true, true);
    assert_eq!(t.stage(interrupted).colors, before.colors);
    assert_eq!(t.stage(interrupted).presence, before.presence);
    t.switch(Mode { agent: 3, ..codex }, interrupted, false, true);
    assert_eq!(t.stage(interrupted).mark(), ("antigravity", 1.));
    assert_eq!(t.at(PEAK).sweep, 0.);
  }
  #[test]
  fn rail_starts_below_the_toolbar_at_each_window_size_and_zoom() {
    for (height, scale) in [(600., 1.2), (840., 1.), (1280., 0.8)] {
      let top = super::TOOLBAR * scale;
      let alpha = |y: f32| super::rail_opacity(y / height, height, scale);
      assert_eq!(alpha(top), 0.);
      assert_eq!(alpha(top - 1.), 0.);
      assert!((alpha((top + height * 0.25) * 0.5) - 0.5).abs() < 0.0001);
      assert_eq!(alpha(height * 0.25), 1.);
      assert_eq!(alpha(height * 0.5), 1.);
    }
  }
  #[test]
  fn toggles_and_newly_mounted_rails_start_at_rest() {
    let start = Instant::now();
    let mut t = Transition::new(Mode::default());
    let matched = Mode { matched: true, ..Default::default() };
    t.switch(matched, start, true, true);
    assert_eq!(t.at(PEAK).sweep, 0.);
    t.switch(Mode { agent: 1, ..matched }, start, true, false);
    assert!(!t.at(PEAK).rail);
    assert!(t.at(PEAK).sweep > 0.);
    t.switch(Mode { agent: 1, ..matched }, start, true, true);
    assert!(!t.at(PEAK).rail);
  }
}
