use super::*;
use std::{cell::Cell, rc::Rc, time::Duration};

pub type Entry = (String, String, Intent, bool);

pub struct Flyout {
  name: &'static str,
  value: Value,
  anchor: Bounds<Pixels>,
  hovered: bool,
  leave: Option<Task<()>>,
}

fn flyout_origin(rect: Bounds<Pixels>, size: Size<Pixels>, count: usize, scale: f32) -> Point<Pixels> {
  let width = 210. * scale;
  let right = f32::from(rect.right()) + 2. * scale;
  let left = if right + width > f32::from(size.width) - 8. {
    f32::from(rect.left()) - width - 2. * scale
  } else {
    right
  };
  let top =
    (f32::from(rect.top()) - 4. * scale).min(f32::from(size.height) - (count as f32 * 32. + 16.) * scale);
  point(px(left.max(8.)), px(top.max(8.)))
}

fn caption_items(name: &str) -> (&'static [&'static str], &'static [usize]) {
  match name {
    "File" => (&["Ctrl+N", "Ctrl+,", "Ctrl+W"], &[2]),
    "Edit" => (&["Ctrl+Z", "Ctrl+Y", "Ctrl+X", "Ctrl+C", "Ctrl+V", "Ctrl+A"], &[2, 5]),
    "View" => {
      (&["Ctrl+B", "Ctrl+Alt+B", "Ctrl+J", "Ctrl+=", "Ctrl+-", "Ctrl+0", "Ctrl+R", "F12"], &[3, 6])
    }
    _ => (&[], &[]),
  }
}

