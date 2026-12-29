use super::*;
use gpui_component::Sizable;
use std::{
  cell::Cell,
  collections::{HashMap, HashSet},
  rc::Rc,
  time::Duration,
};

#[derive(Default)]
pub struct SidebarState {
  pub open: HashMap<String, bool>,
  pub menu_anchors: [Rc<Cell<Bounds<Pixels>>>; 4],
  pub profile_anchor: Rc<Cell<Bounds<Pixels>>>,
  pub conversation_anchor: Rc<Cell<Bounds<Pixels>>>,
  pub row_anchor: Bounds<Pixels>,
  current: String,
  favorites: HashSet<String>,
  scroll: ScrollHandle,
  reveal: Cell<bool>,
  hovered: Option<String>,
  card: Option<SidebarCard>,
  delay: Option<Task<()>>,
}

struct SidebarCard {
  title: String,
  item: Value,
  anchor: Rc<Cell<Bounds<Pixels>>>,
}

impl SidebarState {
  pub fn menu_area(bounds: &Rc<Cell<Bounds<Pixels>>>) -> impl IntoElement + use<> {
    let anchor = bounds.clone();
    canvas(|_, _, _| (), move |rect, _, _, _| anchor.set(rect)).absolute().inset_0()
  }

  pub fn clear_hover(&mut self) {
    self.delay = None;
    self.card = None;
    self.hovered = None;
  }
}

#[derive(Clone)]
struct SidebarDrag {
  id: String,
  title: String,
  project: bool,
  colors: Colors,
}
impl Render for SidebarDrag {
  fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
    row()
      .gap(ui_size(6.))
      .max_w(ui_size(240.))
      .text_size(ui_size(13.))
      .rounded(ui_size(10.))
      .p(ui_size(8.))
      .bg(self.colors.raised)
      .text_color(self.colors.fg)
      .shadow(shadow(self.colors.dark))
      .child(icon(if self.project { "Folder" } else { "MessageSquare" }, 15.))
      .child(label(self.title.clone()))
  }
}

fn short_age(stamp: i64) -> String {
  let stamp = if stamp > 1_000_000_000_000 { stamp / 1000 } else { stamp };
  let seconds = (chrono::Utc::now().timestamp() - stamp).max(0);
  match seconds {
    0..90 => "1m".into(),
    90..3600 => format!("{}m", (seconds + 30) / 60),
    3600..86400 => format!("{}h", (seconds + 1800) / 3600),
    86400..604800 => format!("{}d", (seconds + 43200) / 86400),
    _ => chrono::DateTime::from_timestamp(stamp, 0)
      .map(|s| s.with_timezone(&chrono::Local).format("%b %-d").to_string())
      .unwrap_or_default(),
  }
}

impl Desktop {
  pub fn sync_sidebar(&mut self, changed: bool) {
    let id = self.active();
    let project = if id.is_empty() {
      self.state["draftProject"].text()
    } else {
      self.state["sidebar"]["projects"]
        .list()
        .iter()
        .find(|p| p["threads"].list().iter().any(|t| t["id"] == id))
        .map(|p| p["id"].text())
        .unwrap_or("")
    }
    .to_owned();
    let favorites = self.state["sidebar"]["projects"]
      .list()
      .iter()
      .filter(|p| p["favorite"].flag())
      .map(|p| p["id"].text().to_owned())
      .collect::<HashSet<_>>();
    for id in favorites.difference(&self.sidebar_state.favorites) {
      self.sidebar_state.open.insert(id.clone(), true);
    }
    self.sidebar_state.favorites = favorites;
    if changed || self.sidebar_state.current != project {
      self.sidebar_state.clear_hover();
      if !project.is_empty() {
        self.sidebar_state.open.insert(project.clone(), true);
      }
      self.sidebar_state.current = project;
      self.sidebar_state.reveal.set(true);
    }
  }
  pub fn move_to_project(&mut self, id: &str, target: &str) {
    if self.state["sidebar"]["projects"]
      .list()
      .iter()
      .any(|p| p["id"] == target && p["threads"].list().iter().any(|t| t["id"] == id))
    {
      return;
    }
    self.sidebar_state.open.insert(target.to_owned(), true);
    self.act("moveChat", json!([id, target]));
  }
  fn sidebar_target(&self, btn: Button, id: &str, project: bool, cx: &Cx) -> Button {
    let target = id.to_string();
    let tint = self.colors.accent_soft;
    btn
      .drag_over::<SidebarDrag>(
        move |style, drag, _, _| if project || !drag.project { style.bg(tint) } else { style },
      )
      .on_drop(cx.listener(move |app, source: &SidebarDrag, _, cx| {
        if source.id == target {
          return;
        }
        if source.project == project {
          app.act(
            "reorderSidebar",
            json!([if project { "project" } else { "thread" }, source.id, target]),
          );
        } else if project {
          app.move_to_project(&source.id, &target);
        }
        cx.notify();
      }))
  }
  pub fn account_name(&self) -> String {
    self.state["profile"]["name"]
      .as_str()
      .or_else(|| self.state["account"]["email"].as_str().and_then(|s| s.split('@').next()))
      .map(str::to_owned)
      .unwrap_or_else(|| self.t("Not signed in"))
  }

