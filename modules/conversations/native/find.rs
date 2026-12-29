use super::*;

pub struct Find {
  pub field: Entity<InputState>,
  pub open: bool,
  pub current: usize,
  pub matches: Vec<(usize, usize)>,
  pub hovered_turn: Option<usize>,
  pub selected_turn: Option<usize>,
  query: String,
}

fn includes(item: &Value, query: &str) -> bool {
  ["text", "command", "label", "output"]
    .iter()
    .any(|key| item[*key].text().to_lowercase().contains(query))
    || item["changes"].list().iter().any(|row| row["path"].text().to_lowercase().contains(query))
    || item["entries"].list().iter().any(|child| includes(child, query))
}

impl Find {
  pub fn new(window: &mut Window, cx: &mut Cx) -> Self {
    let field = cx.new(|cx| InputState::new(window, cx));
    cx.subscribe_in(&field, window, |app, field, e: &InputEvent, w, cx| match e {
      InputEvent::PressEnter { shift, .. } => {
        app.find_action(if *shift { "find-prev" } else { "find-next" }, w, cx)
      }
      InputEvent::Change => {
        app.find.query = field.read(cx).value().to_lowercase();
        app.find.current = 0;
        app.find.reindex(&app.turns);
        app.reveal_match();
        cx.notify();
      }
      _ => {}
    })
    .detach();
    Self {
      field,
      open: false,
      current: 0,
      matches: vec![],
      query: String::new(),
      hovered_turn: None,
      selected_turn: None,
    }
  }

  pub fn reindex(&mut self, turns: &[Value]) {
    self.matches.clear();
    if !self.query.is_empty() {
      for (i, turn) in turns.iter().enumerate() {
        for (j, item) in turn["items"].list().iter().enumerate() {
          if includes(item, &self.query) {
            self.matches.push((i, j));
          }
        }
      }
    }
    self.current = self.current.min(self.matches.len().saturating_sub(1));
  }
}

