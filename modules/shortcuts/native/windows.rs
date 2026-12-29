use crate::desktop::*;
use crate::host::Backend;
use global_hotkey::{
  GlobalHotKeyEvent, GlobalHotKeyManager, HotKeyState,
  hotkey::{CMD_OR_CTRL, Code, HotKey, Modifiers as Keys},
};
use std::{collections::HashSet, sync::Arc};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub enum Surface {
  #[default]
  Main,
  Hotkey,
  Quick,
}

struct WindowEntry {
  kind: Surface,
  handle: AnyWindowHandle,
  view: WeakEntity<Desktop>,
  visible: bool,
}

#[derive(Default)]
struct Windows {
  registered: HashSet<Surface>,
  manager: Option<GlobalHotKeyManager>,
  opened: Vec<WindowEntry>,
  pending: HashSet<Surface>,
}

impl Global for Windows {}

impl Surface {
  pub fn bounds(self, cx: &App) -> Bounds<Pixels> {
    let (w, h) = match self {
      Self::Main => (1280., 820.),
      Self::Hotkey => (576., 652.),
      Self::Quick => (560., 700.),
    };
    let mut bounds = Bounds::centered(None, size(px(w), px(h)), cx);
    if let Some(display) = cx.primary_display() {
      let screen = display.visible_bounds();
      bounds.size.width = bounds.size.width.min(screen.size.width);
      bounds.size.height = bounds.size.height.min(screen.size.height);
      if self != Self::Main {
        bounds.origin.x =
          (screen.right() - bounds.size.width - px(if self == Self::Hotkey { 12. } else { 40. }))
            .max(screen.left());
        bounds.origin.y = if self == Self::Hotkey {
          (screen.bottom() - bounds.size.height - px(12.)).max(screen.top())
        } else {
          screen.top() + (screen.size.height - bounds.size.height) / 2.
        };
      }
    }
    bounds
  }

  pub fn registered(self, cx: &App) -> bool {
    cx.global::<Windows>().registered.contains(&self)
  }

  pub fn track(self, view: WeakEntity<Desktop>, window: &mut Window, cx: &mut App) {
    let windows = cx.global_mut::<Windows>();
    windows.pending.remove(&self);
    windows.opened.push(WindowEntry {
      kind: self,
      handle: window.window_handle(),
      view: view.clone(),
      visible: true,
    });
    if self == Self::Hotkey {
      shell::pin(window, true);
    }
    if self == Self::Main {
      window.on_window_should_close(cx, move |w, cx| {
        view.update(cx, |app, cx| app.leave_workspace(w, cx)).unwrap_or(true)
      });
    } else {
      window.on_window_should_close(cx, move |w, cx| {
        self.hide(w, cx);
        false
      });
    }
  }

  pub fn hide(self, window: &mut Window, cx: &mut App) {
    if self == Self::Main {
      window.remove_window();
      return;
    }
    let windows = cx.global_mut::<Windows>();
    if let Some(entry) = windows.opened.iter_mut().find(|v| v.kind == self) {
      entry.visible = false;
    }
    shell::show(window, false);
  }

  pub fn toggle(self, backend: Arc<Backend>, thread: Option<String>, cx: &mut App) {
    // Defer updates, as the request may originate in the same window.
    cx.defer(move |cx| {
      let windows = cx.global_mut::<Windows>();
      if let Some(entry) = windows.opened.iter_mut().find(|v| v.kind == self) {
        let show = self == Self::Main || !entry.visible;
        entry.visible = show;
        let view = entry.view.clone();
        let handle = entry.handle;
        let _ = handle.update(cx, move |_, w, cx| {
          shell::show(w, show);
          if show {
            let _ = view.update(cx, |app, cx| {
              if self == Self::Hotkey {
                app.act("newChat", json!([]));
              }
              if let Some(thread) = thread.filter(|id| !id.is_empty()) {
                app.act("ui", json!([{"settingsOpen":false,"navView":"chats"}]));
                app.act("openThread", json!([thread]));
              }
              app.editor.update(cx, |edit, cx| edit.focus(w, cx));
              cx.notify();
            });
          }
        });
      } else if windows.pending.insert(self) {
        crate::open_surface(backend, self, thread, cx);
      }
    });
  }
}