  pub fn sidebar(&self, cx: &Cx) -> Div {
    let c = self.colors;
    let (mark, opacity) = self.lighting.mark();
    let mut pane = column().flex_none().min_h_0().text_color(c.fg.opacity(0.86)).child(
      row()
        .h(ui_size(32.))
        .pl(ui_size(16.))
        .pr(ui_size(8.))
        .flex_none()
        .child(
          label(agent_name(mark))
            .text_size(ui_size(17.))
            .line_height(ui_size(24.))
            .font_family("OpenAI Sans")
            .font_weight(FontWeight::SEMIBOLD)
            .opacity(opacity),
        )
        .child(space())
        .child(self.tool("search", "IconSearch", cmd("search"), cx)),
    );
    if self.search_open {
      pane = pane.child(
        row()
          .mx(ui_size(8.))
          .px(ui_size(10.))
          .bg(c.surface)
          .rounded_full()
          .gap(ui_size(5.))
          .child(icon("IconSearch", 13.).text_color(c.muted))
          .child(Input::new(&self.search).appearance(false)),
      );
    }
    let mut nav = column().px(ui_size(8.)).pt(ui_size(8.)).pb(ui_size(4.)).gap(ui_size(1.)).flex_none();
    for &(id, title, glyph) in NAV {
      let active = id != "chats" && self.ui()["navView"] == id;
      let action = if id == "chats" { cmd("newChat") } else { command("navigate", json!(id)) };
      nav = nav.child(
        self
          .button(id, action, cx)
          .group("nav")
          .justify_start()
          .h(ui_size(30.))
          .rounded(ui_size(12.))
          .px(ui_size(8.))
          .gap(ui_size(8.))
          .when(active, |s| s.bg(c.row))
          .child(icon(glyph, 16.))
          .child(self.t(title))
          .when(id == "chats", |s| {
            s.child(space()).child(
              self
                .tool("quick-chat", "IconQuickChat", cmd("quick-chat"), cx)
                .size(ui_size(20.))
                .opacity(0.)
                .group_hover("nav", |s| s.opacity(1.)),
            )
          }),
      );
    }
    pane = pane.child(nav);
    let sidebar = &self.state["sidebar"];
    let scroll = &self.sidebar_state.scroll;
    let mut list = column()
      .id("project-list")
      .flex_1()
      .min_h_0()
      .overflow_y_scroll()
      .px(ui_size(8.))
      .pb(ui_size(12.))
      .track_scroll(scroll)
      .on_scroll(cx.listener(|app, _, _, _| {
        app.sidebar_state.clear_hover();
        let scroll = &app.sidebar_state.scroll;
        if app.state["threadsCursor"].is_string()
          && !app.state["threadsLoading"].flag()
          && scroll.max_offset().y + scroll.offset().y < px(200.)
        {
          app.act("loadThreads", json!([{"append":true}]));
        }
      }));
    let search = self.search_open && !self.query.is_empty();
    let reveal = self.sidebar_state.reveal.replace(false);
    let mut index = 0;
    if !sidebar["pinnedThreads"].list().is_empty()
      || sidebar["projects"].list().iter().any(|p| p["pinned"].flag())
    {
      list = list.child(self.group_label("Pinned", cx));
      index += 1;
      for thread in sidebar["pinnedThreads"].list() {
        if reveal && thread["id"] == self.active() {
          scroll.scroll_to_item(index);
        }
        list = list.child(self.thread_row(thread, false, cx));
        index += 1;
      }
    }
    let mut heading = false;
    for project in sidebar["projects"].list() {
      if !project["pinned"].flag() && !heading {
        heading = true;
        list = list.child(self.group_label("Projects", cx));
        index += 1;
      }
      let id = project["id"].text();
      let key = if search { format!("search:{id}") } else { id.to_string() };
      let open = self.sidebar_state.open.get(&key).copied().unwrap_or(
        search
          || project["favorite"].flag()
          || project["pinned"].flag()
          || project["kind"] == "virtual"
          || self.sidebar_state.current == id,
      );
      let name = if id == "other" { self.t("Other chats") } else { project["name"].text().to_owned() };
      let drag = SidebarDrag { id: id.to_string(), title: name.clone(), project: true, colors: c };
      let hovered = self.sidebar_state.hovered.as_deref() == Some(id);
      let menu_open = self.popup.as_ref().is_some_and(|p| p.name == "project" && p.value["id"] == id);
      let mut item = self
        .button(format!("project-{id}"), command("collapse", json!([key, !open])), cx)
        .group("project")
        .relative()
        .w_full()
        .justify_start()
        .h(ui_size(30.))
        .gap(ui_size(8.))
        .pl(ui_size(8.))
        .pr(ui_size(8.))
        .rounded(ui_size(12.))
        .child(
          div()
            .relative()
            .size(ui_size(16.))
            .flex_none()
            .child(
              div()
                .absolute()
                .inset_0()
                .group_hover("project", |s| s.opacity(0.))
                .child(icon("Folder", 16.).text_color(c.sub)),
            )
            .child(
              div()
                .absolute()
                .inset_0()
                .opacity(0.)
                .group_hover("project", |s| s.opacity(1.))
                .child(icon(if open { "ChevronDown" } else { "ChevronRight" }, 15.).text_color(c.sub)),
            ),
        )
        .child(label(name).flex_1());
      if project["threads"]
        .list()
        .iter()
        .any(|t| self.state["approvals"].list().iter().any(|a| a["threadId"] == t["id"]))
      {
        item = item.child(icon("CircleAlert", 14.).text_color(c.danger));
      }
      if !hovered && project["roots"].list().len() > 1 {
        let count = project["roots"].list().len();
        item = item.child(
          div()
            .text_size(ui_size(12.))
            .text_color(c.muted)
            .child(self.t("{count} repositories").replace("{count}", &count.to_string())),
        );
      }
      let info = json!({"id":id,"name":project["name"],"path":project["path"],"pinned":project["pinned"],"favorite":project["favorite"],
        "kind":project["kind"],"standalone":project["standalone"],"roots":project["roots"],"threadCount":project["threads"].list().len()});
      item = self.with_sidebar_details(item, project["name"].text().to_owned(), info.clone(), cx);
      if project["kind"] != "virtual" {
        let favorite = project["favorite"].flag();
        let star = self
          .button("favorite", run("toggleFavoriteProject", json!([id])), cx)
          .size(ui_size(20.))
          .px_0()
          .child(icon(if favorite { "StarFilled" } else { "Star" }, 13.).text_color(if favorite {
            c.accent
          } else {
            c.muted
          }));
        let hint = self
          .t(if favorite { "Remove {project} from favorites" } else { "Mark {project} as a favorite" })
          .replace("{project}", project["name"].text());
        let intent = Intent::Menu("project", info);
        item =
          item
            .on_drag(drag, |v, _, _, cx| cx.new(|_| v.clone()))
            .when(favorite || hovered, |s| {
              s.child(star.tooltip(move |win, cx| {
                gpui_component::tooltip::Tooltip::new(hint.clone()).build(win, cx)
              }))
            })
            .when(hovered && project["kind"] == "local" && !project["path"].text().is_empty(), |s| {
              s.child(self.tool("chat-here", "Plus", run("project", json!([id])), cx).size(ui_size(20.)))
            })
            .when(hovered || menu_open, |s| {
              s.child(self.tool("project-actions", "IconMore", intent.clone(), cx).size(ui_size(20.)))
            })
            .on_mouse_down(
              MouseButton::Right,
              cx.listener(move |app, e: &MouseDownEvent, win, cx| {
                app.trigger(intent.clone(), e.position, win, cx)
              }),
            );
      }
      list = list.child(self.sidebar_target(item, id, true, cx));
      index += 1;
      if !open {
        continue;
      }
      let rows = project["threads"].list();
      let expanded = self.expanded.contains(id);
      let show_draft = self.active().is_empty()
        && self.ui()["navView"] == "chats"
        && self.state["draftProject"] == id
        && project["kind"] == "local";
      let draft = json!({"id":"","at":self.state["draftAt"]});
      let mut ordered = rows.iter().collect::<Vec<_>>();
      if show_draft {
        let at = draft["at"].as_f64().unwrap_or_default();
        let pos = ordered.partition_point(|row| row["at"].as_f64().unwrap_or_default() >= at);
        ordered.insert(pos, &draft);
      }
      if ordered.is_empty() {
        list = list.child(
          row()
            .flex_none()
            .h(ui_size(30.))
            .pl(ui_size(32.))
            .text_size(ui_size(13.))
            .text_color(c.faint)
            .child(self.t("No chats")),
        );
        index += 1;
      }
      let cap = if expanded { ordered.len() } else { 5 };
      for (i, thread) in ordered.iter().take(cap).copied().enumerate() {
        let active = if i + 1 == cap && !self.active().is_empty() {
          ordered.iter().skip(cap).copied().find(|t| t["id"] == self.active())
        } else {
          None
        };
        let row = active.unwrap_or(thread);
        if reveal && row["id"] == self.active() {
          scroll.scroll_to_item(index);
        }
        if row["id"] == "" {
          list = list.child(
            div()
              .flex_none()
              .flex()
              .items_center()
              .cursor_pointer()
              .h(ui_size(30.))
              .rounded(ui_size(12.5))
              .pl(ui_size(32.))
              .pr(ui_size(4.))
              .bg(c.row)
              .text_color(c.fg)
              .child(label(self.t("New chat")).flex_1()),
          );
        } else {
          list = list.child(self.thread_row(row, true, cx));
        }
        index += 1;
      }
      if ordered.len() > cap {
        list = list.child(
          self
            .button(format!("more-{id}"), command("expand", json!(id)), cx)
            .justify_start()
            .pl(ui_size(32.))
            .text_color(c.muted)
            .h(ui_size(30.))
            .text_size(ui_size(13.))
            .child(self.t("Show more")),
        );
        index += 1;
      }
    }
    if !heading {
      list = list.child(self.group_label("Projects", cx));
    }
    if index == 0 && !self.state["threadsLoading"].flag() {
      list = list.child(
        div()
          .pt(ui_size(28.))
          .text_center()
          .text_color(c.muted)
          .text_size(ui_size(13.))
          .child(self.t("No chats")),
      );
    }
    if !self.state["threadsCursor"].is_null() {
      list = list.child(
        self
          .button("load-more", run("loadThreads", json!([{"append":true}])), cx)
          .child(self.t("Show more")),
      );
    }
    let name = self.account_name();
    #[cfg(debug_assertions)]
    let name = if self.client.backend.sample_data && !crate::fixture_background() {
      format!("{name} · {}", self.tr("Demo", "演示模式"))
    } else {
      name
    };
    let count = self.available_updates();
    pane
      .child(list)
      .when(self.state["usageReminder"].is_object(), |d| d.child(self.usage_reminder(cx)))
      .child(
        row()
          .flex_none()
          .h(ui_size(47.))
          .px(ui_size(8.))
          .border_t_1()
          .border_color(c.light)
          .child(
            row()
              .relative()
              .child(SidebarState::menu_area(&self.sidebar_state.profile_anchor))
              .flex_1()
              .min_w_0()
              .h(ui_size(34.))
              .child(self.avatar_button(true, cx))
              .child(
                self
                  .button("profile", menu("profile"), cx)
                  .flex_1()
                  .min_w_0()
                  .h_full()
                  .justify_start()
                  .pl(ui_size(1.))
                  .child(label(name)),
              ),
          )
          .when(count > 0, |d| {
            let hint = self.update_hint();
            d.child(
              self
                .button(
                  "update-count",
                  if self.state["updateStatus"]["manualDownload"].flag() {
                    set(json!({"updatesOpen":true}))
                  } else {
                    cmd("provider")
                  },
                  cx,
                )
                .text_size(ui_size(12.))
                .text_color(c.accent)
                .gap(ui_size(4.))
                .tooltip(move |win, cx| {
                  gpui_component::tooltip::Tooltip::new(hint.clone()).build(win, cx)
                })
                .child(icon("ArrowUp", 13.))
                .child(
                  self
                    .t(if count == 1 { "1 update" } else { "{count} updates" })
                    .replace("{count}", &count.to_string()),
                ),
            )
          })
          .child(self.tool(
            "help",
            "IconHelpCircle",
            run("api", json!(["openExternal", "https://developers.openai.com/codex/"])),
            cx,
          )),
      )
  }