impl Desktop {
  pub(super) fn message_rail(&self, cx: &Cx) -> Option<Div> {
    if self.turns.len() < 2 || self.surface != Surface::Main {
      return None;
    }
    let users = self
      .turns
      .iter()
      .enumerate()
      .filter_map(|(i, t)| {
        t["items"].list().iter().find(|it| it["type"] == "userMessage").map(|user| (i, user))
      })
      .collect::<Vec<_>>();
    if users.len() < 2 {
      return None;
    }
    let c = self.colors;
    let mut marks =
      column().w(ui_size(16.)).relative().h(px(10. * users.len() as f32)).max_h(relative(0.77));
    let mut preview = None;
    for (n, &(i, user)) in users.iter().enumerate() {
      let hover = self.find.hovered_turn == Some(i);
      let current = self.find.selected_turn == Some(i);
      let widths = [26., 20., 14., 10., 6.];
      let width = widths[self.find.hovered_turn.map_or(4, |k| k.abs_diff(i).min(4))];
      marks = marks.child(
        row()
          .id(("jump", i))
          .w_full()
          .min_h_0()
          .flex_1()
          .cursor_pointer()
          .on_hover(cx.listener(move |app, on: &bool, _, cx| {
            if *on {
              app.find.hovered_turn = Some(i);
            } else if app.find.hovered_turn == Some(i) {
              app.find.hovered_turn = None;
            }
            cx.notify();
          }))
          .on_click(cx.listener(move |app, _, win, cx| {
            app.trigger(command("jump-turn", json!(i)), Point::default(), win, cx)
          }))
          .child(div().w(px(width)).flex_none().h(ui_size(2.)).rounded_full().bg(if hover {
            c.fg
          } else if current {
            c.fg.opacity(0.6)
          } else {
            c.muted.opacity(0.4)
          })),
      );
      if hover {
        let answer = self.turns[i]["items"]
          .list()
          .iter()
          .rev()
          .find(|it| it["type"] == "agentMessage")
          .map(|it| {
            it["text"].text().chars().take(240).collect::<String>().replace('`', "").replace('\n', " ")
          })
          .unwrap_or_default();
        preview = Some(
          column()
            .absolute()
            .left(ui_size(32.))
            .w(ui_size(320.))
            .top(relative((n as f32 + 0.5) / users.len() as f32))
            .mt(ui_size(-50.))
            .p(ui_size(8.))
            .gap(ui_size(4.))
            .text_size(ui_size(13.))
            .line_height(ui_size(20.))
            .rounded(ui_size(15.))
            .bg(c.raised.opacity(0.97))
            .shadow(shadow(c.dark))
            .child(label(user["text"].text().replace('\n', " ")).font_weight(FontWeight::MEDIUM))
            .child(div().max_h(ui_size(60.)).overflow_hidden().text_color(c.muted).child(answer)),
        );
      }
    }
    Some(
      column()
        .absolute()
        .top_0()
        .bottom_0()
        .left(ui_size(4.))
        .w(ui_size(16.))
        .justify_center()
        .child(marks.children(preview)),
    )
  }
  pub fn finish_message_selection(&mut self, end: Point<Pixels>, cx: &mut Cx) {
    let Some(start) = self.message_press.take() else { return };
    if (end.x - start.x).abs() < px(3.) && (end.y - start.y).abs() < px(3.) {
      self.follow_end();
    } else {
      self.following = false;
    }
    cx.notify();
  }
  pub fn follow_end(&mut self) {
    self.message_press = None;
    self.following = true;
    self.scroll.set_follow_mode(FollowMode::Tail);
  }
  fn reveal_match(&mut self) {
    if let Some(&(i, _)) = self.find.matches.get(self.find.current) {
      self.scroll.pause_following_tail();
      self.scroll.scroll_to(ListOffset { item_ix: i, offset_in_item: px(0.) });
      self.following = false;
    }
  }
  pub fn find_action(&mut self, key: &str, window: &mut Window, cx: &mut Cx) {
    let count = self.find.matches.len();
    match key {
      "find" if !self.active().is_empty() => {
        self.find.open = true;
        let title = self.t("Find in chat");
        self.find.field.update(cx, |s, cx| {
          s.set_placeholder(title, window, cx);
          s.focus(window, cx);
        });
        self.find.reindex(&self.turns);
      }
      "find-close" => {
        self.find.open = false;
        self.editor.update(cx, |s, cx| s.focus(window, cx));
        if self.scroll.is_scrolled_to_end() == Some(true) {
          self.follow_end();
        }
      }
      "find-prev" | "find-next" if count > 0 => {
        self.find.current = (self.find.current + if key == "find-prev" { count - 1 } else { 1 }) % count;
        self.reveal_match();
      }
      _ => {}
    }
    cx.notify();
  }
  pub fn find_bar(&self, cx: &Cx) -> Stateful<Div> {
    let c = self.colors;
    let count = self.find.matches.len();
    row()
      .id("find-bar")
      .occlude()
      .absolute()
      .right(ui_size(16.))
      .top(ui_size(4.))
      .rounded(ui_size(14.))
      .max_w(relative(0.95))
      .w(ui_size(344.))
      .p(ui_size(5.))
      .bg(c.raised)
      .shadow(shadow(c.dark))
      .child(
        div()
          .flex_1()
          .min_w_0()
          .child(Input::new(&self.find.field).appearance(false).text_size(ui_size(13.))),
      )
      .child(div().text_color(c.muted).text_size(ui_size(12.)).child(format!(
        "{}/{}",
        if count > 0 { self.find.current + 1 } else { 0 },
        count
      )))
      .child(self.tool("prev", "ChevronUp", cmd("find-prev"), cx))
      .child(self.tool("next", "ChevronDown", cmd("find-next"), cx))
      .child(self.tool("end", "X", cmd("find-close"), cx))
  }
}
