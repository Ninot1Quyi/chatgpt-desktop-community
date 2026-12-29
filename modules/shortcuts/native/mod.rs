use crate::desktop::*;
pub mod windows;

pub struct Shortcuts {
  pub search: Entity<InputState>,
  pub capture: Option<String>,
  pub selected: usize,
  pub scroll: ScrollHandle,
}
impl Shortcuts {
  pub fn new(win: &mut Window, cx: &mut Cx) -> Self {
    let search = cx.new(|cx| InputState::new(win, cx));
    cx.subscribe(&search, |_, _, _: &InputEvent, cx| cx.notify()).detach();
    Self { search, capture: None, selected: 0, scroll: ScrollHandle::new() }
  }
}

fn matches(accel: &str, stroke: &Keystroke) -> bool {
  let mods = stroke.modifiers;
  if accel.is_empty() || accel.starts_with("Mouse ") {
    return false;
  }
  let key = accel.rsplit('+').next().unwrap_or("").trim_start_matches(['⌘', '⌃', '⌥', '⇧']);
  let key = match key {
    "↵" => "enter",
    "Esc" => "escape",
    key => key,
  };
  mods.control == (accel.contains("Ctrl+") || accel.contains('⌃'))
    && mods.platform == (accel.contains("Cmd+") || accel.contains('⌘'))
    && mods.alt == (accel.contains("Alt+") || accel.contains('⌥'))
    && mods.shift == (accel.contains("Shift+") || accel.contains('⇧'))
    && stroke.key.eq_ignore_ascii_case(key)
}

// The command list is ordered. For example, Ctrl+Tab checks recent chats
// before the next tab, even when no earlier chat is available.
fn binding(bindings: &Value, stroke: &Keystroke) -> Option<(&'static str, bool)> {
  strings()["COMMANDS"].list().iter().find_map(|entry| {
    let id = entry[0].text();
    let primary = bindings[id].as_str().unwrap_or(entry[2].text());
    (matches(primary, stroke) || entry[4].list().iter().any(|s| matches(s.text(), stroke)))
      .then_some((id, primary == entry[2].text()))
  })
}

impl Desktop {
  pub fn shortcut(&self, id: &str) -> Option<Intent> {
    let writable = !self.state["chat"]["readOnly"].flag();
    let active = !self.active().is_empty();
    Some(match id {
      "newChat" => cmd("newChat"),
      "newStandaloneChat" => cmd("standalone"),
      "quickChat" => cmd("quick-chat"),
      "settings" => cmd("settings"),
      "closeWindow" => cmd("close"),
      "commandMenu" => cmd("commands"),
      "archiveChat" if writable && active => run("archiveThread", json!([self.active()])),
      "openInNewWindow" if active => command("openWindow", json!(self.active())),
      "renameChat" if writable && active => {
        command("rename", json!({"id":self.active(),"name":self.title()}))
      }
      "togglePin" if writable && !self.cwd().is_empty() => {
        run("togglePinnedProject", json!([self.cwd()]))
      }
      "nextRecentChat" if self.state["recent"].is_string() => {
        run("openThread", json!([self.state["recent"]]))
      }
      "nextTab" => {
        let names = ["chats", "pull-requests", "scheduled", "sites", "plugins"];
        let next =
          names.iter().position(|n| self.ui()["navView"] == *n).map_or(0, |i| (i + 1) % names.len());
        command("navigate", json!(names[next]))
      }
      "toggleSidebar" => set(json!({"sidebarOpen":!self.ui()["sidebarOpen"].flag()})),
      "toggleSidePanel" => cmd("right"),
      "toggleBottomPanel" if self.ui()["terminalLocation"] == "right" => Intent::Panel("terminal"),
      "toggleBottomPanel" => self.toggle_bottom(),
      "findInThread" => cmd("find"),
      "openFilesTab" => Intent::Panel("files"),
      "openBrowserTab" | "focusBrowserAddress" => Intent::Panel("browser"),
      "openSideChatTab" => Intent::Panel("sidechat"),
      "openReviewTab" => Intent::Panel("review"),
      "back" => run("goBack", json!([])),
      "forward" => run("goForward", json!([])),
      _ => return None,
    })
  }

