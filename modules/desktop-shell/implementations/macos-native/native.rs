use gpui::{TitlebarOptions, WindowOptions, point, px};
use objc2::{msg_send, runtime::AnyObject};
use raw_window_handle::{HasWindowHandle, RawWindowHandle};

pub const FONT: &str = ".SystemUIFont";
pub const MONO: &str = "Menlo";
mod chrome;
pub use chrome::draggable;
mod menus;
pub const SIDEBAR_OVERHANG: f32 = 0.;
pub const SIDEBAR_GUTTER: f32 = 1.;
pub const PEEK_INSET: f32 = 84.;
pub const BACKGROUND: gpui::WindowBackgroundAppearance = gpui::WindowBackgroundAppearance::Blurred;

pub fn titlebar(options: &mut WindowOptions, cx: &mut gpui::App) {
  menus::install(cx);
  options.titlebar = Some(TitlebarOptions {
    title: Some(env!("PRODUCT_NAME").into()),
    appears_transparent: true,
    traffic_light_position: Some(point(px(16.), px(16.))),
  });
}

pub fn reveal(path: &std::path::Path) -> std::io::Result<()> {
  crate::locator::command("/usr/bin/open").arg("-R").arg(path).spawn()?;
  Ok(())
}

#[derive(Default)]
pub struct SleepInhibitor(Option<std::process::Child>);
impl SleepInhibitor {
  pub fn set(&mut self, on: bool) -> std::io::Result<()> {
    if on && self.0.is_none() {
      self.0 = Some(
        crate::locator::command("/usr/bin/caffeinate")
          .args(["-i", "-w", &std::process::id().to_string()])
          .spawn()?,
      );
    } else if !on && let Some(mut child) = self.0.take() {
      let _ = child.kill();
      let _ = child.wait();
    }
    Ok(())
  }
}
impl Drop for SleepInhibitor {
  fn drop(&mut self) {
    let _ = self.set(false);
  }
}

fn ns_window(window: &gpui::Window) -> Option<*mut AnyObject> {
  let RawWindowHandle::AppKit(handle) = HasWindowHandle::window_handle(window).ok()?.as_raw() else {
    return None;
  };
  let view = handle.ns_view.as_ptr().cast::<AnyObject>();
  // The NSView belongs to GPUI, which invokes this on AppKit's main thread.
  let native: *mut AnyObject = unsafe { msg_send![view, window] };
  (!native.is_null()).then_some(native)
}

pub fn pin(window: &gpui::Window, on: bool) {
  if let Some(native) = ns_window(window) {
    let level: isize = if on { 3 } else { 0 };
    let _: () = unsafe { msg_send![native,setLevel:level] };
  }
}

pub fn show(window: &gpui::Window, visible: bool) {
  if visible {
    window.activate_window();
  } else if let Some(native) = ns_window(window) {
    let _: () = unsafe { msg_send![native,orderOut:std::ptr::null_mut::<AnyObject>()] };
  }
}

#[cfg(debug_assertions)]
pub fn background_fixture(window: &gpui::Window) {
  if let Some(native) = ns_window(window) {
    let _: () = unsafe { msg_send![native,orderBack:std::ptr::null_mut::<AnyObject>()] };
  }
}

#[cfg(all(feature = "visual-tests", debug_assertions))]
pub async fn check_window_chrome(
  cx: &mut gpui::AsyncWindowContext,
  _context_panel_open: bool,
) -> anyhow::Result<()> {
  let movable = cx.update(|win, _| ns_window(win).is_some_and(|w| unsafe { msg_send![w, isMovable] }))?;
  anyhow::ensure!(movable, "Expected a movable AppKit window");
  Ok(())
}
