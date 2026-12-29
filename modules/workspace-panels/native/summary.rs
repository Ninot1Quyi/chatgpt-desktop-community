use super::*;

impl Desktop {
  fn section_files(&self, key: &str, floating: bool, cx: &Cx) -> Div {
    let c = self.colors;
    let list = self.state["files"][key].list();
    let output = key == "outputs";
    let title = if output { self.tr("Outputs", "输出") } else { self.tr("Sources", "来源") };
    let mut heading = row()
      .h(ui_size(34.))
      .px(ui_size(6.))
      .text_color(c.muted)
      .text_size(ui_size(12.))
      .child(title)
      .child(space());
    if floating {
      heading = heading.child(
        self
          .tool(if output { "open-output" } else { "open-source" }, "Plus", Intent::Panel("files"), cx)
          .size(ui_size(22.)),
      );
    }
    let mut section =
      column().flex_none().border_b_1().border_color(c.light).pb(ui_size(6.)).child(heading);
    let group = format!("summary-{key}");
    let count = if self.expanded.contains(&group) || floating { list.len() } else { list.len().min(5) };
    if count == 0 {
      let empty = if output {
        self.tr("Nothing produced yet", "还没有生成文件")
      } else {
        self.tr("No sources attached", "还没有添加来源")
      };
      section = section.child(
        div().px(ui_size(6.)).pb(ui_size(10.)).text_color(c.muted).text_size(ui_size(12.)).child(empty),
      );
    }
    for (i, file) in list.iter().take(count).enumerate() {
      let path = &file["path"];
      let kind = file["kind"].text();
      let glyph = match kind {
        "url" => "Globe",
        "image" => "Image",
        "skill" => "Sparkles",
        _ => "File",
      };
      let action = if kind == "url" {
        run("api", json!(["openExternal", path]))
      } else {
        command("read-in-panel", path.clone())
      };
      let mut line = row().w_full().min_w_0().child(
        self
          .button(format!("{key}-file-{i}"), action, cx)
          .min_w_0()
          .flex_1()
          .justify_start()
          .gap(ui_size(8.))
          .text_size(ui_size(13.))
          .child(if glyph == "File" { file_icon(path.text(), 14., c.dark) } else { icon(glyph, 14.) })
          .child(label(file["name"].text().to_owned()).min_w_0().flex_1()),
      );
      if kind != "url" {
        line = line.child(
          self
            .button(format!("show-{key}-{i}"), run("api", json!(["showItemInFolder", path])), cx)
            .size(ui_size(25.))
            .px_0()
            .child(icon("FolderOpen", 14.).text_color(c.muted)),
        );
      }
      section = section.child(line);
    }
    if list.len() > 5 && !floating {
      let name = if count == 5 {
        format!("{} {}", self.tr("Show more", "显示更多"), list.len() - 5)
      } else {
        self.tr("Show less", "收起")
      };
      section = section.child(
        self
          .button(group.clone(), command("expand", json!(group)), cx)
          .child(name)
          .text_size(ui_size(12.))
          .text_color(c.sub),
      );
    }
    section
  }

  pub fn context_view(&self, cx: &Cx) -> Div {
    let c = self.colors;
    if self.state["files"]["outputs"].list().is_empty()
      && self.state["files"]["sources"].list().is_empty()
    {
      return column()
        .flex_1()
        .min_h_0()
        .items_center()
        .justify_center()
        .text_center()
        .gap(ui_size(5.))
        .p(ui_size(20.))
        .child(icon("Folder", 26.).text_color(c.muted))
        .child(self.tr("No files yet", "还没有文件"))
        .child(div().text_size(ui_size(12.)).text_color(c.muted).child(self.tr(
          "Files created or used in this chat will appear here",
          "本次对话中创建或使用过的文件将显示在这里",
        )));
    }
    column().min_h_0().flex_1().child(
      column()
        .id("context-files")
        .overflow_y_scroll()
        .size_full()
        .px(ui_size(10.))
        .child(self.section_files("outputs", false, cx))
        .child(self.section_files("sources", false, cx)),
    )
  }

