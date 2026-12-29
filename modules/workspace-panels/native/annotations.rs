use super::*;
use crate::conversations::attachments;
use ab_glyph::{Font, FontRef, ScaleFont, point as glyph_point};
use anyhow::{Context as _, Result};
use image::{ImageFormat as Format, Rgba, RgbaImage};
use std::{cell::Cell, sync::Arc, time::Duration};

#[derive(Clone)]
struct Pin {
  x: f32,
  y: f32,
  note: String,
}

pub struct Annotation {
  png: Arc<Image>,
  pins: Vec<Pin>,
  draft: Option<(f32, f32)>,
  bounds: Rc<Cell<Bounds<Pixels>>>,
  width: f32,
}

pub struct Tools {
  pub url: String,
  pub title: String,
  pub zoom: u16,
  pub capture: u64,
  pub busy: bool,
  pub loading: bool,
  pub snapshot: Option<Annotation>,
  note: Entity<InputState>,
}
impl Tools {
  pub fn new(win: &mut Window, cx: &mut Cx) -> Self {
    let note = cx.new(|cx| InputState::new(win, cx));
    cx.subscribe_in(&note, win, |app, _, ev: &InputEvent, win, cx| {
      if matches!(ev, InputEvent::PressEnter { .. }) {
        app.add_note(win, cx);
      }
    })
    .detach();
    Self {
      url: String::new(),
      title: String::new(),
      zoom: 100,
      capture: 0,
      busy: false,
      loading: false,
      snapshot: None,
      note,
    }
  }
  pub fn reset(&mut self) {
    self.capture += 1;
    self.busy = false;
    self.snapshot = None;
  }
}

fn blend(image: &mut RgbaImage, x: i32, y: i32, rgb: [u8; 3], amount: f32) {
  if x < 0 || y < 0 {
    return;
  }
  if let Some(pixel) = image.get_pixel_mut_checked(x as u32, y as u32) {
    let mut result = [0, 0, 0, 255];
    for i in 0..3 {
      result[i] = (pixel.0[i] as f32 * (1. - amount) + rgb[i] as f32 * amount).round() as u8;
    }
    *pixel = Rgba(result);
  }
}
fn composite(bytes: &[u8], width: f32, pins: &[Pin]) -> Result<Vec<u8>> {
  let mut page = image::load_from_memory_with_format(bytes, Format::Png)?.into_rgba8();
  let (w, h) = page.dimensions();
  let scale = (w as f32 / width.max(1.)).clamp(0.5, 8.);
  let font = FontRef::try_from_slice(include_bytes!(concat!(env!("OUT_DIR"), "/medium.ttf")))?;
  for (i, pin) in pins.iter().enumerate() {
    let text = (i + 1).to_string();
    let x = pin.x * w as f32;
    let y = pin.y * h as f32;
    let radius = 11. * scale;
    for dy in -(radius.ceil() as i32 + 1)..=(radius.ceil() as i32 + 1) {
      for dx in -(radius.ceil() as i32 + 1)..=(radius.ceil() as i32 + 1) {
        let a = (radius + 0.5 - ((dx * dx + dy * dy) as f32).sqrt()).clamp(0., 1.);
        if a > 0. {
          blend(&mut page, x.round() as i32 + dx, y.round() as i32 + dy, [51, 156, 255], a);
        }
      }
    }
    let font = font.as_scaled((15. - 2. * (text.len().saturating_sub(2) as f32)) * scale);
    let mut left = x - text.chars().map(|ch| font.h_advance(font.glyph_id(ch))).sum::<f32>() / 2.;
    for ch in text.chars() {
      let mut glyph = font.scaled_glyph(ch);
      let offset = font.h_advance(glyph.id);
      glyph.position = glyph_point(left, y + (font.ascent() + font.descent()) / 2.);
      if let Some(shape) = font.outline_glyph(glyph) {
        let bounds = shape.px_bounds();
        shape.draw(|col, row, coverage| {
          blend(
            &mut page,
            bounds.min.x as i32 + col as i32,
            bounds.min.y as i32 + row as i32,
            [255; 3],
            coverage,
          );
        });
      }
      left += offset;
    }
  }
  let mut out = std::io::Cursor::new(Vec::new());
  page.write_to(&mut out, Format::Png)?;
  Ok(out.into_inner())
}

