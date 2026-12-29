use super::*;
use std::{ops::Range, path::PathBuf, time::Duration};

#[derive(Debug, PartialEq, Eq)]
struct Trigger {
  kind: &'static str,
  query: String,
  range: Range<usize>,
}
impl Trigger {
  fn detect(text: &str, cursor: usize) -> Option<Self> {
    let before = text.get(..cursor)?;
    if let Some(slash) = before.strip_prefix('/')
      && slash.bytes().all(|c| c.is_ascii_alphabetic())
    {
      return Some(Self { kind: "slash", query: slash.into(), range: 0..text.len() });
    }
    for (symbol, kind) in [('$', "skill"), ('@', "file")] {
      if let Some(start) = before.rfind(symbol) {
        let query = &before[start + 1..];
        if !query.chars().any(char::is_whitespace) {
          return Some(Self { kind, query: query.into(), range: start..cursor });
        }
      }
    }
    None
  }
}

pub struct Composer {
  pub picker: super::picker::Picker,
  pub mentions: Vec<Value>,
  pub budget: Entity<InputState>,
  pub objective: Entity<TextareaState>,
  pub goal_request: u64,
  pub goal_busy: bool,
  pub goal_open: bool,
  pub goal_truncated: bool,
  pub plan_open: bool,
  pub preview: Option<super::viewer::Preview>,
  trigger: Option<Trigger>,
  rows: Vec<Value>,
  selected: usize,
  scroll: ScrollHandle,
  generation: u64,
  debounce: Option<Task<()>>,
  loading: usize,
}

impl Composer {
  pub fn new(window: &mut Window, cx: &mut Cx) -> Self {
    let objective = cx.new(|cx| TextareaState::new(window, cx).rows(3));
    cx.subscribe(&objective, |_, _, event: &InputEvent, cx| {
      if matches!(event, InputEvent::Change) {
        cx.notify();
      }
    })
    .detach();
    Self {
      picker: Default::default(),
      mentions: vec![],
      budget: cx.new(|cx| InputState::new(window, cx)),
      preview: None,
      trigger: None,
      objective,
      goal_request: 0,
      goal_busy: false,
      goal_open: false,
      goal_truncated: false,
      plan_open: false,
      rows: vec![],
      selected: 0,
      scroll: ScrollHandle::new(),
      generation: 0,
      debounce: None,
      loading: 0,
    }
  }
  pub fn close(&mut self) {
    self.generation += 1;
    self.trigger = None;
    self.rows.clear();
    self.selected = 0;
    self.loading = 0;
    self.debounce = None;
    self.scroll.set_offset(Point::default());
  }
}

impl Desktop {
  pub fn draft_key(&self) -> &str {
    if self.surface == Surface::Hotkey && self.active().is_empty() {
      ""
    } else {
      self.state["composerKey"].text()
    }
  }
  pub(super) fn draft(&self, cx: &Cx) -> Value {
    let (images, files): (Vec<_>, Vec<_>) =
      self.attachments.iter().partition(|p| composer::is_image(Path::new(p)));
    json!({"text":self.editor.read(cx).value().to_string(),"images":images,"files":files,"mentions":self.compose.mentions})
  }
  pub fn save_draft(&self, cx: &Cx) {
    if !self.draft_key().is_empty() {
      self.act("draft", json!([self.draft_key(), self.draft(cx)]));
    }
  }
  pub fn load_draft(&mut self, draft: &Value, window: &mut Window, cx: &mut Cx) {
    self.compose.close();
    self.attachments = draft["images"]
      .list()
      .iter()
      .chain(draft["files"].list())
      .filter_map(Value::as_str)
      .map(str::to_string)
      .collect();
    self.compose.mentions = draft["mentions"].list().to_vec();
    self.editor.update(cx, |edit, cx| edit.set_value(draft["text"].text().to_owned(), window, cx));
  }
  pub fn restore_draft(&mut self, data: &Value, window: &mut Window, cx: &mut Cx) {
    if data["key"] == self.draft_key()
      && self.editor.read(cx).value().is_empty()
      && self.attachments.is_empty()
      && self.compose.mentions.is_empty()
    {
      self.load_draft(&data["draft"], window, cx);
    }
  }
  pub fn prefill(&mut self, request: &Value, window: &mut Window, cx: &mut Cx) {
    for mention in request["skills"].list() {
      if !self.compose.mentions.iter().any(|m| m["kind"] == "skill" && m["name"] == mention["name"]) {
        self.compose.mentions.push(mention.clone());
      }
    }
    self.editor.update(cx, |edit, cx| {
      let value = request["text"].text();
      edit.set_value(value.to_string(), window, cx);
      edit.set_selections(vec![(value.len()..value.len(), false)], cx);
      edit.focus(window, cx);
    });
    self.save_draft(cx);
    self.act("prefillConsumed", json!([]));
  }