impl Desktop {
  fn entries(&self, name: &str, v: &Value) -> Vec<Entry> {
    let mut result = vec![];
    let mut add = |glyph: &str, text: &str, intent: Intent, checked: bool| {
      result.push((glyph.into(), self.t(text), intent, checked));
    };
    let s = &self.state;
    match name {
      "plugin-options" => {
        if let Some(url) = v["shareUrl"].as_str() {
          add("Share", "Share", command("copy", json!(url)), false);
        }
        if let Some(path) = v["path"].as_str().filter(|s| !s.is_empty()) {
          add("Folder", "Show in folder", run("api", json!(["showItemInFolder", path])), false);
        }
        if !self.ui()["settingsOpen"].flag() {
          add("Settings", "Manage", command("settings", json!("plugins")), false);
        }
        if v["installed"].flag() {
          add("Trash2", "Uninstall from Codex", command("uninstall", v.clone()), false);
        }
      }
      "pr-status" => {
        for (id, title) in
          [("all", "All states"), ("OPEN", "Open"), ("MERGED", "Merged"), ("CLOSED", "Closed")]
        {
          add("", title, command("pr-status", json!(id)), self.nav.status == id);
        }
      }
      "File" => {
        add("SquarePen", "New chat", cmd("newChat"), false);
        add("Settings", "Settings", cmd("settings"), false);
        add("X", "Close window", cmd("close"), false);
      }
      "Edit" => {
        for (glyph, label) in [
          ("Undo2", "Undo"),
          ("Redo2", "Redo"),
          ("Scissors", "Cut"),
          ("Copy", "Copy"),
          ("Clipboard", "Paste"),
          ("SquareDashed", "Select all"),
        ] {
          add(glyph, label, command("edit", json!(label)), false);
        }
      }
      "View" => {
        add(
          "PanelLeft",
          "Toggle sidebar",
          set(json!({"settingsOpen":false,"sidebarOpen":!self.ui()["sidebarOpen"].flag()})),
          false,
        );
        add(
          "PanelRight",
          "Toggle side panel",
          set(json!({"settingsOpen":false,"rightOpen":!self.ui()["rightOpen"].flag()})),
          false,
        );
        add(
          "PanelBottom",
          "Toggle bottom panel",
          set(json!({"settingsOpen":false,"bottomOpen":!self.ui()["bottomOpen"].flag()})),
          false,
        );
        add("ZoomIn", "Zoom in", command("zoom", json!("in")), false);
        add("ZoomOut", "Zoom out", command("zoom", json!("out")), false);
        add("Scan", "Reset zoom", command("zoom", json!("reset")), false);
        add("RefreshCw", "Reload", cmd("reload-window"), false);
        add("SquareTerminal", "Toggle developer tools", cmd("devtools"), false);
      }
      "Help" => {
        add(
          "BookOpen",
          "Documentation",
          run("api", json!(["openExternal", "https://developers.openai.com/codex/"])),
          false,
        );
      }
      "profile" => {
        add("Camera", self.avatar_action(), cmd("choose-avatar"), false);
        if self.local_avatar.is_some() {
          add("Trash2", "Remove avatar", run("setLocalAvatar", json!([null])), false);
        }
        add("IconUsage", "Codex usage remaining", command("settings", json!("usage")), false);
        if s["updateStatus"]["manualDownload"].flag() {
          add("IconRefresh", "Updates", set(json!({"updatesOpen":true})), false);
        }
        add("IconGlobe", "Provider", cmd("provider"), false);
        add("IconGear", "Settings", cmd("settings"), false);
        add("IconLogout", "Log out", cmd("logout"), false);
      }
      "project" => {
        let id = &v["id"];
        let local = v["kind"] == "local" && v["path"].is_string();
        if local {
          add(
            "IconPlus",
            &self.t("New chat in {project}").replace("{project}", v["name"].text()),
            run("project", json!([id])),
            false,
          );
        }
        add(
          "IconPin",
          if v["pinned"].flag() { "Unpin project" } else { "Pin project" },
          run("togglePinnedProjectId", json!([id])),
          false,
        );
        if local && !v["standalone"].flag() {
          add("IconBranch", "Manage repositories", command("repositories", v.clone()), false);
        }
        add("IconPencil", "Rename project", command("renameProject", v.clone()), false);
        if local {
          add(
            "IconFolder",
            strings()["revealInFileManager"].text(),
            run("api", json!(["showItemInFolder", v["path"]])),
            false,
          );
        }
        add("IconTrash", "Remove project from sidebar", command("remove-project", v.clone()), false);
      }
      "thread" | "conversation" => {
        let sidebar = name == "thread";
        let thread = if sidebar {
          v.clone()
        } else {
          let mut thread = s["chat"]["thread"].clone();
          if !thread.is_object() {
            thread = json!({});
          }
          thread["id"] = json!(self.active());
          thread["name"] = json!(self.title());
          thread["source"] = s["threadSource"].clone();
          thread
        };
        let id = &thread["id"];
        let external = thread["source"].as_str().is_some_and(|s| s != "codex");
        let pinned = s["pinnedThreadIds"].list().contains(id);
        if sidebar {
          add("IconPencil", "Rename chat", command("rename", thread.clone()), false);
        }
        add(
          if sidebar { "IconPin" } else { "" },
          if pinned { "Unpin chat" } else { "Pin chat" },
          run("togglePinnedThread", json!([id])),
          false,
        );
        if sidebar {
          add("IconFolder", "Move to project", command("move", thread.clone()), false);
        } else if !external {
          add("", "Rename chat", command("rename", thread.clone()), false);
        }
        let immediate = sidebar || external;
        let archive =
          if immediate { run("archiveThread", json!([id])) } else { command("archive", thread.clone()) };
        let remove = run("requestChatRemoval", json!([thread]));
        if !sidebar {
          add("", "Archive chat", archive.clone(), false);
          add("", "Remove from this app", remove.clone(), false);
        }
        if external {
          let reveal = if thread["path"].is_string() {
            run("api", json!(["showItemInFolder", thread["path"]]))
          } else {
            Intent::Disabled
          };
          add("", strings()["revealInFileManager"].text(), reveal, false);
          let copy = |prop: &str| {
            if thread[prop].is_string() {
              command("copy", thread[prop].clone())
            } else {
              Intent::Disabled
            }
          };
          if sidebar {
            add("", "Copy session ID", copy("sessionId"), false);
          }
          add("", "Copy working directory", copy("cwd"), false);
          if !sidebar {
            add("", "Copy session ID", copy("sessionId"), false);
            add("", "Copy as Markdown", cmd("copy-markdown"), false);
          }
        }
        if sidebar {
          add("IconArchive", "Archive chat", archive, false);
          add("IconTrash", "Remove from this app", remove, false);
        } else if !external {
          add("", "Open side chat", Intent::Panel("sidechat"), false);
          add("", "Copy", Intent::Menu("copy-thread", thread.clone()), false);
          add("", "Continue in…", menu("continue-thread"), false);
          add("", "Open in new window", command("openWindow", id.clone()), false);
        }
      }
      "copy-thread" => {
        let id = &v["id"];
        add(
          "",
          "Copy working directory",
          if v["cwd"].is_string() { command("copy", v["cwd"].clone()) } else { Intent::Disabled },
          false,
        );
        add("", "Copy session ID", command("copy", id.clone()), false);
        add("", "Copy deeplink", command("copy", json!(format!("codex://local/{}", id.text()))), false);
        add("", "Copy as Markdown", cmd("copy-markdown"), false);
      }
      "continue-thread" => {
        let can = s["canSwitchAgent"].flag() && !self.active().is_empty();
        add(
          "",
          "New chat",
          if can { run("forkConversation", json!([])) } else { Intent::Disabled },
          false,
        );
        let git = &s["chat"]["thread"]["gitInfo"];
        let worktree = can && (git["originUrl"].is_string() || git["branch"].is_string());
        add(
          "",
          "New worktree",
          if worktree {
            command("worktree", json!({"name":self.title(),"id":self.active()}))
          } else {
            Intent::Disabled
          },
          false,
        );
      }
      "open-in" => {
        add("CodeXml", "Open in VS Code", cmd("editor"), false);
        add(
          "Folder",
          strings()["revealInFileManager"].text(),
          run("api", json!(["showItemInFolder", self.cwd()])),
          false,
        );
        add("Copy", "Copy path", command("copy", json!(self.cwd())), false);
      }
      "approval-scope" => {
        add(
          "Shield",
          "Allow for session",
          run("answerApproval", json!([v["reqId"], "acceptForSession"])),
          false,
        );
        if v["kind"] == "command" && !v["raw"]["proposedExecpolicyAmendment"].list().is_empty() {
          add(
            "ShieldCheck",
            "Allow similar commands",
            run("answerApproval", json!([v["reqId"], "acceptWithAmendment"])),
            false,
          );
        }
      }
      "message" => {
        add("Copy", "Copy", command("copy", v["text"].clone()), false);
        add("Quote", "Quote", command("quote", v["text"].clone()), false);
        if s["canSwitchAgent"].flag() {
          add("GitFork", "Continue in new chat from here", command("branch", v["index"].clone()), false);
        }
      }
      "browser-menu" => {
        add("ZoomIn", "Zoom in", command("browser-zoom", json!(10)), false);
        add(
          "Maximize2",
          &format!("{} ({}%)", self.t("Reset zoom"), self.panels.web.zoom),
          command("browser-zoom", json!(0)),
          false,
        );
        add("ZoomOut", "Zoom out", command("browser-zoom", json!(-10)), false);
      }
      "tabs" => {
        for action in s["panelActions"]["menu"].list() {
          if let Some(&(k, n, g)) =
            crate::workspace_panels::KINDS.iter().find(|(id, _, _)| action["kind"] == *id)
          {
            add(g, n, Intent::Panel(k), false);
          }
        }
        for file in s["suggested"].list() {
          add("IconFile", file["name"].text(), command("read-in-panel", file["full"].clone()), false);
        }
      }
      _ => return self.setting_entries(name, v),
    }
    result
  }

