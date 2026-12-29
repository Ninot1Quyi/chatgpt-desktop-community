use super::*;

pub struct Preview {
  image: ImageSource,
  path: Option<String>,
  percent: u16,
  scroll: ScrollHandle,
}

fn step(percent: u16, larger: bool) -> u16 {
  if larger { percent.saturating_add(25).min(300) } else { percent.saturating_sub(25).max(50) }
}

impl Preview {
  pub(super) fn new(value: &str) -> Option<Self> {
    let image = markdown::image_source(value)?;
    let path = markdown::image_path(value).map(|p| p.to_string_lossy().into_owned());
    Some(Self { image, path, percent: 100, scroll: ScrollHandle::new() })
  }
  fn size(&self, window: &Window) -> Size<Pixels> {
    let viewport = window.viewport_size();
    let scale = self.percent as f32 / 100.;
    size(viewport.width * 0.88 * scale, viewport.height * 0.82 * scale)
  }
}

impl Desktop {
  pub fn zoom_preview(&mut self, larger: bool, window: &Window) {
    let Some(preview) = self.compose.preview.as_mut() else {
      return;
    };
    let old = preview.size(window);
    preview.percent = step(preview.percent, larger);
    let new = preview.size(window);
    let viewport = window.viewport_size();
    let center = |old: Pixels, new: Pixels, screen: Pixels, offset: Pixels| {
      let extra = (new - screen).max(px(0.));
      let before = (old - screen).max(px(0.));
      (offset + (before - extra) * 0.5).clamp(-extra, px(0.))
    };
    let pos = preview.scroll.offset();
    preview.scroll.set_offset(point(
      center(old.width, new.width, viewport.width, pos.x),
      center(old.height, new.height, viewport.height, pos.y),
    ));
  }
  pub fn image_preview(&self, window: &Window, cx: &Cx) -> Option<Stateful<Div>> {
    let preview = self.compose.preview.as_ref()?;
    let dim = preview.size(window);
    let over_image = dim.height > window.viewport_size().height - px(104.);
    let background = rgba(if over_image { 0x202124cc } else { 0xffffff1a });
    let tool = |id, name, intent| {
      self
        .control(id, intent, cx)
        .child(icon(name, 16.))
        .size(ui_size(36.))
        .text_color(white())
        .bg(background)
        .rounded_full()
        .hover(move |s| s.bg(rgba(if over_image { 0x343536ef } else { 0xffffff33 })))
    };
    let bar = row()
      .absolute()
      .top(ui_size(16.))
      .right(ui_size(16.))
      .gap(ui_size(8.))
      .child(tool("preview-out", "Minus", command("preview-zoom", json!("out"))))
      .child(
        row()
          .justify_center()
          .min_w(ui_size(48.))
          .h(ui_size(26.))
          .rounded_full()
          .bg(background)
          .text_color(white())
          .text_size(ui_size(12.))
          .font_weight(FontWeight::MEDIUM)
          .child(format!("{}%", preview.percent)),
      )
      .child(tool("preview-in", "Plus", command("preview-zoom", json!("in"))))
      .when_some(preview.path.clone(), |d, path| {
        d.child(tool("reveal-image", "FolderOpen", run("api", json!(["showItemInFolder", path]))))
      })
      .child(tool("exit-viewer", "X", cmd("close-preview")));
    let canvas = div()
      .id("preview-scroll")
      .size_full()
      .flex()
      .overflow_scroll()
      .track_scroll(&preview.scroll)
      .on_click(cx.listener(|app, _, _, cx| {
        app.compose.preview = None;
        cx.notify();
      }))
      .child(
        div()
          .id("preview-image")
          .flex_none()
          .m_auto()
          .w(dim.width)
          .h(dim.height)
          .overflow_hidden()
          .rounded(ui_size(12.))
          .on_click(|_, _, cx| cx.stop_propagation())
          .child(img(preview.image.clone()).size_full().object_fit(ObjectFit::Contain)),
      );
    Some(
      div().id("lightbox").absolute().inset_0().bg(rgba(0x000000d9)).occlude().child(canvas).child(bar),
    )
  }
}

#[cfg(test)]
mod tests {
  #[test]
  fn preview_steps_and_bounds_match_the_viewer() {
    assert_eq!(super::step(100, true), 125);
    assert_eq!(super::step(100, false), 75);
    assert_eq!(super::step(50, false), 50);
    assert_eq!(super::step(300, true), 300);
    assert!(super::Preview::new("https://example.invalid/image.png").is_none());
  }
}
