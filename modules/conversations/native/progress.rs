use super::*;
use gpui_component::{Sizable, spinner::Spinner};

impl Desktop {
  pub fn open_goal(&mut self, win: &mut Window, cx: &mut Cx) {
    self.compose.goal_request += 1;
    self.compose.goal_busy = false;
    let goal = &self.state["chat"]["goal"];
    let amount = goal["tokenBudget"].as_u64().map(|v| v.to_string()).unwrap_or_default();
    let hint = self.t("Token budget (optional)");
    self.compose.budget.update(cx, |s, cx| {
      s.set_value(amount, win, cx);
      s.set_placeholder(hint, win, cx);
    });
    let hint = self.t("Describe your goal, define measurable outcomes for best results");
    self.compose.objective.update(cx, |s, cx| {
      s.set_value(goal["objective"].text().to_owned(), win, cx);
      s.set_placeholder(hint, win, cx);
      s.focus(win, cx);
    });
    self.modal = Some(("goal".into(), self.state["codexThread"].clone()));
    cx.notify();
  }

  pub fn goal_disabled(&self, cx: &Cx) -> bool {
    self.compose.goal_busy
      || !self.state["codexThread"].is_string()
      || self.compose.objective.read(cx).value().trim().is_empty()
  }

  pub fn submit_goal(&mut self, cx: &mut Cx) {
    if self.goal_disabled(cx) {
      return;
    }
    let mut patch = json!({"objective":self.compose.objective.read(cx).value().trim()});
    let budget = self.compose.budget.read(cx).value();
    if !budget.trim().is_empty() {
      let Some(n) = budget.trim().parse::<u64>().ok().filter(|v| *v > 0 && *v < 1 << 53) else {
        self.notice = self.tr("Enter a positive token budget.", "请输入正整数作为令牌预算。");
        cx.notify();
        return;
      };
      patch["tokenBudget"] = json!(n);
    }
    self.notice.clear();
    self.compose.goal_busy = true;
    self.client.call(
      "goal",
      json!([patch, self.state["codexThread"]]),
      &format!("goal:{}", self.compose.goal_request),
    );
    cx.notify();
  }

  pub fn goal_reply(&mut self, key: &str, response: &Value, win: &mut Window, cx: &mut Cx) {
    if key != format!("goal:{}", self.compose.goal_request)
      || !self.modal.as_ref().is_some_and(|(k, _)| k == "goal")
    {
      return;
    }
    self.compose.goal_busy = false;
    if let Some(error) = response["error"].as_str() {
      self.notice = format!("{}{}", self.tr("Goal failed: ", "设置目标失败："), error);
    } else {
      self.modal = None;
      self.editor.update(cx, |editor, cx| editor.focus(win, cx));
    }
  }

  pub(super) fn goal_chip(&self, cx: &Cx) -> Option<Div> {
    let goal = &self.state["chat"]["goal"];
    let text = goal["objective"].as_str().filter(|v| !v.is_empty())?;
    if !self.state["codexThread"].is_string() {
      return None;
    }
    let c = self.colors;
    let open = self.compose.goal_open;
    let more = self.compose.goal_truncated;
    let paused = goal["status"] == "paused";
    let status = if paused { "active" } else { "paused" };
    let elapsed = self.state["progress"]["elapsed"].text().to_string();
    let mut line = row()
      .w_full()
      .h(ui_size(34.))
      .px(ui_size(9.))
      .gap(ui_size(3.))
      .text_size(ui_size(14.))
      .line_height(ui_size(16.))
      .child(icon("IconCmdGoal", 14.).text_color(c.muted))
      .child(div().mx(ui_size(4.)).flex_none().child(self.t("Pursuing goal")));
    if open {
      line = line.child(space());
    } else {
      let full = text.to_owned();
      let this = cx.weak_entity();
      let measure = canvas(
        move |bounds, window, cx| {
          let run = window.text_style().to_run(full.len());
          let truncated = full.contains('\n')
            || window.text_system().shape_line(full.into(), px(14.), &[run], None).width
              > bounds.size.width + px(if more { 27. } else { 0. });
          if truncated != more {
            cx.defer(move |cx| {
              let _ = this.update(cx, |app, cx| {
                app.compose.goal_truncated = truncated;
                cx.notify();
              });
            });
          }
        },
        |_, _, _, _| (),
      )
      .absolute()
      .inset_0();
      line = line.child(
        label(text.replace(['\r', '\n'], " ")).relative().text_color(c.muted).flex_1().child(measure),
      );
    }
    if !elapsed.is_empty() {
      line = line.child(div().flex_none().text_color(c.muted).child(elapsed));
    }
    line = line
      .child(self.tool("edit-goal", "IconGoalEdit", cmd("goal"), cx).size(ui_size(24.)))
      .child(
        self
          .tool(
            "pause-goal",
            if paused { "IconGoalResume" } else { "IconGoalPause" },
            run("goal", json!([{"status":status},self.state["codexThread"]])),
            cx,
          )
          .size(ui_size(24.)),
      )
      .child(
        self
          .tool("clear-goal", "IconGoalTrash", run("goal", json!([null, self.state["codexThread"]])), cx)
          .size(ui_size(24.)),
      );
    if open || more {
      line = line.child(
        self
          .tool("expand-goal", if open { "ChevronDown" } else { "ChevronRight" }, cmd("expand-goal"), cx)
          .size(ui_size(24.)),
      );
    }
    let mut chip = column()
      .w_full()
      .rounded(ui_size(18.))
      .border_1()
      .border_color(c.light)
      .bg(c.surface.opacity(0.7))
      .child(line);
    if open {
      chip = chip.child(
        div()
          .id("goal-body")
          .overflow_y_scroll()
          .px(ui_size(12.))
          .pb(ui_size(8.))
          .max_h(ui_size(120.))
          .text_color(c.muted)
          .child(text.to_owned()),
      );
    }
    Some(chip)
  }