  fn group_label(&self, text: &str, cx: &Cx) -> Div {
    row()
      .group("sidebar-group")
      .flex_none()
      .mt(ui_size(10.))
      .h(ui_size(30.))
      .pl(ui_size(8.))
      .text_color(self.colors.muted)
      .text_size(ui_size(13.))
      .child(self.t(text))
      .child(space())
      .when(text == "Projects", |r| {
        r.child(
          self
            .tool("refresh", "RefreshCw", run("refresh", json!([])), cx)
            .opacity(0.)
            .group_hover("sidebar-group", |s| s.opacity(1.)),
        )
        .child(
          self
            .tool("add-folder", "FolderPlus", run("addProject", json!([])), cx)
            .opacity(0.)
            .group_hover("sidebar-group", |s| s.opacity(1.)),
        )
      })
  }
  fn with_sidebar_details(&self, btn: Button, name: String, details: Value, cx: &Cx) -> Button {
    let anchor = Rc::new(Cell::new(Bounds::<Pixels>::default()));
    let bounds = anchor.clone();
    btn
      .relative()
      .child(canvas(|_, _, _| (), move |rect, _, _, _| bounds.set(rect)).absolute().inset_0())
      .on_hover(cx.listener(move |app, inside: &bool, _, cx| {
        let sidebar = &mut app.sidebar_state;
        if *inside {
          sidebar.clear_hover();
          sidebar.hovered = Some(details["id"].text().to_owned());
          let internal = details["source"].as_str().is_none_or(|s| s == "codex");
          if app.popup.is_none() {
            sidebar.row_anchor = anchor.get();
          }
          if internal && app.popup.is_none() {
            let data = SidebarCard { title: name.clone(), item: details.clone(), anchor: anchor.clone() };
            sidebar.delay = Some(cx.spawn(async move |this, cx| {
              cx.background_executor().timer(Duration::from_millis(550)).await;
              let _ = this.update(cx, |app, cx| {
                if app.sidebar_state.hovered.as_deref() == Some(data.item["id"].text()) {
                  app.sidebar_state.card = Some(data);
                  cx.notify();
                }
              });
            }));
          }
        } else if sidebar.hovered.as_deref() == Some(details["id"].text()) {
          sidebar.clear_hover();
        }
        cx.notify();
      }))
  }

