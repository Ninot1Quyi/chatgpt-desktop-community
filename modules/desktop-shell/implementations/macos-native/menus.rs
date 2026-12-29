use crate::{
  desktop::{Intent, Surface, cmd, command, run, translate},
  shortcuts::windows::view_for,
};
use gpui::{App, Global, KeyBinding, Menu, MenuItem as Item, OsAction, Point, SystemMenuType};
use gpui_component::input;
use serde_json::json;
use std::cell::Cell;

gpui::actions!(
  community,
  [
    Hide,
    HideOthers,
    ShowAll,
    Quit,
    Preferences,
    NewChat,
    CloseWindow,
    Reload,
    Inspector,
    ZoomIn,
    ZoomOut,
    ResetZoom,
    Fullscreen,
    Minimize,
    ZoomWindow,
    Documentation
  ]
);

struct Language(Cell<Option<bool>>);
impl Global for Language {}

// Defer until the native menu has finished dispatching. GPUI may still be
// updating the focused window and the action may open or close another one.
fn focused(cx: &mut App, action: Intent) {
  let Some(handle) = cx.active_window() else {
    return;
  };
  cx.defer(move |cx| {
    let Some(view) = view_for(handle, cx) else {
      return;
    };
    let _ = handle.update(cx, |_, win, cx| {
      let _ = view.update(cx, |app, cx| app.trigger(action, Point::default(), win, cx));
    });
  });
}

fn close_windows(cx: &mut App) {
  cx.defer(|cx| {
    for handle in cx.windows() {
      let Some(view) = view_for(handle, cx) else {
        continue;
      };
      let _ = handle.update(cx, |_, win, cx| {
        let _ = view.update(cx, |app, cx| {
          if app.surface != Surface::Main {
            return;
          }
          if app.leave_workspace(win, cx) {
            win.remove_window();
          } else {
            win.activate_window();
          }
        });
      });
    }
  });
}

pub(super) fn install(cx: &mut App) {
  if cx.try_global::<Language>().is_some() {
    return;
  }
  cx.set_global(Language(Cell::new(None)));
  cx.on_action(|_: &Hide, cx| cx.hide())
    .on_action(|_: &HideOthers, cx| cx.hide_other_apps())
    .on_action(|_: &ShowAll, cx| cx.unhide_other_apps())
    .on_action(|_: &Quit, cx| close_windows(cx))
    .on_action(|_: &Preferences, cx| focused(cx, cmd("settings")))
    .on_action(|_: &NewChat, cx| focused(cx, cmd("newChat")))
    .on_action(|_: &CloseWindow, cx| focused(cx, cmd("close")))
    .on_action(|_: &Reload, cx| focused(cx, cmd("reload-window")))
    .on_action(|_: &Inspector, cx| focused(cx, cmd("devtools")))
    .on_action(|_: &ZoomIn, cx| focused(cx, command("zoom", json!("in"))))
    .on_action(|_: &ZoomOut, cx| focused(cx, command("zoom", json!("out"))))
    .on_action(|_: &ResetZoom, cx| focused(cx, command("zoom", json!("reset"))))
    .on_action(|_: &Minimize, cx| focused(cx, cmd("minimize")))
    .on_action(|_: &ZoomWindow, cx| focused(cx, cmd("maximize")))
    .on_action(|_: &Documentation, cx| {
      focused(cx, run("api", json!(["openExternal", "https://developers.openai.com/codex/"])))
    })
    .on_action(|_: &Fullscreen, cx| {
      if let Some(handle) = cx.active_window() {
        cx.defer(move |cx| {
          let _ = handle.update(cx, |_, win, _| win.toggle_fullscreen());
        });
      }
    });
  cx.bind_keys([
    KeyBinding::new("cmd-q", Quit, None),
    KeyBinding::new("cmd-h", Hide, None),
    KeyBinding::new("alt-cmd-h", HideOthers, None),
    KeyBinding::new("cmd-m", Minimize, None),
    KeyBinding::new("ctrl-cmd-f", Fullscreen, None),
  ]);
  language(false, cx);
}

pub(super) fn language(zh: bool, cx: &App) {
  if cx.global::<Language>().0.replace(Some(zh)) == Some(zh) {
    return;
  }
  let t = |text: &str| translate(zh, text);
  let name = env!("PRODUCT_NAME");
  cx.set_menus([
    Menu::new(name).items([
      Item::action(format!("{}…", t("Settings")), Preferences),
      Item::separator(),
      Item::os_submenu(t("Services"), SystemMenuType::Services),
      Item::separator(),
      Item::action(format!("{} {name}", t("Hide")), Hide),
      Item::action(t("Hide Others"), HideOthers),
      Item::action(t("Show All"), ShowAll),
      Item::separator(),
      Item::action(format!("{} {name}", t("Quit")), Quit),
    ]),
    Menu::new(t("File"))
      .items([Item::action(t("New chat"), NewChat), Item::action(t("Close window"), CloseWindow)]),
    Menu::new(t("Edit")).items([
      Item::os_action(t("Undo"), input::Undo, OsAction::Undo),
      Item::os_action(t("Redo"), input::Redo, OsAction::Redo),
      Item::separator(),
      Item::os_action(t("Cut"), input::Cut, OsAction::Cut),
      Item::os_action(t("Copy"), input::Copy, OsAction::Copy),
      Item::os_action(t("Paste"), input::Paste, OsAction::Paste),
      Item::os_action(t("Select all"), input::SelectAll, OsAction::SelectAll),
    ]),
    Menu::new(t("View")).items([
      Item::action(t("Reload"), Reload),
      Item::action(t("Toggle developer tools"), Inspector),
      Item::separator(),
      Item::action(t("Reset zoom"), ResetZoom),
      Item::action(t("Zoom in"), ZoomIn),
      Item::action(t("Zoom out"), ZoomOut),
      Item::separator(),
      Item::action(t("Toggle full screen"), Fullscreen),
    ]),
    Menu::new(t("Window"))
      .items([Item::action(t("Minimize"), Minimize), Item::action(t("Zoom"), ZoomWindow)]),
    Menu::new(t("Help")).items([Item::action(t("Documentation"), Documentation)]),
  ]);
}