impl Desktop {
  pub fn capture_page(&mut self, win: &mut Window, cx: &mut Cx) {
    let Some(browser) = &self.panels.browser else {
      return;
    };
    let tools = &mut self.panels.web;
    if tools.busy {
      return;
    }
    tools.reset();
    tools.busy = true;
    let epoch = tools.capture;
    let (tx, rx) = async_channel::bounded(1);
    if let Err(e) = crate::browser_host::capture(&browser.view, tx.clone()) {
      tools.busy = false;
      self.notice = e.to_string();
      return;
    }
    cx.spawn(async move |_, cx| {
      cx.background_executor().timer(Duration::from_secs(12)).await;
      let _ = tx.try_send(Err(anyhow::anyhow!("Browser capture timed out")));
    })
    .detach();
    cx.spawn_in(win, async move |this, cx| {
      let result = rx.recv().await.context("Capture cancelled").and_then(|v| v);
      let _ = this.update(cx, |app, cx| {
        let tools = &mut app.panels.web;
        if tools.capture != epoch {
          return;
        }
        tools.busy = false;
        match result {
          Ok(bytes) => {
            let width = app.panels.browser.as_ref().map_or(1., |b| b.width());
            tools.snapshot = Some(Annotation {
              png: Arc::new(Image::from_bytes(ImageFormat::Png, bytes)),
              pins: vec![],
              draft: None,
              bounds: Default::default(),
              width,
            });
          }
          Err(e) => app.notice = e.to_string(),
        }
        cx.notify();
      });
    })
    .detach();
  }
  fn add_note(&mut self, window: &mut Window, cx: &mut Cx) {
    let tools = &mut self.panels.web;
    let Some(screen) = &mut tools.snapshot else {
      return;
    };
    let Some((x, y)) = screen.draft.take() else {
      return;
    };
    let note = tools.note.read(cx).value().trim().to_owned();
    if !note.is_empty() {
      screen.pins.push(Pin { x, y, note });
    }
    tools.note.update(cx, |s, cx| s.set_value("", window, cx));
    self.focus.focus(window, cx);
    cx.notify();
  }
  fn attach_capture(&mut self, win: &mut Window, cx: &mut Cx) {
    if self.panels.web.busy {
      return;
    }
    self.add_note(win, cx);
    let thread = self.draft_key().to_owned();
    let tools = &mut self.panels.web;
    let Some(screen) = &tools.snapshot else {
      return;
    };
    if screen.pins.is_empty() {
      tools.reset();
      return;
    }
    tools.busy = true;
    let epoch = tools.capture;
    let png = screen.png.clone();
    let pins = screen.pins.clone();
    let width = screen.width;
    let notes = pins
      .iter()
      .enumerate()
      .map(|(i, p)| format!("{}. {}", i + 1, p.note))
      .collect::<Vec<_>>()
      .join("\n");
    let render = cx.background_executor().spawn(async move {
      composite(&png.bytes, width, &pins).and_then(|bytes| attachments::write_image(&bytes))
    });
    cx.spawn_in(win, async move |this, cx| {
      let image = render.await;
      let _ = this.update_in(cx, |app, win, cx| {
        if app.panels.web.capture != epoch {
          return;
        }
        app.panels.web.busy = false;
        if app.draft_key() != thread {
          app.notice =
            app.tr("Return to the original chat to attach this annotation.", "请回到原对话再添加标注。");
        } else {
          match image {
            Err(e) => app.notice = e.to_string(),
            Ok(path) => {
              app.editor.update(cx, |s, cx| {
                let mut text = s.value().to_string();
                if !text.is_empty() && !text.ends_with('\n') {
                  text.push('\n');
                }
                text.push_str(&notes);
                let len = text.len();
                s.set_value(text, win, cx);
                s.set_selections(vec![(len..len, false)], cx);
                s.focus(win, cx);
              });
              app.attach_files(&[path], cx);
              app.panels.web.reset();
              app.act("toast", json!(["Annotation attached to composer"]));
            }
          }
        }
        cx.notify();
      });
    })
    .detach();
  }

  pub fn annotation_command(&mut self, key: &str, v: &Value, win: &mut Window, cx: &mut Cx) -> bool {
    match key {
      "annotate" => self.capture_page(win, cx),
      "add-note" => self.add_note(win, cx),
      "apply-markup" => self.attach_capture(win, cx),
      "cancel-markup" => self.panels.web.reset(),
      "cancel-pin" => {
        if let Some(snapshot) = &mut self.panels.web.snapshot {
          snapshot.draft = None;
        }
      }
      "delete-pin" => {
        if let Some(snapshot) = &mut self.panels.web.snapshot
          && let Some(i) = v.as_u64().map(|i| i as usize)
          && i < snapshot.pins.len()
        {
          snapshot.pins.remove(i);
        }
      }
      _ => return false,
    }
    cx.notify();
    true
  }