  fn thread_row(&self, thread: &Value, nested: bool, cx: &Cx) -> Button {
    let id = thread["id"].text();
    let c = self.colors;
    let active = self.active() == id && self.ui()["navView"] == "chats";
    let running =
      thread["running"].flag() || self.state["running"].list().iter().any(|value| value == id);
    let action = run("openThread", json!([id]));
    let intent = Intent::Menu("thread", thread.clone());
    let external = thread["source"].as_str().is_some_and(|s| s != "codex");
    let name = if !thread["name"].text().is_empty() {
      thread["name"].text().to_owned()
    } else if external {
      self.t("{provider} session").replace("{provider}", agent_name(thread["source"].text()))
    } else {
      self.t("New chat")
    };
    let drag = SidebarDrag { id: id.to_string(), title: name.clone(), project: false, colors: c };
    let mut btn = self
      .button(format!("thread-{id}"), action, cx)
      .group("chat-row")
      .justify_start()
      .w_full()
      .h(ui_size(30.))
      .rounded(ui_size(12.))
      .pl(ui_size(32.))
      .pr(ui_size(4.))
      .gap(ui_size(8.))
      .when(active, |s| s.bg(c.row))
      .child(agent_icon(thread["runtime"].text(), 15., c.sub))
      .child(label(name.clone()).flex_1());
    let hovered = self.sidebar_state.hovered.as_deref() == Some(id);
    let pinned = self.state["pinnedThreadIds"].list().contains(&thread["id"]);
    btn = self
      .with_sidebar_details(btn, name, thread.clone(), cx)
      .on_drag(drag, |v, _, _, cx| cx.new(|_| v.clone()));
    if !nested {
      btn = self.sidebar_target(btn, id, false, cx);
    }
    if pinned && !hovered {
      btn = btn.child(icon("IconPinFilled", 12.).text_color(c.muted));
    }
    if self.state["approvals"].list().iter().any(|a| a["threadId"] == id) {
      btn = btn.child(icon("CircleAlert", 13.).text_color(c.danger));
    }
    if running && active && !self.reduce_motion(cx) {
      btn = btn.child(gpui_component::spinner::Spinner::new().small());
    } else if running {
      btn = btn.child(div().size(ui_size(6.)).rounded_full().bg(c.accent));
    }
    if !hovered
      && external
      && let Some(stamp) = thread["at"].as_i64()
    {
      btn = btn.child(
        div()
          .text_size(ui_size(10.))
          .text_color(c.faint)
          .group_hover("chat-row", |s| s.opacity(0.))
          .child(short_age(stamp)),
      );
    }
    if hovered {
      let pin = self.t(if pinned { "Unpin chat" } else { "Pin chat" });
      btn = btn.child(
        row()
          .gap(ui_size(2.))
          .flex_none()
          .child(
            self
              .button("pin-chat", run("togglePinnedThread", json!([id])), cx)
              .size(ui_size(20.))
              .px_0()
              .child(icon(if pinned { "IconPinFilled" } else { "IconPin" }, 13.).text_color(c.muted))
              .tooltip(move |win, cx| gpui_component::tooltip::Tooltip::new(pin.clone()).build(win, cx)),
          )
          .child(
            self
              .tool("archive-chat", "IconArchive", run("archiveThread", json!([id])), cx)
              .size(ui_size(20.)),
          ),
      );
    }
    let menu_open = self.popup.as_ref().is_some_and(|p| p.name == "thread" && p.value["id"] == id);
    btn
      .when(hovered || menu_open, |s| {
        s.child(self.tool("thread-actions", "IconMore", intent.clone(), cx).size(ui_size(20.)))
      })
      .on_mouse_down(
        MouseButton::Right,
        cx.listener(move |app, e: &MouseDownEvent, win, cx| {
          app.trigger(intent.clone(), e.position, win, cx)
        }),
      )
  }

