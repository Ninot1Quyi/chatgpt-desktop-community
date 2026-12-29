#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod desktop;
#[cfg(debug_assertions)]
mod fixture;
mod host;
#[cfg(all(test, debug_assertions))]
mod integration;
mod logic;
mod ui;
#[cfg(all(feature = "visual-tests", debug_assertions))]
mod visual;
include!(concat!(env!("OUT_DIR"), "/modules.rs"));

use desktop::Desktop;
use gpui::{App, WindowAppearance, WindowBounds, WindowOptions, prelude::*, px, size};
use gpui_component::Root;
use shortcuts::windows::Surface;
use std::{borrow::Cow, path::PathBuf, sync::Arc};

fn open_window(backend: Arc<host::Backend>, thread: Option<String>, cx: &mut App) {
  open_surface(backend, Surface::Main, thread, cx);
}

fn open_surface(backend: Arc<host::Backend>, surface: Surface, thread: Option<String>, cx: &mut App) {
  let bounds = surface.bounds(cx);
  let mut options = WindowOptions {
    window_bounds: Some(WindowBounds::Windowed(bounds)),
    window_min_size: Some(if surface == Surface::Main {
      size(px(720.), px(600.))
    } else {
      size(px(420.), px(380.))
    }),
    app_id: Some(env!("PRODUCT_ID").into()),
    ..Default::default()
  };
  if surface == Surface::Main {
    options.window_background = shell::BACKGROUND;
    shell::titlebar(&mut options, cx);
  } else {
    options.titlebar = None;
  }
  #[cfg(debug_assertions)]
  if fixture_background() {
    options.show = false;
    options.focus = false;
    #[cfg(feature = "visual-tests")]
    if visual::enabled() {
      options.window_bounds =
        Some(WindowBounds::Windowed(gpui::Bounds::new(bounds.origin, size(px(1280.), px(820.)))));
    }
  }
  cx.open_window(options, move |window, cx| {
    window.set_window_title(env!("PRODUCT_NAME"));
    let view = cx.new(|cx| Desktop::new(backend, surface, thread, window, cx));
    surface.track(view.downgrade(), window, cx);
    #[cfg(debug_assertions)]
    if fixture_background() {
      #[cfg(feature = "visual-tests")]
      if visual::enabled() {
        visual::launch(view.clone(), window, cx);
      } else {
        shell::background_fixture(window);
      }
      #[cfg(not(feature = "visual-tests"))]
      shell::background_fixture(window);
    }
    cx.new(|cx| Root::new(view, window, cx))
  })
  .detach_and_log_err(cx);
}

fn fixture_background() -> bool {
  cfg!(debug_assertions)
    && std::env::var_os("COMMUNITY_FIXTURE").is_some()
    && std::env::var_os("COMMUNITY_BACKGROUND").is_some()
}

fn profile() -> anyhow::Result<(PathBuf, PathBuf, Option<tempfile::TempDir>)> {
  let home = dirs::home_dir().ok_or_else(|| anyhow::anyhow!("Home directory is unavailable"))?;
  #[cfg(debug_assertions)]
  if std::env::var_os("COMMUNITY_FIXTURE").is_some() {
    let temp = tempfile::tempdir()?;
    let dir = temp.path().join("ChatGPT Desktop Community Dev");
    fixture::prepare(&dir)?;
    return Ok((dir, temp.path().to_owned(), Some(temp)));
  }
  let mut root =
    dirs::data_dir().ok_or_else(|| anyhow::anyhow!("Application data directory is unavailable"))?;
  root.push(if cfg!(debug_assertions) {
    concat!(env!("PRODUCT_NAME"), " Dev")
  } else {
    env!("PRODUCT_NAME")
  });
  Ok((root, home, None))
}

fn main() -> anyhow::Result<()> {
  let (path, home, temp) = profile()?;
  let preview = temp.is_some();
  let live_preview =
    cfg!(debug_assertions) && preview && std::env::var("COMMUNITY_FIXTURE").as_deref() == Ok("local");
  let Some(instance) = instance::Instance::claim(&path)? else {
    return Ok(());
  };
  let activate = instance.activate.clone();
  let app = gpui_platform::application().with_assets(gpui_kit_assets::Assets);
  app.on_reopen(shortcuts::windows::reopen);
  app.run(move |cx| {
    gpui_component::init(cx);
    let dark = matches!(cx.window_appearance(), WindowAppearance::Dark | WindowAppearance::VibrantDark);
    let backend = match host::Backend::start(
      path,
      home,
      if dark { "dark" } else { "light" },
      preview && !live_preview,
    ) {
      Ok(backend) => backend,
      Err(error) => {
        rfd::MessageDialog::new()
          .set_title(env!("PRODUCT_NAME"))
          .set_description(error.to_string())
          .show();
        cx.quit();
        return;
      }
    };
    let _ = cx.text_system().add_fonts(vec![
      Cow::Borrowed(include_bytes!(concat!(env!("OUT_DIR"), "/regular.ttf"))),
      Cow::Borrowed(include_bytes!(concat!(env!("OUT_DIR"), "/medium.ttf"))),
    ]);
    shortcuts::windows::install(&backend, preview, cx);
    let owner = backend.clone();
    cx.on_app_quit(move |_| {
      owner.shutdown();
      std::future::ready(())
    })
    .detach();
    cx.spawn(async move |cx| {
      while activate.recv().await.is_ok() {
        cx.update(shortcuts::windows::reopen);
      }
    })
    .detach();
    #[cfg(debug_assertions)]
    if preview && std::env::var("COMMUNITY_FIXTURE").as_deref() == Ok("popouts") {
      for kind in [Surface::Quick, Surface::Hotkey] {
        kind.toggle(backend.clone(), None, cx);
      }
    }
    #[cfg(debug_assertions)]
    let thread = if preview {
      std::env::var("COMMUNITY_FIXTURE").ok().filter(|s| {
        matches!(
          s.as_str(),
          "build"
            | "long"
            | "approval"
            | "activity"
            | "progress"
            | "viewer"
            | "markdown"
            | "markdown-dark"
        )
      })
    } else {
      None
    };
    #[cfg(not(debug_assertions))]
    let thread = None;
    open_window(backend, thread, cx);
    if !fixture_background() {
      cx.activate(true);
    }
  });
  drop(instance);
  drop(temp);
  #[cfg(all(feature = "visual-tests", debug_assertions))]
  if visual::enabled() && !visual::passed() {
    anyhow::bail!("Native visual check failed");
  }
  Ok(())
}
