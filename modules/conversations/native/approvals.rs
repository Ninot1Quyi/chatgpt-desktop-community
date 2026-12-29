use super::*;
use std::collections::HashMap;

#[derive(Default)]
pub struct Answers {
  // Keep raw inputs in the window that collected them. They are not draft
  // data and must not be persisted, logged or sent in snapshots.
  fields: HashMap<(String, String), Entity<InputState>>,
}

impl Desktop {
  pub fn sync_answers(&mut self, window: &mut Window, cx: &mut Cx) {
    let mut previous = std::mem::take(&mut self.answers.fields);
    for req in self.state["approvals"].list() {
      for question in req["questions"].list() {
        let id = req["reqId"].clone();
        let key = (id.to_string(), question["id"].text().to_owned());
        let field = previous.remove(&key).unwrap_or_else(|| {
          let field = cx.new(|cx| InputState::new(window, cx).masked(question["isSecret"].flag()));
          cx.subscribe_in(&field, window, move |app, _, event: &InputEvent, _, cx| {
            if matches!(event, InputEvent::PressEnter { .. }) {
              app.submit_answers(&id, cx);
            }
            cx.notify();
          })
          .detach();
          field
        });
        self.answers.fields.insert(key, field);
      }
    }
  }
  pub fn submit_answers(&self, id: &Value, cx: &Cx) {
    let Some(req) =
      self.state["approvals"].list().iter().find(|req| req["reqId"] == *id && req["kind"] == "userInput")
    else {
      return;
    };
    let mut answers = json!({});
    for q in req["questions"].list() {
      let key = q["id"].text();
      let Some(field) = self.answers.fields.get(&(id.to_string(), key.into())) else {
        return;
      };
      let value = field.read(cx).value();
      answers[key] = json!({"answers":if value.is_empty(){vec![]}else{vec![value.to_string()]}});
    }
    self.act("answerApproval", json!([id,null,{"answers":answers}]));
  }
  pub fn select_answer(&mut self, value: &Value, window: &mut Window, cx: &mut Cx) {
    if let Some(input) = self.answers.fields.get(&(value[0].to_string(), value[1].text().into())) {
      input.update(cx, |s, cx| s.set_value(value[2].text().to_owned(), window, cx));
    }
  }
  pub fn approval(&self, req: &Value, cx: &Cx) -> Stateful<Div> {
    let c = self.colors;
    let id = &req["reqId"];
    let kind = req["kind"].text();
    let (glyph, caption) = match kind {
      "command" => ("SquareTerminal", "Command"),
      "fileChange" => ("FilePen", "File changes"),
      "permissions" | "externalPermission" => ("Shield", "Permissions"),
      "userInput" => ("CircleHelp", "Question"),
      _ => ("MessageSquare", "Request"),
    };
    let mut card = column()
      .id(SharedString::from(format!("approval-{id}")))
      .gap(ui_size(9.))
      .border_1()
      .border_color(c.border)
      .rounded(ui_size(16.))
      .p(ui_size(14.))
      .bg(c.raised)
      .max_h(ui_size(290.))
      .overflow_y_scroll()
      .text_size(ui_size(13.))
      .child(
        row()
          .gap(ui_size(6.))
          .child(icon(glyph, 16.))
          .child(div().font_weight(FontWeight::MEDIUM).child(self.t(req["title"].text())))
          .child(space())
          .child(label(self.t(caption)).text_size(ui_size(12.)).text_color(c.muted)),
      );
    for key in ["reason", "cwd", "command"] {
      if let Some(value) = req[key].as_str() {
        card = card.child(
          div()
            .flex_none()
            .text_color(c.sub)
            .when(key == "command", |d| {
              d.font_family(shell::MONO).rounded(ui_size(8.)).bg(c.under).p(ui_size(9.))
            })
            .child(value.to_owned()),
        );
      }
    }
    for item in req["files"].list() {
      card = card.child(label(item.text().to_owned()).font_family(shell::MONO));
    }
    if kind == "externalPermission" {
      card = card.child(
        label(format!("{} · {}", req["providerLabel"].text(), req["toolCall"]["title"].text()))
          .text_color(c.muted),
      );
    }
    for data in [&req["permissions"], &req["toolCall"]["rawInput"]] {
      if !data.is_null() {
        card = card.child(
          div()
            .flex_none()
            .p(ui_size(9.))
            .font_family(shell::MONO)
            .rounded(ui_size(8.))
            .bg(c.under)
            .text_size(ui_size(12.))
            .child(serde_json::to_string_pretty(data).unwrap_or_default()),
        );
      }
    }
    let mut buttons = row().gap(ui_size(6.)).flex_none().flex_wrap();
    let send = |answer: &Value| run("answerApproval", json!([id, answer]));
    match kind {
      "userInput" => {
        for q in req["questions"].list() {
          let qid = q["id"].text();
          let Some(input) = self.answers.fields.get(&(id.to_string(), qid.to_owned())) else {
            continue;
          };
          card = card.child(
            div().flex_none().font_weight(FontWeight::MEDIUM).child(q["question"].text().to_owned()),
          );
          if !q["options"].list().is_empty() {
            let selected = input.read(cx).value();
            let mut options = row().flex_none().flex_wrap().gap(ui_size(6.));
            for (index, opt) in q["options"].list().iter().enumerate() {
              let label = opt["label"].text();
              options = options.child(
                self
                  .button(
                    format!("option-{qid}-{index}"),
                    command("select-answer", json!([id, qid, label])),
                    cx,
                  )
                  .border_1()
                  .border_color(c.border)
                  .text_size(ui_size(12.))
                  .when(selected.as_ref() == label, |s| {
                    s.border_color(c.accent).bg(c.accent_soft).text_color(c.accent)
                  })
                  .child(label.to_owned()),
              );
            }
            card = card.child(options);
            if let Some(choice) = q["options"].list().iter().find(|opt| opt["label"] == selected.as_ref())
            {
              card = card.child(
                div()
                  .text_size(ui_size(12.))
                  .text_color(c.muted)
                  .child(choice["description"].text().to_string()),
              );
            }
          }
          if q["options"].list().is_empty() || q["isOther"].flag() {
            card = card.child(Input::new(input));
          }
        }
        buttons = buttons.justify_end().child(
          self
            .solid_button("submit-approval", command("submit-answers", id.clone()), cx)
            .bg(c.fg)
            .text_color(c.surface)
            .child(self.tr("Submit", "提交")),
        );
      }
      "externalPermission" => {
        for option in req["options"].list() {
          let option_id = &option["optionId"];
          let reject = option["kind"].text().starts_with("reject");
          buttons = buttons.child(
            self
              .solid_button(option_id.text().to_string(), send(option_id), cx)
              .when(reject, |b| b.text_color(c.danger))
              .when(!reject, |b| b.bg(c.fg).text_color(c.surface))
              .child(option["name"].as_str().unwrap_or(option_id.text()).to_string()),
          );
        }
        buttons = buttons.child(
          self
            .button("cancel-permission", send(&Value::Null), cx)
            .text_color(c.muted)
            .child(self.t("Cancel")),
        );
      }
      _ => {
        buttons = buttons.child(
          self.solid_button("accept", send(&json!("accept")), cx).bg(c.fg).text_color(c.surface).child(
            if kind == "elicitation" {
              self.t("Accept")
            } else {
              self.tr("Allow once", "仅允许一次")
            },
          ),
        );
        if kind != "elicitation" {
          buttons = buttons.child(
            row()
              .border_1()
              .border_color(c.border)
              .rounded(ui_size(8.))
              .child(
                self
                  .button("session", send(&json!("acceptForSession")), cx)
                  .child(self.tr("Allow for session", "本次会话允许")),
              )
              .child(
                self
                  .button("scope", Intent::Menu("approval-scope", req.clone()), cx)
                  .border_l_1()
                  .border_color(c.border)
                  .child(icon("ChevronDown", 12.)),
              ),
          );
        }
        buttons = buttons.child(
          self
            .button("decline", send(&json!("decline")), cx)
            .text_color(c.danger)
            .child(self.tr("Deny", "拒绝")),
        );
      }
    }
    card.child(buttons)
  }
}