  pub fn outputs_view(&self, cx: &Cx) -> Stateful<Div> {
    let c = self.colors;
    let info = &self.state["outputGit"];
    let head = |text: String| {
      div()
        .h(ui_size(32.))
        .flex_none()
        .pt(ui_size(8.))
        .px(ui_size(8.))
        .text_color(c.muted)
        .text_size(ui_size(12.))
        .child(text)
    };
    let mut scroll = column()
      .id("summary-scroll")
      .overflow_y_scroll()
      .min_h_0()
      .flex_1()
      .px(ui_size(8.))
      .pb(ui_size(10.));
    if info["valid"].flag() {
      scroll = scroll.child(head(self.tr("Environment", "环境"))).child(
        self
          .button("changes", Intent::Panel("review"), cx)
          .gap(ui_size(8.))
          .child(icon("Layers", 15.))
          .child(self.tr("Changes", "更改"))
          .child(space())
          .child(div().text_color(c.success).child(format!("+{}", info["added"])))
          .child(div().text_color(c.danger).child(format!("-{}", info["deleted"])))
          .child(icon("ChevronDown", 12.)),
      );
      if !info["branch"].text().is_empty() {
        scroll = scroll.child(
          self
            .button("copy-branch", command("copy", info["branch"].clone()), cx)
            .justify_start()
            .gap(ui_size(8.))
            .child(icon("GitBranch", 14.))
            .child(label(info["branch"].text().to_owned())),
        );
      }
      scroll = scroll.child(
        self
          .button(
            "compare-branch",
            run(
              "sendMessage",
              json!(["Compare this branch against the base branch and summarize the differences"]),
            ),
            cx,
          )
          .gap(ui_size(8.))
          .child(icon("GitCompareArrows", 14.))
          .child(self.tr("Compare branch", "比较分支"))
          .child(space())
          .child(icon("ArrowUpRight", 12.)),
      );
    }
    if !self.state["files"]["outputs"].list().is_empty() {
      scroll = scroll.child(self.section_files("outputs", true, cx));
    }
    let agents = self.state["files"]["agents"].list();
    if !agents.is_empty() {
      let running = agents.iter().filter(|a| a["label"] == "working").count();
      let details = self.expanded.contains("output-agents");
      let summary = if self.zh {
        format!("{} 个运行中，{} 个已完成", running, agents.len() - running)
      } else {
        format!("{} working, {} done", running, agents.len() - running)
      };
      scroll = scroll.child(head(self.tr("Subagents", "子 Agent"))).child(
        self
          .button("output-agents", command("expand", json!("output-agents")), cx)
          .gap(ui_size(8.))
          .child(icon("Layers", 15.))
          .child(summary)
          .child(space())
          .child(icon(if details { "ChevronUp" } else { "ChevronDown" }, 13.)),
      );
      if details {
        for (i, agent) in agents.iter().enumerate() {
          let name = agent["name"].as_str().unwrap_or(agent["id"].text()).to_owned();
          let action = if agent["agentThreadId"].is_string() {
            run("openThread", json!([agent["agentThreadId"]]))
          } else {
            command("copy", json!(name))
          };
          scroll = scroll.child(
            self
              .button(format!("agent-{i}"), action, cx)
              .gap(ui_size(7.))
              .pl(ui_size(19.))
              .text_size(ui_size(12.))
              .child(label(name).flex_1())
              .child(div().text_color(c.muted).child(self.t(agent["label"].text()))),
          );
        }
      }
    }
    let tasks = self.state["backgroundProcesses"].list();
    if !tasks.is_empty() {
      scroll = scroll.child(head(self.tr("Background processes", "后台进程")));
      for task in tasks {
        scroll = scroll.child(
          row()
            .gap(ui_size(8.))
            .py(ui_size(5.))
            .px(ui_size(8.))
            .child(icon("SquareTerminal", 14.))
            .child(label(task.text().to_owned()).flex_1()),
        );
      }
    }
    scroll = scroll.child(self.section_files("sources", true, cx));
    if self.state["files"]["sources"].list().is_empty() {
      scroll = scroll.child(
        self
          .button("source-panel", Intent::Panel("files"), cx)
          .justify_start()
          .gap(ui_size(8.))
          .child(icon("FolderOpen", 14.))
          .child(self.tr("Browse files", "浏览文件")),
      );
    }
    column()
      .id("outputs")
      .absolute()
      .right(ui_size(12.))
      .top(ui_size(8.))
      .bottom(ui_size(8.))
      .w(ui_size(300.))
      .max_w(relative(0.94))
      .occlude()
      .text_size(ui_size(13.))
      .bg(c.raised)
      .rounded(ui_size(16.))
      .shadow(shadow(c.dark))
      .overflow_hidden()
      .border_1()
      .border_color(c.light)
      .child(scroll)
      .child(
        row()
          .h(ui_size(46.))
          .px(ui_size(10.))
          .border_t_1()
          .border_color(c.light)
          .child(
            self
              .button("summary-add", menu("tabs"), cx)
              .child(icon("Plus", 14.))
              .child(self.tr("Open panel", "打开面板")),
          )
          .child(space())
          .child(self.tool("close-outputs", "X", set(json!({"outputsOpen":false})), cx)),
      )
  }