  fn show_flyout(&mut self, name: &'static str, value: &Value, anchor: Bounds<Pixels>, cx: &mut Cx) {
    if let Some(popup) = self.popup.as_mut() {
      popup.flyout = Some(Flyout { name, value: value.clone(), anchor, hovered: false, leave: None });
      cx.notify();
    }
  }
  fn hover_flyout(&mut self, name: &str, inside: Option<bool>, cx: &mut Cx) {
    let Some(flyout) = self.popup.as_mut().and_then(|p| p.flyout.as_mut()).filter(|f| f.name == name)
    else {
      return;
    };
    // Either hover handler may run first when the pointer goes directly
    // from a trigger into its flyout within a single mouse event.
    if let Some(inside) = inside {
      flyout.hovered = inside;
    }
    // Dropping the pending task cancels the close when the pointer crosses
    // the two-pixel gap or returns to the parent row.
    flyout.leave = (!flyout.hovered).then(|| {
      cx.spawn(async move |this, cx| {
        cx.background_executor().timer(Duration::from_millis(180)).await;
        let _ = this.update(cx, |app, cx| {
          if let Some(popup) = app.popup.as_mut() {
            popup.flyout = None;
            cx.notify();
          }
        });
      })
    });
  }

  fn flyout_trigger(&self, i: usize, name: &'static str, value: Value, cx: &Cx) -> Button {
    let anchor = Rc::new(Cell::new(Bounds::default()));
    let paint = anchor.clone();
    let hover = anchor.clone();
    let payload = value.clone();
    row()
      .id(("flyout-trigger", i))
      .relative()
      .flex_none()
      .cursor_pointer()
      .child(canvas(|_, _, _| (), move |rect, _, _, _| paint.set(rect)).absolute().inset_0())
      .on_hover(cx.listener(move |app, inside: &bool, _, cx| {
        if *inside {
          app.show_flyout(name, &payload, hover.get(), cx);
        } else {
          app.hover_flyout(name, None, cx);
        }
      }))
      .on_click(cx.listener(move |app, _, _, cx| {
        cx.stop_propagation();
        app.show_flyout(name, &value, anchor.get(), cx);
      }))
  }