  pub(super) fn plan_chip(&self, cx: &Cx) -> Option<Button> {
    let steps = self.state["chat"]["plan"]["steps"].list();
    let progress = &self.state["progress"];
    let current = progress["current"].as_u64()? as usize;
    let step = steps.get(current)?;
    let c = self.colors;
    let mut line = row()
      .gap(ui_size(8.))
      .h(ui_size(36.))
      .max_w_full()
      .px(ui_size(12.))
      .rounded_full()
      .border_1()
      .border_color(c.light)
      .text_size(ui_size(14.))
      .bg(c.raised.opacity(0.7));
    if step["status"] == "inProgress" {
      line = if self.reduce_motion(cx) {
        line.child(icon("Circle", 13.).text_color(c.accent))
      } else {
        line.child(Spinner::new().with_size(px(13.)).color(c.accent))
      };
    } else {
      line = line.child(icon("Check", 13.).text_color(c.success));
    }
    line = line
      .child(div().flex_none().child(format!(
        "{} {} / {}",
        self.tr("Step", "步骤"),
        current + 1,
        steps.len()
      )))
      .child(div().text_color(c.muted).child("·"));
    let files = progress["count"].as_u64().unwrap_or(0);
    if files > 0 {
      let title = if self.zh {
        format!("修改了 {files} 个文件")
      } else {
        format!("{} file{} changed", files, if files == 1 { "" } else { "s" })
      };
      let mut review = self
        .button("plan-files", Intent::Panel("review"), cx)
        .min_w_0()
        .flex_shrink(1.)
        .px_0()
        .text_color(c.muted)
        .child(label(title));
      for (key, sign, color) in [("added", "+", c.success), ("deleted", "-", c.danger)] {
        if let Some(n) = progress[key].as_u64().filter(|n| *n > 0) {
          review = review.child(div().text_color(color).child(format!("{sign}{n}")));
        }
      }
      line = line.child(review);
    } else {
      line = line
        .child(label(step["step"].as_str().unwrap_or("Plan complete").to_owned()).text_color(c.muted));
    }
    let mut root = row()
      .id("turn-plan")
      .relative()
      .max_w_full()
      .self_start()
      .on_hover(cx.listener(|app, inside: &bool, _, cx| {
        app.compose.plan_open = *inside;
        cx.notify();
      }))
      .child(line);
    if self.compose.plan_open {
      let mut list = column()
        .id("plan-steps")
        .max_h(ui_size(260.))
        .overflow_y_scroll()
        .gap(ui_size(9.))
        .p(ui_size(12.))
        .occlude()
        .text_size(ui_size(13.))
        .bg(c.raised)
        .border_1()
        .border_color(c.light)
        .rounded(ui_size(14.))
        .shadow(shadow(c.dark));
      for (i, step) in steps.iter().enumerate() {
        let done = step["status"] == "completed";
        let active = step["status"] == "inProgress";
        let color = if done {
          c.success
        } else if active {
          c.accent
        } else {
          c.faint
        };
        let circle = row()
          .flex_none()
          .size(ui_size(16.))
          .rounded_full()
          .border_1()
          .border_color(color)
          .mt(ui_size(2.))
          .justify_center()
          .text_size(ui_size(10.))
          .text_color(color);
        list = list.child(
          row()
            .items_start()
            .gap(ui_size(8.))
            .child(if done {
              circle.bg(c.success).child(icon("Check", 10.).text_color(white()))
            } else {
              circle.child((i + 1).to_string())
            })
            .child(
              div()
                .min_w_0()
                .flex_1()
                .when(done, |s| s.line_through())
                .text_color(if active { c.fg } else { c.muted })
                .child(step["step"].text().to_string()),
            ),
        );
      }
      root = root.child(
        div().absolute().bottom(ui_size(36.)).left_0().pb(ui_size(6.)).w(ui_size(350.)).child(list),
      );
    }
    Some(root)
  }
}