  pub fn side_chat_view(&self, cx: &Cx) -> Div {
    let c = self.colors;
    let project = Path::new(self.cwd())
      .file_name()
      .and_then(|s| s.to_str())
      .map(str::to_string)
      .unwrap_or_else(|| self.t("No project selected"));
    let ready = self.panels.sending.is_none() && !self.panels.side.read(cx).value().trim().is_empty();
    column()
      .min_h_0()
      .flex_1()
      .child(
        column()
          .min_h_0()
          .flex_1()
          .items_center()
          .justify_center()
          .gap(ui_size(6.))
          .px(ui_size(24.))
          .text_center()
          .text_size(ui_size(13.))
          .text_color(c.sub)
          .child(icon("IconChat", 22.).text_color(c.faint))
          .child(self.tr("Side chat", "侧边对话"))
          .child(div().text_color(c.muted).text_size(ui_size(12.)).child(self.tr(
            "Ask in the active thread without leaving this view",
            "在当前对话中提问，无需离开此视图",
          )))
          .child(
            column()
              .max_w_full()
              .mt(ui_size(8.))
              .rounded(ui_size(12.))
              .border_1()
              .border_color(c.light)
              .bg(c.under)
              .px(ui_size(12.))
              .py(ui_size(8.))
              .text_left()
              .child(label(self.title()).text_size(ui_size(12.)))
              .child(label(project).text_color(c.muted).text_size(ui_size(11.))),
          ),
      )
      .child(
        row()
          .items_end()
          .m(ui_size(8.))
          .px(ui_size(9.))
          .py(ui_size(6.))
          .rounded(ui_size(12.))
          .border_1()
          .border_color(c.border)
          .child(div().flex_1().min_w_0().child(Textarea::new(&self.panels.side).appearance(false)))
          .child(
            column()
              .items_end()
              .gap(ui_size(4.))
              .child(
                div()
                  .text_size(ui_size(10.))
                  .rounded(ui_size(5.))
                  .px(ui_size(4.))
                  .text_color(c.muted)
                  .bg(c.hover)
                  .child("Enter"),
              )
              .child(
                self
                  .solid_tool("send-side", "ArrowUp", cmd("side-send"), cx)
                  .bg(if ready { c.fg } else { c.faint })
                  .text_color(c.surface)
                  .rounded_full(),
              ),
          ),
      )
  }
}
