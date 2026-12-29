use gpui::{prelude::*, *};
use serde_json::Value;
use std::{
  collections::HashMap,
  sync::{Arc, LazyLock},
};

static STRINGS: LazyLock<Value> = LazyLock::new(|| {
  serde_json::from_str(include_str!(concat!(env!("OUT_DIR"), "/strings.json"))).unwrap()
});
static ICONS: LazyLock<HashMap<String, String>> =
  LazyLock::new(|| serde_json::from_str(include_str!(concat!(env!("OUT_DIR"), "/icons.json"))).unwrap());

pub fn strings() -> &'static Value {
  &STRINGS
}

// Match the renderer's fixed 16px design grid. GPUI resolves rems against
// the current window. Pointer positions and measured bounds stay in pixels.
pub fn ui_size(design_pixels: f32) -> Rems {
  rems(design_pixels / 16.)
}

// CSS cubic-bezier defines x(t) and y(t). Solve x(t) before reading y(t).
pub fn cubic_bezier(time: f32, points: [f32; 4]) -> f32 {
  if time <= 0. || time >= 1. {
    return time.clamp(0., 1.);
  }
  let curve =
    |t: f32, a: f32, b: f32| 3. * (1. - t) * (1. - t) * t * a + 3. * (1. - t) * t * t * b + t * t * t;
  let (mut lo, mut hi) = (0., 1.);
  for _ in 0..17 {
    let mid = (lo + hi) * 0.5;
    if curve(mid, points[0], points[2]) < time {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  curve((lo + hi) * 0.5, points[1], points[3])
}

pub trait Data {
  fn text(&self) -> &str;
  fn list(&self) -> &[Value];
  fn flag(&self) -> bool;
  fn number(&self, fallback: f32) -> f32;
}
impl Data for Value {
  fn text(&self) -> &str {
    self.as_str().unwrap_or_default()
  }
  fn list(&self) -> &[Value] {
    self.as_array().map(Vec::as_slice).unwrap_or_default()
  }
  fn flag(&self) -> bool {
    self.as_bool().unwrap_or(false)
  }
  fn number(&self, fallback: f32) -> f32 {
    self.as_f64().map(|v| v as f32).unwrap_or(fallback)
  }
}

pub fn row() -> Div {
  div().flex().flex_row().items_center()
}
pub fn column() -> Div {
  div().flex().flex_col()
}
pub fn space() -> Div {
  div().flex_1().min_w_0()
}
pub fn label(text: impl Into<SharedString>) -> Div {
  div().min_w_0().truncate().child(text.into())
}
static KIMI: LazyLock<Arc<Image>> = LazyLock::new(|| {
  Arc::new(Image::from_bytes(
    ImageFormat::Png,
    include_bytes!(concat!(env!("OUT_DIR"), "/kimi-padded.png")).to_vec(),
  ))
});
static VSCODE: LazyLock<Arc<Image>> = LazyLock::new(|| {
  Arc::new(Image::from_bytes(
    ImageFormat::Png,
    include_bytes!("../../../renderer/src/assets/vscode.png").to_vec(),
  ))
});
static ANTIGRAVITY: LazyLock<Arc<Image>> = LazyLock::new(|| {
  Arc::new(Image::from_bytes(
    ImageFormat::Png,
    include_bytes!(concat!(env!("OUT_DIR"), "/antigravity.png")).to_vec(),
  ))
});

// GPUI masks draw only with an explicit tint. Resolve inheritance when the
// parent is laid out so that hover, disabled and dark-mode colors also apply.
#[derive(IntoElement)]
pub struct Glyph {
  name: String,
  size: f32,
  tint: Option<Hsla>,
  alpha: f32,
}
impl Glyph {
  pub fn text_color(mut self, color: impl Into<Hsla>) -> Self {
    self.tint = Some(color.into());
    self
  }
  pub fn opacity(mut self, alpha: f32) -> Self {
    self.alpha = alpha;
    self
  }
}
impl RenderOnce for Glyph {
  fn render(self, window: &mut Window, _: &mut App) -> impl IntoElement {
    if self.name == "IconKimi" && self.size > 32. {
      let tint = self.tint.unwrap_or_else(|| window.text_style().color);
      return div()
        .relative()
        .size(ui_size(self.size))
        .flex_none()
        .opacity(self.alpha)
        .child(icon("KimiBadge", self.size).text_color(tint))
        .child(div().absolute().inset_0().child(icon("KimiDot", self.size).text_color(rgb(0x339cff))))
        .into_any_element();
    }
    let raster = match self.name.as_str() {
      "IconKimi" => Some(KIMI.clone()),
      "Antigravity" => Some(ANTIGRAVITY.clone()),
      "VSCode" => Some(VSCODE.clone()),
      _ => None,
    };
    if let Some(data) = raster {
      if self.name == "IconKimi" {
        let pad = self.size / 32.;
        return div()
          .relative()
          .flex_none()
          .overflow_hidden()
          .size(ui_size(self.size))
          .child(
            img(data)
              .absolute()
              .left(ui_size(-pad))
              .top(ui_size(-pad))
              .size(ui_size(self.size + 2. * pad))
              .opacity(self.alpha),
          )
          .into_any_element();
      }
      return img(data)
        .size(ui_size(self.size))
        .object_fit(ObjectFit::Contain)
        .flex_none()
        .opacity(self.alpha)
        .into_any_element();
    }
    let source =
      ICONS.get(&self.name).or_else(|| ICONS.get("Circle")).map(String::as_str).unwrap_or_default();
    let tint = self.tint.unwrap_or_else(|| window.text_style().color);
    svg()
      .data(source.as_bytes())
      .size(ui_size(self.size))
      .flex_none()
      .text_color(tint.opacity(self.alpha))
      .into_any_element()
  }
}
pub fn icon(name: &str, size: f32) -> Glyph {
  Glyph { name: name.to_owned(), size, tint: None, alpha: 1. }
}
pub fn agent_icon(id: &str, size: f32, base: Hsla) -> Glyph {
  let (name, tint) = match id {
    "claude" => ("IconClaude", rgb(0xd97757).into()),
    "kimi" => ("IconKimi", base),
    "antigravity" => ("Antigravity", base),
    _ => ("CodexMark", base),
  };
  icon(name, size).text_color(tint)
}
pub fn agent_name(id: &str) -> &'static str {
  match id {
    "claude" => "Claude Code",
    "kimi" => "Kimi Code",
    "antigravity" => "Antigravity",
    _ => "Codex",
  }
}
pub fn shadow(dark: bool) -> Vec<BoxShadow> {
  vec![
    BoxShadow {
      color: rgba(if dark { 0xffffff24 } else { 0x1a1c1f12 }).into(),
      offset: point(px(0.), px(0.)),
      blur_radius: px(0.),
      spread_radius: px(0.5),
      inset: false,
    },
    BoxShadow {
      color: rgba(0x00000009).into(),
      offset: point(px(0.), px(2.)),
      blur_radius: px(5.),
      spread_radius: px(0.),
      inset: false,
    },
    BoxShadow {
      color: rgba(0x00000009).into(),
      offset: point(px(0.), px(0.)),
      blur_radius: px(10.),
      spread_radius: px(0.),
      inset: false,
    },
  ]
}

#[derive(Clone, Copy)]
pub struct Colors {
  pub dark: bool,
  pub fg: Hsla,
  pub sub: Hsla,
  pub muted: Hsla,
  pub faint: Hsla,
  pub surface: Hsla,
  pub under: Hsla,
  pub raised: Hsla,
  pub hover: Hsla,
  pub active: Hsla,
  pub border: Hsla,
  pub light: Hsla,
  pub accent: Hsla,
  pub danger: Hsla,
  pub success: Hsla,
  pub row: Hsla,
  pub bubble: Hsla,
  pub accent_soft: Hsla,
  pub warning: Hsla,
}

impl Colors {
  pub fn from_state(state: &Value) -> Self {
    let dark = state["dark"].flag();
    let contrast = 0.70 + state["appearance"]["contrast"].number(50.).clamp(0., 100.) * 0.006;
    let adjust = |color: u32| -> Hsla {
      let mut v = rgb(color);
      for channel in [&mut v.r, &mut v.g, &mut v.b] {
        *channel = ((*channel - 0.5) * contrast + 0.5).clamp(0., 1.);
      }
      v.into()
    };
    let pick = |light, night| -> Hsla { adjust(if dark { night } else { light }) };
    let color = |key: &str, light, night| -> Hsla {
      state["styles"][key]
        .text()
        .strip_prefix('#')
        .and_then(|s| u32::from_str_radix(s, 16).ok())
        .map(adjust)
        .unwrap_or_else(|| pick(light, night))
    };
    let fg = color("--fg", 0x1a1c1f, 0xfcfcfc);
    let ink = pick(0, 0xfcfcfc);
    let accent = color("--accent", 0x0285ff, 0x339cff);
    Self {
      dark,
      fg,
      sub: fg.opacity(0.65),
      muted: fg.opacity(0.495),
      faint: fg.opacity(0.3),
      row: pick(0x1a1c1f, 0xfcfcfc).opacity(if dark { 0.084 } else { 0.055 }),
      bubble: ink.opacity(if dark { 0.084 } else { 0.06 }),
      accent_soft: accent.opacity(if dark { 0.16 } else { 0.12 }),
      surface: color("--surface", 0xffffff, 0x111111),
      under: color("--surface-under", 0xf6f6f6, 0x0e0e0e),
      raised: pick(0xffffff, 0x2b2b2b),
      hover: ink.opacity(0.06),
      active: ink.opacity(0.1),
      border: ink.opacity(0.084),
      light: ink.opacity(0.043),
      accent,
      danger: color("--danger", 0xe02e2a, 0xff6764),
      success: color("--success", 0x00a240, 0x40c977),
      warning: color("--warning", 0xe25507, 0xff8549),
    }
  }
}

pub fn translate(zh: bool, text: &str) -> String {
  if zh { strings()["ZH_CN"][text].as_str().unwrap_or(text).to_string() } else { text.to_string() }
}