  pub fn annotation_view(&self, cx: &Cx) -> Option<Stateful<Div>> {
    let c = self.colors;
    let tools = &self.panels.web;
    let screen = tools.snapshot.as_ref()?;
    let bounds = screen.bounds.clone();
    let mut page = div()
      .id("pins")
      .relative()
      .w_full()
      .flex_1()
      .min_h_0()
      .overflow_hidden()
      .cursor(CursorStyle::Crosshair)
      .child(img(screen.png.clone()).size_full().absolute().inset_0().object_fit(ObjectFit::Fill))
      .child(canvas(move |b, _, _| bounds.set(b), |_, _, _, _| ()).absolute().inset_0())
      .on_click(cx.listener(|app, event: &ClickEvent, win, cx| {
        let Some(snapshot) = &mut app.panels.web.snapshot else {
          return;
        };
        if app.panels.web.busy || snapshot.draft.is_some() {
          return;
        }
        let b = snapshot.bounds.get();
        let pt = event.position();
        snapshot.draft = Some((
          (f32::from(pt.x - b.origin.x) / f32::from(b.size.width).max(1.)).clamp(0., 1.),
          (f32::from(pt.y - b.origin.y) / f32::from(b.size.height).max(1.)).clamp(0., 1.),
        ));
        let prompt = app.tr("Add a note…", "添加备注…");
        app.panels.web.note.update(cx, |s, cx| {
          s.set_value("", win, cx);
          s.set_placeholder(prompt, win, cx);
          s.focus(win, cx);
        });
        cx.notify();
      }));
    let dot = |n: usize| {
      div()
        .flex()
        .justify_center()
        .items_center()
        .size(ui_size(22.))
        .rounded_full()
        .bg(c.accent)
        .font_weight(FontWeight::SEMIBOLD)
        .text_size(ui_size(11.))
        .text_color(white())
        .child(n.to_string())
    };
    for (i, pin) in screen.pins.iter().enumerate() {
      let badge = self
        .button(format!("pin-{i}"), command("delete-pin", json!(i)), cx)
        .absolute()
        .px_0()
        .size(ui_size(22.))
        .left(relative(pin.x))
        .top(relative(pin.y))
        .ml(ui_size(-11.))
        .mt(ui_size(-11.))
        .rounded_full()
        .shadow(shadow(c.dark))
        .child(dot(i + 1));
      page = page.child(badge);
    }
    if let Some((x, y)) = screen.draft {
      let rect = screen.bounds.get();
      let width = f32::from(rect.size.width).max(1.);
      let height = f32::from(rect.size.height).max(1.);
      let x1 = (x * width + 12.).min(width - 230.).max(6.);
      let y1 = (y * height + 12.).min(height - 100.).max(6.);
      page = page
        .child(
          dot(screen.pins.len() + 1)
            .absolute()
            .left(relative(x))
            .top(relative(y))
            .ml(ui_size(-11.))
            .mt(ui_size(-11.)),
        )
        .child(
          column()
            .id("annotate-note")
            .occlude()
            .absolute()
            .left(px(x1))
            .top(px(y1))
            .p(ui_size(9.))
            .gap(ui_size(8.))
            .w(ui_size(222.))
            .max_w_full()
            .rounded(ui_size(12.))
            .bg(c.raised)
            .shadow(shadow(c.dark))
            .on_click(|_, _, cx| cx.stop_propagation())
            .child(Input::new(&tools.note))
            .child(
              row()
                .justify_end()
                .gap(ui_size(6.))
                .child(self.button("discard-note", cmd("cancel-pin"), cx).child(self.t("Cancel")))
                .child(
                  self
                    .solid_button("add-note", cmd("add-note"), cx)
                    .bg(c.accent)
                    .text_color(white())
                    .child(self.t("Add")),
                ),
            ),
        );
    }
    Some(page)
  }
}

#[cfg(test)]
mod tests {
  use super::{Format, Pin, Rgba, RgbaImage, composite};
  #[test]
  fn high_dpi_browser_capture_marks_only_selected_area() -> anyhow::Result<()> {
    let mut png = std::io::Cursor::new(Vec::new());
    RgbaImage::from_pixel(512, 256, Rgba([250, 250, 250, 255])).write_to(&mut png, Format::Png)?;
    let out = composite(png.get_ref(), 256., &[Pin { x: 0.75, y: 0.25, note: "sample".into() }])?;
    let decoded = image::load_from_memory(&out)?.into_rgba8();
    assert_eq!(decoded.get_pixel(369, 64).0, [51, 156, 255, 255]);
    assert_eq!(decoded.get_pixel(192, 32).0, [250, 250, 250, 255]);
    assert!(decoded.pixels().any(|p| p.0 == [255, 255, 255, 255]));
    Ok(())
  }
}