pub fn reopen(cx: &mut App) {
  let Some(windows) = cx.try_global::<Windows>() else {
    return;
  };
  let Some(handle) = windows.opened.iter().find(|w| w.kind == Surface::Main).map(|w| w.handle) else {
    return;
  };
  cx.activate(true);
  let _ = handle.update(cx, |_, window, _| shell::show(window, true));
}

pub fn view_for(handle: AnyWindowHandle, cx: &App) -> Option<WeakEntity<Desktop>> {
  cx.global::<Windows>()
    .opened
    .iter()
    .find(|entry| entry.handle == handle)
    .map(|entry| entry.view.clone())
}

pub fn install(backend: &Arc<Backend>, preview: bool, cx: &mut App) {
  cx.set_global(Windows::default());
  // Resolve app keys before GPUI dispatches Enter/Tab to a text field.
  // Otherwise accepting a mention can also submit the conversation.
  cx.intercept_keystrokes(|event, window, cx| {
    if event.input_preference == InputPreference::CharacterInput {
      return;
    }
    let view = view_for(window.window_handle(), cx);
    if let Some(view) = view {
      let _ = view.update(cx, |app, cx| app.key_down(&event.keystroke, window, cx));
    }
  })
  .detach();
  cx.on_window_closed(|cx, id| {
    let windows = cx.global_mut::<Windows>();
    windows.opened.retain(|v| v.handle.window_id() != id);
    if !windows.opened.iter().any(|v| v.kind == Surface::Main) {
      cx.quit();
    }
  })
  .detach();
  if preview {
    return;
  }
  let Ok(manager) = GlobalHotKeyManager::new() else {
    return;
  };
  let (tx, rx) = async_channel::unbounded();
  let bindings = [
    (HotKey::new(Some(CMD_OR_CTRL | Keys::SHIFT), Code::Space), Surface::Hotkey),
    (HotKey::new(Some(CMD_OR_CTRL | Keys::ALT), Code::KeyN), Surface::Quick),
  ];
  GlobalHotKeyEvent::set_event_handler(Some(move |event: GlobalHotKeyEvent| {
    if event.state() == HotKeyState::Pressed
      && let Some((_, kind)) = bindings.iter().find(|(key, _)| key.id() == event.id())
    {
      let _ = tx.try_send(*kind);
    }
  }));
  let windows = cx.global_mut::<Windows>();
  for (key, kind) in bindings {
    if manager.register(key).is_ok() {
      windows.registered.insert(kind);
    }
  }
  windows.manager = Some(manager);
  let backend = Arc::downgrade(backend);
  cx.spawn(async move |cx| {
    while let Ok(kind) = rx.recv().await {
      let Some(backend) = backend.upgrade() else {
        break;
      };
      cx.update(|cx| kind.toggle(backend, None, cx));
    }
  })
  .detach();
}