  pub(super) fn compose_input(&self, cx: &Cx) -> Textarea {
    let view = cx.weak_entity();
    Textarea::new(&self.editor).appearance(false).bordered(false).on_paste(move |item, _, cx| {
      let mut paths = Vec::<PathBuf>::new();
      let mut error = None;
      for entry in item.entries() {
        match entry {
          ClipboardEntry::ExternalPaths(files) => paths.extend_from_slice(files.paths()),
          ClipboardEntry::Image(image) => match attachments::write_image(image.bytes()) {
            Ok(file) => paths.push(file),
            Err(err) => error = Some(err.to_string()),
          },
          _ => {}
        }
      }
      if paths.is_empty() && error.is_none() {
        return false;
      }
      let view = view.clone();
      cx.defer(move |cx| {
        let _ = view.update(cx, |app, cx| {
          if let Some(error) = error {
            app.notice = error;
          }
          app.attach_files(&paths, cx);
        });
      });
      true
    })
  }
  fn commands(&self, query: &str) -> Vec<Value> {
    let s = &self.state;
    let thread = !self.active().is_empty();
    let busy = !s["chat"]["activeTurnId"].is_null();
    let q = query.to_ascii_lowercase();
    let mut rows = vec![];
    let mut push = |id: &str, label: &str, desc: &str, glyph: &str, disabled: bool| {
      if label.to_ascii_lowercase().contains(&q) {
        rows.push(json!({"kind":"command","name":id,"displayName":self.t(label),"description":self.t(desc),"glyph":glyph,"disabled":disabled}));
      }
    };
    if !thread {
      push("chat", "Chat", "Don't work in a project", "MessageSquareDashed", false);
    }
    push(
      "review",
      "Code review",
      "Review uncommitted changes or compare against a branch",
      "IconCmdCodeReview",
      false,
    );
    if thread {
      push(
        "compact",
        "Compact",
        if busy { "Wait for the current turn to finish" } else { "Compact this chat's context" },
        "ListCollapse",
        busy || s["codexThread"].is_null(),
      );
      push(
        "continue",
        "Continue in new chat",
        "Fork this chat into a new one",
        "IconCmdFork",
        busy || !s["canSwitchAgent"].flag(),
      );
    }
    push(
      "fast",
      "Fast",
      if s["serviceTier"] == "priority" {
        "Turn off Fast and return to standard speed"
      } else {
        "Turn on Fast for quicker responses"
      },
      "IconCmdFast",
      false,
    );
    push(
      "goal",
      "Goal",
      "Set a goal to keep pursuing",
      "IconCmdGoal",
      thread && s["codexThread"].is_null(),
    );
    push("init", "Init", "Create an AGENTS.md file with project instructions", "IconCmdInit", false);
    push("model", "Model", s["model"].as_str().unwrap_or("Choose model"), "IconCmdModel", false);
    push(
      "plan",
      "Plan mode",
      if s["planMode"].flag() { "Turn plan mode off" } else { "Turn plan mode on" },
      "IconCmdPlan",
      false,
    );
    push("reasoning", "Reasoning", s["effort"].as_str().unwrap_or("Default"), "IconCmdReasoning", false);
    if thread {
      push("side", "Side", "Open a side chat", "IconCmdSide", false);
    }
    rows
  }
  pub fn composer_changed(&mut self, cx: &mut Cx) {
    self.save_draft(cx);
    self.compose.close();
    let edit = self.editor.read(cx);
    if edit.is_composing() {
      return;
    }
    let Some(trigger) = Trigger::detect(&edit.value(), edit.cursor()) else {
      return;
    };
    let generation = self.compose.generation;
    let mut query = trigger.query.clone();
    let kind = trigger.kind;
    self.compose.trigger = Some(trigger);
    if kind == "slash" {
      self.compose.rows = self.commands(&query);
      self.compose.loading += 1;
      self.client.call("complete", json!(["prompt", query]), &format!("complete:{generation}:prompt"));
    }
    if kind == "file" && query.is_empty() {
      return;
    }
    self.compose.loading += 1;
    if kind == "file" {
      self.compose.debounce = Some(cx.spawn(async move |view, cx| {
        cx.background_executor().timer(Duration::from_millis(120)).await;
        let _ = view.update(cx, |app, _| {
          if app.compose.generation == generation {
            app.client.call(
              "complete",
              json!(["file", std::mem::take(&mut query)]),
              &format!("complete:{generation}:file"),
            );
          }
        });
      }));
    } else {
      self.client.call("complete", json!(["skill", query]), &format!("complete:{generation}:skill"));
    }
  }

