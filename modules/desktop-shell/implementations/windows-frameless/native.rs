use gpui::{TitlebarOptions, WindowOptions};
use raw_window_handle::{HasWindowHandle, RawWindowHandle};
use windows_sys::Win32::{Foundation::HWND, UI::WindowsAndMessaging::*};

pub const FONT: &str = "Segoe UI";
pub const MONO: &str = "Consolas";
mod chrome;
pub use chrome::draggable;
pub const SIDEBAR_OVERHANG: f32 = 18.;
pub const SIDEBAR_GUTTER: f32 = 8.;
pub const PEEK_INSET: f32 = 12.;
pub const BACKGROUND: gpui::WindowBackgroundAppearance = gpui::WindowBackgroundAppearance::Opaque;

pub fn titlebar(options: &mut WindowOptions, _: &mut gpui::App) {
  options.titlebar = Some(TitlebarOptions {
    title: Some(env!("PRODUCT_NAME").into()),
    appears_transparent: true,
    ..Default::default()
  });
}

pub fn reveal(path: &std::path::Path) -> std::io::Result<()> {
  crate::locator::command("explorer.exe").arg("/select,").arg(path).spawn()?;
  Ok(())
}

#[derive(Default)]
pub struct SleepInhibitor(bool);
impl SleepInhibitor {
  pub fn set(&mut self, on: bool) -> std::io::Result<()> {
    use windows_sys::Win32::System::Power::{ES_CONTINUOUS, ES_SYSTEM_REQUIRED, SetThreadExecutionState};
    if self.0 == on {
      return Ok(());
    }
    // Both calls run on the long-lived backend thread. The display can sleep.
    let flags = if on { ES_CONTINUOUS | ES_SYSTEM_REQUIRED } else { ES_CONTINUOUS };
    if unsafe { SetThreadExecutionState(flags) } == 0 {
      return Err(std::io::Error::last_os_error());
    }
    self.0 = on;
    Ok(())
  }
}
impl Drop for SleepInhibitor {
  fn drop(&mut self) {
    let _ = self.set(false);
  }
}

fn hwnd(window: &gpui::Window) -> Option<HWND> {
  let RawWindowHandle::Win32(handle) = HasWindowHandle::window_handle(window).ok()?.as_raw() else {
    return None;
  };
  Some(handle.hwnd.get() as HWND)
}

pub fn pin(window: &gpui::Window, on: bool) {
  if let Some(handle) = hwnd(window) {
    // GPUI retains the HWND throughout this main-thread call.
    unsafe {
      SetWindowPos(
        handle,
        if on { HWND_TOPMOST } else { HWND_NOTOPMOST },
        0,
        0,
        0,
        0,
        SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
      );
    }
  }
}

pub fn show(window: &gpui::Window, visible: bool) {
  if let Some(handle) = hwnd(window) {
    unsafe {
      let flags = if !visible {
        SW_HIDE
      } else if IsIconic(handle) != 0 {
        SW_RESTORE
      } else {
        SW_SHOW
      };
      ShowWindow(handle, flags);
    }
  }
  if visible {
    window.activate_window();
  }
}

#[cfg(debug_assertions)]
pub fn background_fixture(window: &gpui::Window) {
  if let Some(handle) = hwnd(window) {
    unsafe {
      let style = GetWindowLongPtrW(handle, GWL_EXSTYLE);
      SetWindowLongPtrW(
        handle,
        GWL_EXSTYLE,
        (style | WS_EX_TOOLWINDOW as isize) & !(WS_EX_APPWINDOW as isize),
      );
      SetWindowPos(handle, HWND_BOTTOM, -5200, 100, 0, 0, SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW);
    }
  }
}

#[cfg(all(feature = "visual-tests", debug_assertions))]
pub async fn check_window_chrome(
  cx: &mut gpui::AsyncWindowContext,
  context_panel_open: bool,
) -> anyhow::Result<()> {
  use anyhow::{Context, ensure};
  use gpui::{point, px};
  use windows_sys::Win32::{
    Foundation::{POINT, RECT},
    Graphics::Gdi::ClientToScreen,
  };
  // Ask this fixture's own hidden window which non-client region it would
  // return to Windows. No system cursor movement or OS input injection.
  let (hwnd, dpi) = cx.update(|win, _| (hwnd(win), win.scale_factor()))?;
  let hwnd = hwnd.context("Expected Win32 window")?;
  let mut rect = RECT::default();
  let mut origin = POINT::default();
  unsafe {
    ensure!(GetWindowRect(hwnd, &mut rect) != 0 && ClientToScreen(hwnd, &mut origin) != 0);
  }
  let hit = |x: i32, y: i32| unsafe {
    let coords = (x as u16 as u32) | ((y as u16 as u32) << 16);
    SendMessageW(hwnd, WM_NCHITTEST, 0, coords as isize) as u32
  };
  for (x, y, expected) in [
    (520., 23., HTCAPTION),
    (965., 21., HTCAPTION),
    (126., 23., HTCLIENT),
    (1180., 23., HTMINBUTTON),
    (1220., 23., HTMAXBUTTON),
    (1260., 23., HTCLOSE),
    (640., 380., HTCLIENT),
    // The unused strip accepts a drag only when the context panel occupies this row.
    (964., 69., HTCLIENT),
    (1090., 69., if context_panel_open { HTCAPTION } else { HTCLIENT }),
    (1254., 69., HTCLIENT),
  ] {
    cx.update(|window, app| window.simulate_mouse_move(point(px(x), px(y)), app))?;
    let area = hit(origin.x + (x * dpi).round() as i32, origin.y + (y * dpi).round() as i32);
    ensure!(area == expected, "Hit test at ({x}, {y}) returned {area}, expected {expected}");
  }
  let mid_x = (rect.left + rect.right) / 2;
  let mid_y = (rect.top + rect.bottom) / 2;
  for (x, y, expected) in [
    (rect.left + 1, mid_y, HTLEFT),
    (rect.right - 2, mid_y, HTRIGHT),
    (mid_x, origin.y + 1, HTTOP),
    (mid_x, rect.bottom - 2, HTBOTTOM),
    (rect.left + 1, origin.y + 1, HTTOPLEFT),
    (rect.right - 2, origin.y + 1, HTTOPRIGHT),
    (rect.left + 1, rect.bottom - 2, HTBOTTOMLEFT),
    (rect.right - 2, rect.bottom - 2, HTBOTTOMRIGHT),
  ] {
    let area = hit(x, y);
    ensure!(area == expected, "Resize test at ({x}, {y}) returned {area}, expected {expected}");
  }
  println!("Verified native caption, menu, controls, edges and corners");
  Ok(())
}