impl Desktop {
  pub fn compact_view(&self, win: &mut Window, cx: &Cx) -> Div {
    let c = self.colors;
    let hotkey = self.surface == Surface::Hotkey;
    let active = !self.active().is_empty();
    let heading = if active && hotkey {
      self.title()
    } else if active {
      self.t("Chat")
    } else {
      self.t("New chat")
    };
    let mut header = row()
      .h(ui_size(if hotkey { 36. } else { 40. }))
      .pl(ui_size(16.))
      .pr(ui_size(8.))
      .gap(ui_size(2.))
      .flex_none()
      .child(crate::shell::draggable(
        label(heading)
          .flex_1()
          .h_full()
          .flex()
          .items_center()
          .text_color(if hotkey { c.muted } else { c.fg })
          .text_size(ui_size(if hotkey { 14. } else { 13. })),
      ));
    if hotkey {
      header = header
        .child(self.tool("top", "IconPip", cmd("pin-window"), cx).text_color(if self.pinned {
          c.fg
        } else {
          c.faint
        }))
        .child(self.tool("minimize-hotkey", "IconMinus", cmd("close"), cx));
    } else {
      header = header.child(self.tool("open-app", "Maximize2", cmd("show-main"), cx)).child(self.tool(
        "hide-quick",
        "IconX",
        cmd("close"),
        cx,
      ));
    }
    let mut body = column()
      .size_full()
      .min_h_0()
      .overflow_hidden()
      .bg(if hotkey { c.raised } else { c.surface })
      .child(header);
    if !self.ready() {
      body = body.child(
        space().flex().justify_center().items_center().text_color(c.muted).child(self.t("Starting…")),
      );
    } else if active {
      if hotkey {
        body = body.child(
          row().px(ui_size(12.)).child(
            self
              .button("back-to-recent", cmd("newChat"), cx)
              .text_color(c.accent)
              .text_size(ui_size(12.))
              .child(icon("ArrowLeft", 12.))
              .child(self.t("New chat")),
          ),
        );
      }
      body = body.child(self.conversation_view(win, cx));
    } else {
      if !hotkey {
        let mut tabs =
          column().px(ui_size(12.)).gap(ui_size(1.)).pb(ui_size(8.)).border_b_1().border_color(c.light);
        for (name, glyph) in [
          ("Review", "IconReview"),
          ("Terminal", "IconPanelTerminal"),
          ("Browser", "IconPanelBrowser"),
          ("Files", "IconPanelFiles"),
          ("Side chat", "IconSideChat"),
        ] {
          tabs = tabs.child(
            self
              .button(name, cmd("newChat"), cx)
              .justify_start()
              .gap(ui_size(10.))
              .h(ui_size(32.))
              .text_size(ui_size(13.))
              .child(icon(glyph, 15.).text_color(c.muted))
              .child(self.t(name)),
          );
        }
        body = body.child(tabs);
      }
      let mut recent = column()
        .id("recents")
        .flex_1()
        .min_h_0()
        .overflow_y_scroll()
        .py(ui_size(8.))
        .px(ui_size(if hotkey { 6. } else { 12. }));
      if hotkey {
        recent = recent.child(space());
      }
      recent = recent.child(
        div()
          .px(ui_size(8.))
          .pb(ui_size(4.))
          .text_size(ui_size(12.))
          .text_color(c.muted)
          .child(self.t("Recent chats")),
      );
      for thread in self.state["recentThreads"].list().iter().take(3) {
        let id = thread["id"].text();
        let name = thread["name"].as_str().map(str::to_owned).unwrap_or_else(|| self.t("New chat"));
        let mut at = thread["at"].as_i64().unwrap_or_default();
        if at > 1_000_000_000_000 {
          at /= 1000;
        }
        let elapsed = chrono::Utc::now().timestamp() - at;
        let age = match elapsed {
          ..60 if hotkey => "now".into(),
          ..3600 if hotkey => format!("{}m", elapsed / 60),
          ..86400 if hotkey => format!("{}h", elapsed / 3600),
          86400..604800 => format!("{}d", elapsed / 86400),
          _ => chrono::DateTime::from_timestamp(at, 0)
            .map(|t| t.with_timezone(&chrono::Local).format("%b %e").to_string())
            .unwrap_or_default(),
        };
        recent = recent.child(
          self
            .button(id.to_owned(), run("openThread", json!([id])), cx)
            .justify_start()
            .h(ui_size(if hotkey { 36. } else { 32. }))
            .text_size(ui_size(if hotkey { 14. } else { 13. }))
            .child(label(name).flex_1())
            .child(div().text_color(c.faint).text_size(ui_size(12.)).child(age)),
        );
      }
      if hotkey || self.state["recentThreads"].list().len() > 3 {
        recent = recent.child(
          self
            .button("see-all", cmd("show-main"), cx)
            .justify_start()
            .h(ui_size(34.))
            .text_color(c.muted)
            .child(self.t("See all")),
        );
      }
      body = body.child(recent).child(self.composer(cx));
    }
    if hotkey {
      column()
        .size_full()
        .p(ui_size(8.))
        .child(body.rounded(ui_size(20.)).border_1().border_color(c.border).shadow(shadow(c.dark)))
    } else {
      body
    }
  }
}