  pub fn suggestion_reply(&mut self, key: &str, msg: &Value, window: &mut Window, cx: &mut Cx) {
    let Some(generation) = key.split(':').nth(1).and_then(|n| n.parse::<u64>().ok()) else {
      return;
    };
    if generation != self.compose.generation {
      return;
    }
    if key.ends_with(":insert") {
      if let Some(error) = msg["error"].as_str() {
        self.notice = error.to_owned();
        return;
      }
      self.insert_text(msg["value"].text(), window, cx);
      return;
    }
    self.compose.loading = self.compose.loading.saturating_sub(1);
    for value in msg["value"].list() {
      if value["kind"] == "prompt" {
        let index =
          self.compose.rows.iter().position(|v| v["kind"] == "skill").unwrap_or(self.compose.rows.len());
        self.compose.rows.insert(index, value.clone());
      } else {
        self.compose.rows.push(value.clone());
      }
    }
  }

  pub fn insert_text(&mut self, value: &str, window: &mut Window, cx: &mut Cx) {
    self.editor.update(cx, |s, cx| {
      s.replace(value.to_owned(), window, cx);
      s.focus(window, cx);
    });
    self.save_draft(cx);
  }
  pub fn pick_suggestion(&mut self, index: usize, win: &mut Window, cx: &mut Cx) {
    let Some(entry) = self.compose.rows.get(index).cloned() else {
      return;
    };
    if entry["disabled"].flag() {
      self.notice = self.t(if self.state["chat"]["activeTurnId"].is_null() {
        "Open a chat first"
      } else {
        "Wait for the current turn to finish"
      });
      return;
    }
    let Some(token) = self.compose.trigger.take() else {
      return;
    };
    self.compose.close();
    let name = entry["name"].text();
    let inserted = if entry["kind"] == "file" { format!("{name} ") } else { String::new() };
    self.editor.update(cx, |s, cx| {
      s.set_selections(vec![(token.range, false)], cx);
      s.replace(inserted, win, cx);
      s.focus(win, cx);
    });
    match entry["kind"].text() {
      "command" => {
        let s = &self.state;
        let action = match name {
          "chat" => run("setCwd", json!([s["appInfo"]["home"]])),
          "review" => Intent::Panel("review"),
          "compact" => run("api", json!(["rpc","thread/compact/start",{"threadId":s["codexThread"]}])),
          "continue" => run("forkConversation", json!([])),
          "fast" => run(
            "setServiceTier",
            json!([if s["serviceTier"] == "priority" { Value::Null } else { json!("priority") }]),
          ),
          "goal" => cmd("goal"),
          "init" => {
            run("sendMessage", json!(["Create an AGENTS.md file with project instructions", [], []]))
          }
          "model" | "reasoning" => menu("model"),
          "plan" => run("setPlanMode", json!([!s["planMode"].flag()])),
          "side" => Intent::Panel("sidechat"),
          _ => return,
        };
        self.trigger(
          action,
          point(win.viewport_size().width - px(280.), win.viewport_size().height - px(68.)),
          win,
          cx,
        );
      }
      "file" | "skill" => {
        self.compose.mentions.retain(|m| m["name"] != entry["name"] || m["kind"] != entry["kind"]);
        self.compose.mentions.push(entry);
      }
      "prompt" => {
        self.client.call("prompt", json!([name]), &format!("complete:{}:insert", self.compose.generation))
      }
      _ => {}
    }
    self.save_draft(cx);
    cx.notify();
  }