  fn flyout_view(&self, flyout: &Flyout, size: Size<Pixels>, cx: &Cx) -> AnyElement {
    let c = self.colors;
    let name = flyout.name;
    let entries = self.entries(name, &flyout.value);
    let origin = flyout_origin(flyout.anchor, size, entries.len(), self.ui_scale());
    let mut list = column()
      .id(name)
      .absolute()
      .left(origin.x)
      .w(ui_size(210.))
      .max_w(size.width - px(16.))
      .max_h(size.height - px(16.))
      .overflow_y_scroll()
      .bg(c.raised)
      .rounded(ui_size(15.))
      .p(ui_size(4.))
      .shadow(shadow(c.dark))
      .occlude()
      .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
      .on_hover(cx.listener(move |app, inside: &bool, _, cx| app.hover_flyout(name, Some(*inside), cx)));
    for (i, (_, title, action, _)) in entries.into_iter().enumerate() {
      let disabled = matches!(action, Intent::Disabled);
      list = list.child(
        self
          .control(format!("child-{i}"), action, cx)
          .when(!disabled, |entry| entry.hover(move |s| s.bg(c.hover)))
          .when(disabled, |entry| entry.cursor_default().opacity(0.4))
          .justify_start()
          .h(ui_size(28.57))
          .px(ui_size(8.))
          .rounded(ui_size(12.5))
          .text_size(ui_size(13.))
          .child(label(title)),
      );
    }
    self.popover(list, name, origin.y, cx)
  }

  pub fn popover(&self, view: Stateful<Div>, name: &str, y: Pixels, cx: &Cx) -> AnyElement {
    if self.reduce_motion(cx) {
      return view.top(y).into_any_element();
    }
    let offset = px(4. * self.ui_scale());
    let animation =
      Animation::new(Duration::from_millis(150)).with_easing(|t| cubic_bezier(t, [0.19, 1., 0.22, 1.]));
    view
      .with_animation(SharedString::from(format!("popover-{name}")), animation, move |view, p| {
        view.opacity(p).top(y - offset * (1. - p))
      })
      .into_any_element()
  }