  pub fn key_down(&mut self, stroke: &Keystroke, window: &mut Window, cx: &mut Cx) {
    if self.inspector {
      if matches!(stroke.key.as_str(), "escape" | "f12") {
        self.trigger(cmd("devtools"), Point::default(), window, cx);
      }
      window.prevent_default();
      cx.stop_propagation();
      return;
    }
    if self.history_key(&stroke.key, window, cx) || self.picker_key(stroke) {
      window.prevent_default();
      cx.stop_propagation();
      cx.notify();
      return;
    }
    if self.compose.preview.is_some() {
      match stroke.key.as_str() {
        "escape" => self.compose.preview = None,
        "+" | "=" | "add" => self.zoom_preview(true, window),
        "-" | "_" | "subtract" => self.zoom_preview(false, window),
        _ => {}
      }
      cx.notify();
      window.prevent_default();
      cx.stop_propagation();
      return;
    }
    if self.suggestion_key(stroke, window, cx) {
      window.prevent_default();
      cx.stop_propagation();
      cx.notify();
      return;
    }
    if let Some(id) = self.shortcuts.capture.as_deref() {
      if stroke.key == "escape" {
        self.shortcuts.capture = None;
      } else if stroke.modifiers.modified()
        && !matches!(stroke.key.as_str(), "shift" | "control" | "alt" | "cmd" | "super" | "meta")
      {
        let key = match stroke.key.as_str() {
          "space" => " ",
          "enter" => "Enter",
          "tab" => "Tab",
          "up" => "ArrowUp",
          "down" => "ArrowDown",
          "left" => "ArrowLeft",
          "right" => "ArrowRight",
          key => key,
        };
        let m = stroke.modifiers;
        self.act("captureBinding",json!([id,{"key":key,"code":"","ctrlKey":m.control,"shiftKey":m.shift,"altKey":m.alt,"metaKey":m.platform}]));
        self.shortcuts.capture = None;
      }
      cx.stop_propagation();
      window.prevent_default();
      cx.notify();
      return;
    }
    if self.modal.as_ref().is_some_and(|(k, _)| k == "commands")
      && matches!(stroke.key.as_str(), "up" | "down")
    {
      self.shortcuts.selected = if stroke.key == "up" {
        self.shortcuts.selected.saturating_sub(1)
      } else {
        (self.shortcuts.selected + 1).min(self.data("matches").list().len().saturating_sub(1))
      };
      self.shortcuts.scroll.scroll_to_item(self.shortcuts.selected);
      cx.stop_propagation();
      window.prevent_default();
      cx.notify();
      return;
    }
    if self.profile_window.is_some() {
      if stroke.key == "escape" {
        self.profile_window = None;
        cx.notify();
      }
      cx.stop_propagation();
      return;
    }
    if self.panels.current == "files"
      && self.ui()["rightOpen"].flag()
      && !self.ui()["settingsOpen"].flag()
      && stroke.key == "s"
      && (stroke.modifiers.platform || stroke.modifiers.control)
      && self.modal.is_none()
      && self.editor_dirty(cx)
    {
      self.file_command("save", &Value::Null, window, cx);
      cx.stop_propagation();
      window.prevent_default();
      return;
    }
    if self.terminal_key(stroke, window, cx) {
      cx.stop_propagation();
      window.prevent_default();
      return;
    }
    if stroke.key == "escape" {
      if self.popup.as_ref().is_some_and(|p| p.name == "cwd") {
        self.editor.update(cx, |s, cx| s.focus(window, cx));
      }
      if self.popup.take().is_none() {
        if self.modal.is_some() || self.state["pendingChatRemoval"].is_object() {
          self.trigger(cmd("dismiss"), Point::default(), window, cx);
        } else if self.state["catalogDetail"].is_object() {
          self.act("catalog", json!(["close"]));
        } else if self.surface != Surface::Main {
          self.surface.hide(window, cx);
        } else if self.ui()["settingsOpen"].flag() {
          self.trigger(cmd("back"), Point::default(), window, cx);
        } else if self.ui()["outputsOpen"].flag() {
          self.act("ui", json!([{"outputsOpen":false}]));
        } else if self.find.open {
          self.find_action("find-close", window, cx);
        } else if self.search_open {
          self.clear_search(window, cx);
        } else if self.state["chat"]["activeTurnId"].is_string() {
          self.act("interrupt", json!([]));
        } else {
          return;
        }
      }
      cx.stop_propagation();
      cx.notify();
      return;
    }
    if self.modal.is_some() || self.state["pendingChatRemoval"].is_object() {
      return;
    }
    if stroke.modifiers.modified()
      && let Some((id, default)) = binding(&self.state["bindings"], stroke)
    {
      if id == "quickChat" && default && Surface::Quick.registered(cx) {
        return;
      }
      if let Some(action) = self.shortcut(id) {
        self.trigger(action, Point::default(), window, cx);
      }
      cx.stop_propagation();
      window.prevent_default();
      return;
    }
    if (stroke.key == "f12" && !stroke.modifiers.modified())
      || matches("Ctrl+R", stroke)
      || matches("⌘R", stroke)
    {
      self.trigger(
        cmd(if stroke.key == "f12" { "devtools" } else { "reload-window" }),
        Point::default(),
        window,
        cx,
      );
      cx.stop_propagation();
      window.prevent_default();
      return;
    }
    if !stroke.modifiers.alt && (stroke.modifiers.control || stroke.modifiers.platform) {
      let direction = match stroke.key.as_str() {
        "=" | "+" | "add" => Some("in"),
        "-" | "_" | "subtract" => Some("out"),
        "0" => Some("reset"),
        _ => None,
      };
      if let Some(direction) = direction {
        self.trigger(command("zoom", json!(direction)), Point::default(), window, cx);
        cx.stop_propagation();
        window.prevent_default();
        return;
      }
    }
    if (matches("Ctrl+Shift+Space", stroke) || matches("⇧⌘Space", stroke))
      && !Surface::Hotkey.registered(cx)
    {
      self.trigger(cmd("hotkey"), Point::default(), window, cx);
      cx.stop_propagation();
      window.prevent_default();
    }
  }
}

#[cfg(test)]
mod tests {
  use super::{Keystroke, binding, json};

  #[test]
  fn rename_recent_chat_and_remapped_keys_take_precedence() {
    let press = |key: &'static str| Keystroke::parse(key).unwrap();
    let defaults = json!({});
    assert_eq!(binding(&defaults, &press("ctrl-r")), Some(("renameChat", true)));
    assert_eq!(binding(&defaults, &press("ctrl-tab")), Some(("nextRecentChat", true)));
    let custom = json!({"renameChat":"Ctrl+↵","nextRecentChat":"⌘E"});
    assert_eq!(binding(&custom, &press("ctrl-r")), None);
    assert_eq!(binding(&custom, &press("ctrl-enter")), Some(("renameChat", false)));
    assert_eq!(binding(&custom, &press("ctrl-tab")), Some(("nextTab", true)));
    assert_eq!(binding(&custom, &press("cmd-e")), Some(("nextRecentChat", false)));
  }
}
