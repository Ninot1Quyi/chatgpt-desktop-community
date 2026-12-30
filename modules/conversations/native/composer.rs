use super::*;
use gpui_component::{Sizable, Size};
use std::path::PathBuf;

pub fn permission_label(id: &str) -> &'static str {
  match id {
    "approve" => "Approve for me",
    "full" => "Full access",
    "custom" => "Custom (config.toml)",
    _ => "Ask for approval",
  }
}

pub(super) fn is_image(path: &Path) -> bool {
  path.extension().and_then(|v| v.to_str()).is_some_and(|v| {
    matches!(v.to_ascii_lowercase().as_str(), "png" | "jpeg" | "jpg" | "gif" | "webp" | "avif")
  })
}

impl Desktop {
  pub fn send_message(&mut self, win: &mut Window, cx: &mut Cx) {
    if self.modal.is_some()
      || self.state["chat"]["readOnly"].flag()
      || self.state["historyStatus"]["operation"].is_string()
      || self.state["chat"]["handoffPhase"].is_string()
    {
      return;
    }
    let input = self.editor.read(cx).value().to_string();
    if input.trim().is_empty() && self.attachments.is_empty() && self.compose.mentions.is_empty() {
      return;
    }
    if !self.active().is_empty() && !self.state["chat"]["loaded"].flag() {
      return;
    }
    if !self.state["models"].list().iter().any(|m| m["model"] == self.state["model"]) {
      self.notice = self.tr("Select an available model first.", "请先选择可用模型。");
      return;
    }
    self.act("compose", json!([self.draft_key(), self.draft(cx)]));
    self.compose.close();
    self.compose.mentions.clear();
    self.editor.update(cx, |s, cx| {
      s.set_value("", win, cx);
      s.focus(win, cx);
    });
    self.attachments.clear();
    self.follow_end();
    cx.notify();
  }