  pub fn popup_view(&self, window: &Window, cx: &Cx) -> Stateful<Div> {
    let c = self.colors;
    let popup = self.popup.as_ref().unwrap();
    if popup.name == "model" {
      return self.model_menu(window, cx);
    }
    if popup.name == "permission" {
      return self.permission_menu(window, cx);
    }
    if popup.name == "plus" {
      return self.add_menu(window, cx);
    }
    if popup.name == "cwd" {
      return self.project_menu(window, cx);
    }
    let entries = self.entries(popup.name, &popup.value);
    let size = window.viewport_size();
    let scale = self.ui_scale();
    let anchor = CAPTION_MENUS
      .iter()
      .position(|&n| n == popup.name)
      .map(|i| self.sidebar_state.menu_anchors[i].get());
    let caption = anchor.is_some();
    let (hints, separators) = caption_items(popup.name);
    let tabs = self.state["panelActions"]["menu"].list();
    let suggested = popup.name == "tabs" && !self.state["suggested"].list().is_empty();
    let breaks = match popup.name {
      "profile" => vec![entries.len().saturating_sub(2)],
      "project" => vec![entries.len().saturating_sub(1)],
      "thread" if entries.len() > 5 => vec![3, 6],
      "thread" => vec![3],
      "conversation" if self.state["threadSource"] == "codex" => vec![4, 7],
      "conversation" => vec![3, 4],
      "tabs" if suggested => vec![tabs.len()],
      _ => separators.to_vec(),
    };
    let (row_h, pad, w) = if caption
      || matches!(
        popup.name,
        "profile" | "project" | "thread" | "conversation" | "copy-thread" | "continue-thread"
      ) {
      (28.57, 4., 220.)
    } else {
      (32., 6., 244.)
    };
    let width = (w * scale).min(f32::from(size.width) - 16.);
    let extra = if suggested { 28. } else { 0. };
    let height = ((entries.len() as f32 * row_h + 2. * pad + breaks.len() as f32 * 9. + extra) * scale)
      .min(f32::from(size.height) * 0.66);
    let row_menu = matches!(popup.name, "thread" | "project");
    let button = match popup.name {
      "profile" => Some(self.sidebar_state.profile_anchor.get()),
      "conversation" => Some(self.sidebar_state.conversation_anchor.get()),
      _ if row_menu => Some(self.sidebar_state.row_anchor),
      _ => None,
    }
    .filter(|r| r.size.width > px(0.));
    let left = if let Some(rect) = button {
      if row_menu { f32::from(rect.right()) - width + 1. } else { f32::from(rect.left()) + 1. }
    } else {
      anchor.map_or(f32::from(popup.point.x) - 14. * scale, |a| f32::from(a.left()))
    };
    let x = left.clamp(8., (f32::from(size.width) - width - 8.).max(8.));
    let py = f32::from(popup.point.y);
    let bar = anchor.map_or(0., |a| f32::from(a.bottom()) + 3. * scale);
    let below = button.map_or(py + 8., |r| f32::from(r.bottom()) + 1.);
    let above = button.map_or(py - 10., |r| f32::from(r.top()) - 1.);
    let y = if caption {
      0.
    } else if below + height > f32::from(size.height) - 8. {
      (above - height).max(8.)
    } else {
      below
    };
    let mut list = column()
      .id("dropdown-list")
      .absolute()
      .left(px(x))
      .top(px(y))
      .w(px(width))
      .max_h(px(height))
      .overflow_y_scroll()
      .bg(c.raised)
      .rounded(ui_size(15.))
      .p(ui_size(pad))
      .shadow(shadow(c.dark))
      .occlude()
      .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation());
    for (i, (glyph, title, action, checked)) in entries.into_iter().enumerate() {
      if breaks.contains(&i) {
        list = list.child(div().flex_none().h(ui_size(1.)).my(ui_size(4.)).bg(c.light));
        if suggested {
          list = list.child(
            row()
              .flex_none()
              .h(ui_size(28.))
              .pl(ui_size(10.))
              .text_size(ui_size(12.))
              .text_color(c.muted)
              .child(self.t("Suggested")),
          );
        }
      }
      let binding = match (popup.name, &action) {
        ("profile", Intent::Command("settings", v)) if v.is_null() => Some("settings"),
        ("conversation", Intent::State("togglePinnedThread", _)) => Some("togglePin"),
        ("conversation", Intent::Command("rename", _)) => Some("renameChat"),
        ("conversation", Intent::Command("archive", _) | Intent::State("archiveThread", _)) => {
          Some("archiveChat")
        }
        ("conversation", Intent::Panel("sidechat")) => Some("openSideChatTab"),
        _ => None,
      };
      let hint = if popup.name == "tabs" {
        tabs.get(i).and_then(|a| a["hint"].as_str())
      } else if let Some(id) = binding {
        self.state["bindings"][id].as_str()
      } else {
        hints.get(i).copied()
      };
      let manual = self.state["updateStatus"]["manualDownload"].flag();
      let show_count =
        popup.name == "profile" && manual && glyph == "IconRefresh" && self.available_updates() > 0;
      let show_agents =
        popup.name == "profile" && !manual && glyph == "IconGlobe" && self.available_updates() > 0;
      let danger =
        matches!(&action, Intent::Command("remove-project", _) | Intent::State("requestChatRemoval", _));
      let disabled = matches!(action, Intent::Disabled);
      let symbol = if ["codex", "claude", "kimi", "antigravity"].contains(&glyph.as_str()) {
        agent_icon(&glyph, 16., c.sub)
      } else if glyph == "IconFile" {
        crate::workspace_panels::file_icon(&title, 14., c.dark)
      } else {
        icon(&glyph, 14.).text_color(if danger { c.danger } else { c.sub })
      };
      let submenu = matches!(action, Intent::Menu(..));
      let button = if let Intent::Menu(name, value) = action {
        self.flyout_trigger(i, name, value, cx)
      } else {
        self.control(format!("entry-{i}"), action, cx)
      };
      list = list.child(
        button
          .when(!disabled, |entry| entry.hover(move |item| item.bg(c.hover)))
          .when(disabled, |entry| entry.opacity(0.4).cursor_default())
          .when(danger, |entry| entry.text_color(c.danger))
          .justify_start()
          .h(ui_size(row_h))
          .gap(ui_size(8.))
          .px(ui_size(8.))
          .rounded(ui_size(12.5))
          .text_size(ui_size(13.))
          .when(!caption && !glyph.is_empty(), |r| r.child(symbol))
          .child(label(title).flex_1())
          .when(checked, |r| r.child(icon("Check", 15.).text_color(c.accent)))
          .when_some(hint, |r, hint| {
            r.child(label(hint.to_owned()).text_color(c.muted).text_size(ui_size(12.)))
          })
          .when(show_count, |r| r.child(label(self.available_updates().to_string()).text_color(c.accent)))
          .when(show_agents, |r| {
            r.child(
              row()
                .gap(ui_size(4.))
                .child(icon("IconArrowUp", 13.).text_color(c.accent))
                .children(self.agents_with_updates().map(|id| agent_icon(id, 14., c.accent))),
            )
          })
          .when(submenu, |r| r.child(icon("ChevronRight", 13.).text_color(c.muted))),
      );
    }
    div()
      .id("popup-overlay")
      .absolute()
      .inset_0()
      .top(px(bar))
      .occlude()
      .on_mouse_down(
        MouseButton::Left,
        cx.listener(|app, _, _, cx| {
          app.popup = None;
          cx.stop_propagation();
          cx.notify();
        }),
      )
      .child(self.popover(list, popup.name, px(y), cx))
      .when_some(popup.flyout.as_ref(), |s, flyout| s.child(self.flyout_view(flyout, size, cx)))
  }

  pub fn present(&mut self, key: &str, data: Value, win: &mut Window, cx: &mut Cx) {
    if key == "goal" {
      self.open_goal(win, cx);
      return;
    }
    let initial = match key {
      "rename" | "renameProject" => data["name"].text(),
      _ => "",
    }
    .to_owned();
    let initial = if key == "worktree" {
      let slug = regex::Regex::new(r"[^\w一-鿿]+").unwrap().replace_all(data["name"].text(), "-");
      let suffix = slug.trim_matches('-').chars().take(30).collect::<String>().to_lowercase();
      format!("codex/{}", if suffix.is_empty() { "worktree" } else { &suffix })
    } else {
      initial
    };
    let placeholder = match key {
      "worktree" => "codex/my-branch".to_owned(),
      "move" => self.t("Search projects"),
      _ => String::new(),
    };
    self.field.update(cx, |input, cx| {
      input.set_value(initial, win, cx);
      input.set_placeholder(placeholder, win, cx);
      input.focus(win, cx);
    });
    self.modal = Some((key.into(), data));
    if key == "commands" {
      self.search_commands("");
    }
    cx.notify();
  }
  pub fn confirm(&mut self, win: &mut Window, cx: &mut Cx) {
    if self.modal.as_ref().is_some_and(|(key, _)| key == "goal") {
      self.submit_goal(cx);
      return;
    }
    let value = self.field.read(cx).value().trim().to_string();
    let (key, v) = if self.state["pendingChatRemoval"].is_object() {
      ("remove".into(), self.state["pendingChatRemoval"].clone())
    } else if let Some(m) = self.modal.take() {
      m
    } else {
      return;
    };
    match key.as_str() {
      "rename" if !value.is_empty() => self.act("renameThread", json!([v["id"], value])),
      "renameProject" if !value.is_empty() => {
        self.act("setSidebarEdit", json!(["projectNames", v["id"], value]))
      }
      "remove" => {
        self.act("deleteThread", json!([v["id"]]));
        self.act("requestChatRemoval", json!([null]));
      }
      "remove-project" => self.act("hideProject", json!([v["id"], true, "sidebar"])),
      "archive" => self.act("archiveThread", json!([v["id"]])),
      "worktree" => {
        if value.is_empty() {
          self.modal = Some((key, v));
          return;
        }
        self.act("worktree", json!([v["id"], value]));
      }
      "move" => {
        if let Some(target) =
          self.move_targets(&v, cx).first().map(|target| target["id"].text().to_owned())
        {
          self.move_to_project(v["id"].text(), &target);
        } else {
          self.modal = Some((key, v));
          return;
        }
      }
      "logout" => self.api(json!(["logout"]), "logout"),
      "discard" => {
        self.discard_changes(&v, win, cx);
        return;
      }
      "commands" => {
        if let Some(item) = self.data("matches").list().get(self.shortcuts.selected) {
          self.act("openThread", json!([item["id"]]));
        }
      }
      "uninstall" => self.act("catalog", json!(["remove", v["id"], v["folder"]])),
      _ => {}
    }
    self.editor.update(cx, |s, cx| s.focus(win, cx));
    cx.notify();
  }
  pub fn search_commands(&mut self, q: &str) {
    self.shortcuts.selected = 0;
    self.shortcuts.scroll.set_offset(Point::default());
    self.client.call("commandSearch", json!([q]), "matches");
  }
  fn move_targets(&self, v: &Value, cx: &Cx) -> Vec<&Value> {
    let query = self.field.read(cx).value().trim().to_lowercase();
    self.state["sidebar"]["destinations"]
      .list()
      .iter()
      .filter(|p| {
        p["id"] != v["project"]
          && [self.t(p["name"].text()), p["path"].text().to_owned()]
            .iter()
            .any(|s| s.to_lowercase().contains(&query))
      })
      .collect()
  }
  pub fn modal_view(&self, cx: &Cx) -> Stateful<Div> {
    let c = self.colors;
    let (key, v) = self
      .modal
      .as_ref()
      .map(|(k, v)| (k.as_str(), v))
      .unwrap_or(("remove", &self.state["pendingChatRemoval"]));
    if key == "provider" {
      return self.provider_dialog(v.text(), cx);
    }
    if key == "updates" {
      return self.updates_dialog(cx);
    }
    let title = match key {
      "rename" => "Rename chat",
      "renameProject" => "Rename project",
      "goal" => "Set a goal",
      "remove" => "Remove from Community",
      "commands" => "Search chats…",
      "logout" => "Log out",
      "discard" => "Discard changes",
      "archive" => "Archive chat?",
      "worktree" => "Continue in new worktree",
      "move" => "Move to project",
      "remove-project" => "Remove project from sidebar?",
      "uninstall" => "Uninstall",
      "repositories" => "Manage repositories",
      "citations" => "Memory citations",
      _ => key,
    };
    let mut body = column()
      .id("dialog")
      .w(ui_size(460.))
      .max_h(relative(0.85))
      .bg(c.raised)
      .rounded(ui_size(18.))
      .p(ui_size(20.))
      .gap(ui_size(12.))
      .shadow(shadow(c.dark))
      .occlude()
      .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
      .child(
        row()
          .child(div().text_size(ui_size(17.)).font_weight(FontWeight::SEMIBOLD).child(self.t(title)))
          .child(space())
          .child(self.tool("cancel", "X", cmd("dismiss"), cx)),
      );
    let danger = matches!(key, "logout" | "remove" | "remove-project" | "discard" | "uninstall");
    if key == "remove-project" {
      body = body.child(label(v["name"].text().to_owned()).font_weight(FontWeight::MEDIUM)).child(
        div().text_color(c.sub).child(
          self.t("Chats will stay under Other chats. Pinned chats stay pinned. Files on disk are kept."),
        ),
      );
    } else if key == "uninstall" {
      body = body.child(label(v["name"].text().to_owned()).font_weight(FontWeight::MEDIUM));
      if let Some(folder) = v["folder"].as_str() {
        body = body
          .child(self.tr(
            "This permanently deletes the entire skill folder. Back it up before continuing.",
            "将永久删除整个技能目录，请在继续前备份。",
          ))
          .child(div().text_size(ui_size(12.)).text_color(c.muted).child(folder.to_owned()));
      } else {
        body = body.child(self.tr("Uninstall this plugin from Codex?", "从 Codex 卸载这个插件？"));
      }
    } else if danger {
      body = body.child(if key == "remove" {
        self.tr(
          "This hides the conversation from this client. The original session stays in its runtime.",
          "从社区版移除此对话，原始会话会保留在运行时中。",
        )
      } else if key == "discard" {
        self.tr("Discard unsaved changes?", "放弃未保存的更改？")
      } else {
        self.tr("Sign out of the local Codex account?", "退出本地 Codex 账户？")
      });
    } else if key == "archive" {
      body = body.child(self.t("You can find it later in your archived chats."));
    } else if key == "move" {
      body = body
        .child(label(v["name"].text().to_owned()).font_weight(FontWeight::MEDIUM))
        .child(
          div()
            .text_size(ui_size(12.))
            .text_color(c.muted)
            .child(self.t("Moving a chat does not change its working directory.")),
        )
        .child(Input::new(&self.field));
      let mut destinations = column().id("move-targets").max_h(ui_size(340.)).overflow_y_scroll();
      let rows = self.move_targets(v, cx);
      if rows.is_empty() {
        destinations = destinations.child(self.t("No results"));
      }
      for p in rows {
        destinations =
          destinations.child(
            self
              .button(
                format!("dest-{}", p["id"].text()),
                command("move-target", json!([v["id"], p["id"]])),
                cx,
              )
              .h_auto()
              .py(ui_size(7.))
              .gap(ui_size(8.))
              .justify_start()
              .child(icon("Folder", 15.))
              .child(column().flex_1().min_w_0().child(label(self.t(p["name"].text()))).when(
                !p["path"].text().is_empty(),
                |d| {
                  d.child(label(p["path"].text().to_owned()).text_color(c.muted).text_size(ui_size(12.)))
                },
              )),
          );
      }
      body = body.child(destinations);
    } else if key == "citations" {
      let mut entries =
        column().id("memory-entries").max_h(ui_size(320.)).overflow_y_scroll().gap(ui_size(8.));
      for entry in v.list() {
        entries = entries.child(
          column()
            .p(ui_size(10.))
            .rounded(ui_size(10.))
            .gap(ui_size(4.))
            .bg(c.under)
            .child(div().font_family(self.mono_font()).text_size(ui_size(12.)).child(format!(
              "{}:{}-{}",
              entry["path"].text(),
              entry["lineStart"],
              entry["lineEnd"]
            )))
            .child(
              div().text_size(ui_size(12.)).text_color(c.sub).child(entry["note"].text().to_owned()),
            ),
        );
      }
      body = body.child(entries);
    } else if key == "repositories" {
      if let Some(project) =
        self.state["sidebar"]["destinations"].list().iter().find(|p| p["id"] == v["id"])
      {
        for dir in project["roots"].list() {
          let link = self.state["projectLayout"]["links"]
            .list()
            .iter()
            .find(|l| l["from"] == v["path"] && l["to"] == *dir);
          body =
            body.child(row().child(label(dir.text().to_string()).flex_1()).when_some(link, |r, l| {
              r.child(
                self
                  .button(dir.text().to_string(), run("unlinkRepository", json!([l])), cx)
                  .child(icon("X", 14.)),
              )
            }));
        }
        body = body.child(
          self
            .button("link", command("link", v["id"].clone()), cx)
            .bg(c.hover)
            .child(icon("Plus", 15.))
            .child(self.t("Add repository")),
        );
      }
    } else {
      if key == "goal" {
        body = body.child(div().text_size(ui_size(13.)).text_color(c.muted).child(
          self.t("The assistant keeps pursuing the goal across turns until it is done or you clear it."),
        ));
      }
      if key == "worktree" {
        body = body.child(
          div()
            .text_size(ui_size(12.))
            .text_color(c.muted)
            .child(self.t("Creates a git worktree and a fork of this chat inside it.")),
        );
      }
      if key == "goal" {
        body = body.child(Textarea::new(&self.compose.objective)).child(Input::new(&self.compose.budget));
        if self.state["codexThread"].is_null() {
          body = body.child(self.t("Open a chat first"));
        }
      } else {
        body = body.child(Input::new(&self.field));
      }
    }
    if key == "commands" {
      body = body.child(
        self
          .button("create-chat", cmd("create-chat"), cx)
          .justify_start()
          .child(icon("SquarePen", 16.))
          .child(self.t("New chat")),
      );
      let mut results = column()
        .id("matches")
        .overflow_y_scroll()
        .track_scroll(&self.shortcuts.scroll)
        .max_h(ui_size(380.));
      for (i, t) in self.data("matches").list().iter().enumerate() {
        results = results.child(
          self
            .button(format!("match-{}", t["id"].text()), command("choose", t["id"].clone()), cx)
            .justify_start()
            .gap(ui_size(8.))
            .h(ui_size(36.))
            .when(i == self.shortcuts.selected, |s| s.bg(c.hover))
            .child(agent_icon(t["runtime"].text(), 15., c.sub))
            .child(label(t["name"].text().to_owned())),
        );
      }
      body = body.child(results);
    } else if !matches!(key, "repositories" | "citations" | "move") {
      body = body.child(
        row()
          .justify_end()
          .gap(ui_size(8.))
          .child(self.button("cancel-button", cmd("dismiss"), cx).child(self.t("Cancel")))
          .child(
            self
              .solid_button("confirm", cmd("confirm"), cx)
              .bg(if danger { c.danger } else { c.fg })
              .text_color(c.surface)
              .px(ui_size(14.))
              .when(key == "goal" && self.goal_disabled(cx), |btn| btn.opacity(0.46).cursor_default())
              .child(self.t(match key {
                "goal" => "Set goal",
                "archive" => "Archive",
                "worktree" => "Create worktree",
                "rename" | "renameProject" => "Save",
                "remove-project" => "Remove",
                _ if danger => title,
                _ => "Confirm",
              })),
          ),
      );
    }
    div()
      .id("modal")
      .absolute()
      .inset_0()
      .bg(rgba(0x00000035))
      .flex()
      .items_center()
      .justify_center()
      .occlude()
      .on_mouse_down(
        MouseButton::Left,
        cx.listener(|app, _, win, cx| app.trigger(cmd("dismiss"), Point::default(), win, cx)),
      )
      .child(body)
  }
}