  pub fn suggestion_key(&mut self, stroke: &Keystroke, win: &mut Window, cx: &mut Cx) -> bool {
    if self.compose.trigger.is_none()
      || self.editor.read(cx).is_composing()
      || !self.editor.read(cx).focus_handle(cx).is_focused(win)
    {
      return false;
    }
    let count = self.compose.rows.len();
    match stroke.key.as_str() {
      "escape" => self.compose.close(),
      "up" if count > 0 => self.compose.selected = self.compose.selected.saturating_sub(1),
      "down" if count > 0 => self.compose.selected = (self.compose.selected + 1).min(count - 1),
      "enter" | "tab" if count > 0 => self.pick_suggestion(self.compose.selected, win, cx),
      _ => return false,
    }
    if self.compose.trigger.is_some() {
      self.compose.scroll.scroll_to_item(self.compose.selected);
    }
    true
  }
  pub(super) fn suggestions(&self, cx: &Cx) -> Option<Stateful<Div>> {
    let trigger = self.compose.trigger.as_ref()?;
    let c = self.colors;
    let mut panel = column()
      .id("suggestions")
      .absolute()
      .bottom(relative(1.))
      .mb(ui_size(6.))
      .left(ui_size(16.))
      .right(ui_size(16.))
      .gap(ui_size(2.))
      .max_h(ui_size(320.))
      .overflow_y_scroll()
      .track_scroll(&self.compose.scroll)
      .bg(c.raised)
      .rounded(ui_size(15.))
      .shadow(shadow(c.dark))
      .p(ui_size(6.))
      .occlude();
    if self.compose.rows.is_empty() {
      let message = match trigger.kind {
        "file" if trigger.query.is_empty() => "Type to search files",
        "file" if self.compose.loading > 0 => "Searching…",
        "file" => "No matching files",
        "slash" => "No matching commands",
        _ if self.compose.loading > 0 => "Loading skills…",
        _ => "No matching skills",
      };
      panel = panel.child(
        div()
          .px(ui_size(10.))
          .py(ui_size(8.))
          .text_size(ui_size(13.))
          .text_color(c.muted)
          .child(self.t(message)),
      );
    }
    for (index, r) in self.compose.rows.iter().enumerate() {
      let glyph = match r["kind"].text() {
        "skill" => "Sparkles",
        "file" => "File",
        "prompt" => "BookOpen",
        _ => r["glyph"].text(),
      };
      let label_text = if r["kind"] == "prompt" {
        format!("prompts:{}", r["name"].text())
      } else {
        r["displayName"].as_str().unwrap_or(r["name"].text()).to_string()
      };
      panel = panel.child(
        self
          .button(format!("suggestion-{index}"), command("pick-suggestion", json!(index)), cx)
          .w_full()
          .h(ui_size(36.))
          .justify_start()
          .px(ui_size(10.))
          .gap(ui_size(10.))
          .text_size(ui_size(13.))
          .when(index == self.compose.selected, |b| b.bg(c.hover))
          .when(r["disabled"].flag(), |b| b.opacity(0.5))
          .child(icon(glyph, 16.).text_color(c.sub))
          .child(label(label_text).max_w(relative(0.48)))
          .child(label(r["description"].text().to_owned()).flex_1().text_color(c.muted))
          .when(r["scope"].is_string(), |b| {
            b.child(div().text_size(ui_size(12.)).text_color(c.faint).child(self.t(r["scope"].text())))
          }),
      );
    }
    Some(panel)
  }
}

#[cfg(test)]
mod tests {
  use super::Trigger;
  #[test]
  fn detects_utf8_tokens_at_caret() {
    let text = "看一下 @中文.md 后半句";
    let pos = text.find(" 后").unwrap();
    let trigger = Trigger::detect(text, pos).unwrap();
    assert_eq!(&text[trigger.range], "@中文.md");
    assert_eq!(trigger.query, "中文.md");
    assert!(Trigger::detect(text, text.len()).is_none());
    assert_eq!(Trigger::detect("/Pla", 4).unwrap().kind, "slash");
    assert_eq!(Trigger::detect(" $skill", 7).unwrap().kind, "skill");
    assert!(Trigger::detect("a/b", 3).is_none());
  }
}