  pub fn attach_files(&mut self, paths: &[PathBuf], cx: &mut Cx) {
    for path in paths {
      let text = path.to_string_lossy().to_string();
      if path.is_absolute() && !self.attachments.contains(&text) {
        self.attachments.push(text);
      }
    }
    self.save_draft(cx);
    cx.notify();
  }
  pub fn chat_command(&mut self, key: &str, v: &Value, win: &mut Window, cx: &mut Cx) -> bool {
    match key {
      "attach" => {
        let draft = self.draft_key().to_owned();
        cx.spawn_in(win, async move |this, cx| {
          if let Some(files) = rfd::AsyncFileDialog::new().pick_files().await {
            let paths = files.into_iter().map(|file| file.path().to_owned()).collect::<Vec<_>>();
            let _ = this.update(cx, |app, cx| {
              if app.draft_key() == draft {
                app.attach_files(&paths, cx);
              } else {
                app.notice =
                  app.tr("Chat changed. Select the files again.", "对话已切换，请重新选择文件。");
                cx.notify();
              }
            });
          }
        })
        .detach();
      }
      "detach" => {
        self.attachments.retain(|path| path != v.text());
        self.save_draft(cx);
      }
      "pick-suggestion" => self.pick_suggestion(v.as_u64().unwrap_or_default() as usize, win, cx),
      "detach-mention" => {
        self.compose.mentions.retain(|m| m != v);
        self.save_draft(cx);
      }
      "preview-image" => self.compose.preview = v.as_str().and_then(super::viewer::Preview::new),
      "preview-zoom" => self.zoom_preview(v == "in", win),
      "close-preview" => self.compose.preview = None,
      "branch" | "copy-reply" | "pull" | "thumbs_up" | "thumbs_down" => {
        if let Some(turn) = v.as_u64().and_then(|i| self.turns.get(i as usize)) {
          let copy = key == "copy-reply";
          let args = json!([if copy { "copy" } else { key }, self.active(), turn["index"], turn["id"]]);
          if copy {
            self.client.call("replyAction", args, "copy-reply");
          } else {
            self.act("replyAction", args);
          }
        }
      }
      "web-preview" => self.open_preview_url(v.text(), win, cx),
      "focus-editor" => self.editor.update(cx, |s, cx| s.focus(win, cx)),
      "attach-text" => {
        let value = self.editor.read(cx).value();
        let next = if value.is_empty() { v.text().to_owned() } else { format!("{value} {}", v.text()) };
        self.editor.update(cx, |s, cx| {
          s.set_value(next.clone(), win, cx);
          s.set_selections(vec![(next.len()..next.len(), false)], cx);
          s.focus(win, cx);
        });
        self.save_draft(cx);
      }
      "citations" => self.present("citations", v.clone(), win, cx),
      "jump-turn" => {
        if let Some(i) = v.as_u64().map(|n| n as usize).filter(|i| *i < self.turns.len()) {
          self.find.selected_turn = Some(i);
          self.scroll.pause_following_tail();
          self.scroll.scroll_to(ListOffset { item_ix: i, offset_in_item: px(0.) });
          self.following = false;
        }
      }
      "quote" => {
        let original = self.editor.read(cx).value();
        let quote = v.text().lines().map(|line| format!("> {line}")).collect::<Vec<_>>().join("\n");
        self.editor.update(cx, |s, cx| {
          s.set_value(format!("{quote}\n\n{original}"), win, cx);
          s.focus(win, cx);
        });
      }
      "voice" => self.toggle_voice(),
      "expand-goal" => self.compose.goal_open = !self.compose.goal_open,
      "scrollBottom" => self.follow_end(),
      "find" | "find-next" | "find-prev" | "find-close" => self.find_action(key, win, cx),
      "select-answer" => self.select_answer(v, win, cx),
      "submit-answers" => self.submit_answers(v, cx),
      _ => return false,
    }
    true
  }
  pub fn composer(&self, cx: &Cx) -> Div {
    let c = self.colors;
    let chat = &self.state["chat"];
    let busy = !chat["activeTurnId"].is_null();
    let empty = self.editor.read(cx).value().trim().is_empty()
      && self.attachments.is_empty()
      && self.compose.mentions.is_empty();
    let compact = self.surface != Surface::Main && self.active().is_empty();
    let inset = if compact { 8. } else { 16. };
    let mut area = column()
      .relative()
      .w_full()
      .flex_none()
      .max_w(ui_size(768.))
      .px(ui_size(inset))
      .pb(ui_size(inset))
      .gap(ui_size(8.));
    if let Some(list) = self.suggestions(cx) {
      area = area.child(list);
    }
    let status = &self.state["historyStatus"];
    if let Some(text) = status["text"].as_str() {
      area = area.child(
        row()
          .w_full()
          .px(ui_size(12.))
          .gap(ui_size(8.))
          .text_size(ui_size(12.))
          .text_color(c.danger)
          .child(div().flex_1().min_w_0().child(text.to_owned()))
          .when(status["retry"].flag() && !empty, |line| {
            line.child(
              self
                .button("retry-history", cmd("send"), cx)
                .h(ui_size(24.))
                .rounded(ui_size(6.))
                .text_color(c.fg)
                .child(self.t("Retry")),
            )
          })
          .when_some(status["operation"].as_str(), |line, operation| {
            line.child(
              self
                .button(
                  "clear-sync-marker",
                  run("clearPendingSync", json!([self.active(), operation])),
                  cx,
                )
                .h(ui_size(26.))
                .px(ui_size(9.))
                .rounded(ui_size(7.))
                .bg(c.under)
                .flex_none()
                .text_color(c.fg)
                .child(self.t("Checked, clear marker")),
            )
          }),
      );
    }
    if let Some(plan) = self.plan_chip(cx) {
      area = area.child(plan);
    }
    for approval in self.state["approvals"]
      .list()
      .iter()
      .filter(|a| a["threadId"].is_null() || a["threadId"] == self.active())
    {
      area = area.child(self.approval(approval, cx));
    }
    if self.state["pendingNewThread"].flag() {
      area = area.child(self.t("Starting chat…"));
    }
    if let Some(goal) = self.goal_chip(cx) {
      area = area.child(goal);
    }
    let mut pending =
      row().w_full().flex_wrap().gap(ui_size(6.)).text_size(ui_size(12.)).text_color(c.sub);
    let mut has_pending = false;
    for (i, q) in self.state["queue"].list().iter().filter(|q| q["threadId"] == self.active()).enumerate()
    {
      has_pending = true;
      pending = pending.child(
        row()
          .h(ui_size(28.))
          .max_w_full()
          .gap(ui_size(6.))
          .pl(ui_size(12.))
          .pr(ui_size(6.))
          .border_1()
          .border_color(c.border)
          .rounded_full()
          .child(label(q["text"].text().to_owned()))
          .child(
            self
              .button(
                format!("remove-queued-{i}"),
                run("removeQueuedMessage", json!([q["threadId"], q["id"]])),
                cx,
              )
              .size(ui_size(16.))
              .px_0()
              .child(icon("X", 11.)),
          ),
      );
    }
    if has_pending {
      area = area.child(pending);
    }
    let mut form = column()
      .id("composer")
      .w_full()
      .flex_none()
      .gap(ui_size(4.))
      .bg(if c.dark { rgb(0x262626).into() } else { c.surface })
      .rounded(ui_size(25.))
      .shadow(shadow(c.dark))
      .p(ui_size(8.))
      .on_drop(cx.listener(|app, paths: &ExternalPaths, _, cx| app.attach_files(paths.paths(), cx)));
    if !self.compose.mentions.is_empty() {
      let mut mentions = row().flex_wrap().gap(ui_size(5.)).px(ui_size(4.));
      for (i, m) in self.compose.mentions.iter().enumerate() {
        mentions = mentions.child(
          self
            .button(format!("mention-{i}"), command("detach-mention", m.clone()), cx)
            .bg(c.accent_soft)
            .text_color(c.accent)
            .max_w(ui_size(225.))
            .text_size(ui_size(13.))
            .child(icon(if m["kind"] == "skill" { "Sparkles" } else { "File" }, 14.))
            .child(label(m["displayName"].as_str().unwrap_or(m["name"].text()).to_string()))
            .child(icon("X", 12.)),
        );
      }
      form = form.child(mentions);
    }
    if !self.attachments.is_empty() {
      let mut chips = row().flex_wrap().gap(ui_size(6.)).p(ui_size(4.));
      for file in &self.attachments {
        let path = Path::new(file);
        let mut chip =
          self.button(file.clone(), command("detach", json!(file)), cx).bg(c.hover).max_w(ui_size(240.));
        if let Some(source) = markdown::image_source(file) {
          chips = chips.child(
            self
              .button(format!("preview-{file}"), command("preview-image", json!(file)), cx)
              .size(ui_size(54.))
              .rounded(ui_size(9.))
              .overflow_hidden()
              .p_0()
              .child(img(source).size_full().object_fit(ObjectFit::Cover)),
          );
          chip = chip.max_w(ui_size(120.));
        }
        chips = chips.child(
          chip
            .child(label(path.file_name().unwrap_or_default().to_string_lossy().into_owned()))
            .child(icon("X", 12.)),
        );
      }
      form = form.child(chips);
    }
    if compact && self.surface == Surface::Hotkey {
      return area.child(
        form.p(ui_size(6.)).child(
          row()
            .gap(ui_size(4.))
            .child(self.tool("add", "IconComposerPlus", menu("plus"), cx))
            .child(
              div().flex_1().min_w_0().child(
                self
                  .compose_input(cx)
                  .with_size(Size::XSmall)
                  .w_full()
                  .text_size(ui_size(14.))
                  .line_height(ui_size(24.)),
              ),
            )
            .child(div().text_size(ui_size(13.)).text_color(c.muted).child(self.t("Instant")))
            .child(if self.voice.running {
              self
                .solid_tool("voice", "MicOff", cmd("voice"), cx)
                .bg(c.danger)
                .text_color(white())
                .rounded_full()
            } else {
              self.tool("voice", "IconComposerMic", cmd("voice"), cx)
            })
            .child(
              self
                .solid_button("send", cmd("send"), cx)
                .size(ui_size(28.))
                .rounded_full()
                .px_0()
                .bg(if empty { c.fg.opacity(0.48) } else { c.fg })
                .text_color(c.surface)
                .child(icon("ArrowUp", 16.)),
            ),
        ),
      );
    }
    form = form.child(
      div().min_h(ui_size(51.)).pt(ui_size(5.)).child(
        self
          .compose_input(cx)
          .with_size(Size::XSmall)
          .w_full()
          .text_size(ui_size(14.))
          .line_height(ui_size(20.)),
      ),
    );
    let perm = self.state["permission"].text();
    let mut tools = row()
      .gap(ui_size(3.))
      .w_full()
      .h(ui_size(28.))
      .text_size(ui_size(13.))
      .child(self.tool("add", "IconComposerPlus", menu("plus"), cx))
      .child(
        self
          .button("permission", menu("permission"), cx)
          .relative()
          .px(ui_size(5.))
          .rounded_full()
          .gap(ui_size(4.))
          .when(self.popup.as_ref().is_some_and(|p| p.name == "permission"), |d| d.bg(c.hover))
          .text_color(if perm == "full" { c.warning } else { c.muted })
          .child(self.compose.picker.permission_anchor())
          .child(icon("ShieldAlert", 16.))
          .child(self.t(permission_label(perm))),
      )
      .child(div().w(ui_size(1.)).h(ui_size(14.)).bg(c.light));
    if self.state["planMode"].flag() {
      tools = tools.child(
        self
          .button("plan", run("setPlanMode", json!([false])), cx)
          .text_color(c.accent)
          .child(self.t("Plan"))
          .child(icon("X", 12.)),
      );
    }
    let blocked = status["operation"].is_string()
      || (chat["handoffPhase"].is_string() && !empty)
      || matches!(chat["syncStage"].as_str(), Some("saving" | "rollback"));
    let submit = if blocked {
      Intent::Disabled
    } else if chat["syncStage"] == "ready" {
      run("cancelHistorySync", json!([self.active(), chat["activeTurnId"]]))
    } else if busy && empty {
      run("interrupt", json!([]))
    } else {
      cmd("send")
    };
    tools = tools
      .child(space())
      .child(self.model_chip(cx))
      .child(if self.voice.running {
        self
          .solid_tool("voice", "MicOff", cmd("voice"), cx)
          .bg(c.danger)
          .text_color(white())
          .rounded_full()
      } else {
        self.tool("voice", "IconComposerMic", cmd("voice"), cx)
      })
      .child(
        self
          .solid_button("send", submit, cx)
          .size(ui_size(28.))
          .rounded_full()
          .px_0()
          .bg(if blocked || (empty && !busy) { c.fg.opacity(0.48) } else { c.fg })
          .text_color(c.surface)
          .child(icon(if busy && empty { "IconStop" } else { "ArrowUp" }, 16.)),
      );
    if self.active().is_empty() && !compact {
      area = area.child(self.home_context(cx));
    }
    area.child(form.child(tools))
  }
}