  pub fn thread_card(&self, win: &Window) -> Option<Div> {
    let SidebarCard { title: name, item: thread, anchor } = self.sidebar_state.card.as_ref()?;
    if self.popup.is_some()
      || self.modal.is_some()
      || self.inspector
      || self.compose.preview.is_some()
      || (!self.ui()["sidebarOpen"].flag() && !self.ui()["sidebarPeek"].flag())
    {
      return None;
    }
    let rect = anchor.get();
    if !rect.contains(&win.mouse_position()) {
      return None;
    }
    let c = self.colors;
    let size = win.viewport_size();
    let scale = self.ui_scale();
    let x = (f32::from(rect.right()) - 8. * scale).min(f32::from(size.width) - 228. * scale).max(4.);
    let y = (f32::from(rect.top()) - 6. * scale).min(f32::from(size.height) - 100. * scale).max(4.);
    let project = thread["threadCount"].is_number();
    let mut top = row().gap(ui_size(8.)).line_height(ui_size(if project { 21. } else { 19.5 })).child(
      label(name.clone())
        .flex_1()
        .text_size(ui_size(if project { 14. } else { 13. }))
        .font_weight(FontWeight::MEDIUM),
    );
    if !project && let Some(stamp) = thread["at"].as_i64() {
      top = top.child(label(short_age(stamp)).text_color(c.muted));
    }
    let mut card = column()
      .absolute()
      .left(px(x))
      .top(px(y))
      .w(ui_size(224.))
      .max_w_full()
      .line_height(ui_size(16.))
      .rounded(ui_size(12.))
      .border_1()
      .border_color(c.border)
      .bg(c.raised)
      .px(ui_size(12.))
      .py(ui_size(10.))
      .text_size(ui_size(12.))
      .shadow(shadow(c.dark))
      .child(top);
    if let Some(count) = thread["threadCount"].as_u64() {
      card = card.w(ui_size(240.)).child(
        label(
          self
            .t(if count == 1 { "{count} thread" } else { "{count} threads" })
            .replace("{count}", &count.to_string()),
        )
        .mt(ui_size(2.))
        .text_color(c.muted),
      );
      for path in thread["roots"].list().iter().filter_map(Value::as_str) {
        card = card.child(
          row()
            .mt(ui_size(4.))
            .gap(ui_size(6.))
            .text_color(c.sub)
            .child(icon("IconFolder", 12.).text_color(c.muted))
            .child(label(path.to_owned())),
        );
      }
      return Some(card);
    }
    for (key, glyph) in [("projectName", "IconFolder"), ("repo", "IconBranch")] {
      if let Some(value) = thread[key].as_str().filter(|s| !s.is_empty()) {
        card = card.child(
          row()
            .mt(ui_size(if key == "projectName" { 6. } else { 4. }))
            .gap(ui_size(8.))
            .text_color(c.sub)
            .child(icon(glyph, 12.).text_color(c.muted))
            .child(label(value.to_owned())),
        );
      }
    }
    Some(card)
  }
}
