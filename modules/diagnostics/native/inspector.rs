use crate::desktop::*;

impl Desktop {
  pub fn diagnostics_view(&self, window: &Window, cx: &Cx) -> Stateful<Div> {
    let c = self.colors;
    let size = window.viewport_size();
    let s = &self.state;
    let agent = if s["agentTheme"].is_string() { s["agentTheme"].text() } else { "off" };
    let fields = [
      ("Version", env!("PRODUCT_VERSION").to_string()),
      ("Build target", env!("CHATGPT_DESKTOP_TARGET").to_string()),
      ("Renderer", "GPUI".to_string()),
      (
        "Window",
        format!(
          "{:.0} × {:.0} @ {:.2}x",
          f32::from(size.width),
          f32::from(size.height),
          window.scale_factor()
        ),
      ),
      ("Zoom", format!("{:.0}%", self.ui_scale() * 100.)),
      ("Agent", s["runtime"].text().to_owned()),
      ("Agent theme", format!("{} / {}", agent, if c.dark { "dark" } else { "light" })),
      ("Codex app-server", s["status"].text().to_owned()),
      ("Conversation turns", self.turns.len().to_string()),
    ];
    let mut body = column().id("diagnostic-info").min_h_0().overflow_y_scroll().gap(ui_size(2.));
    let mut report = Vec::new();
    // Keep the clipboard output independent of prompts, paths and accounts.
    for (key, value) in fields {
      report.push(format!("{key}: {value}"));
      body = body.child(
        row()
          .flex_none()
          .py(ui_size(5.))
          .gap(ui_size(12.))
          .child(label(self.t(key)).text_color(c.sub).flex_1())
          .child(label(value).font_family(shell::MONO).text_size(ui_size(12.))),
      );
    }
    let panel = column()
      .id("diagnostic-panel")
      .occlude()
      .bg(c.raised)
      .w(ui_size(420.))
      .max_w_full()
      .max_h_full()
      .p(ui_size(16.))
      .gap(ui_size(10.))
      .rounded(ui_size(18.))
      .text_size(ui_size(13.))
      .shadow(shadow(c.dark))
      .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
      .child(
        row()
          .child(icon("SquareTerminal", 17.))
          .gap(ui_size(8.))
          .child(label(self.t("Developer tools")).font_weight(FontWeight::SEMIBOLD))
          .child(space())
          .child(self.tool("hide-inspector", "X", cmd("devtools"), cx)),
      )
      .child(body)
      .child(
        row()
          .flex_wrap()
          .gap(ui_size(6.))
          .child(
            self
              .button("open-log-dir", run("api", json!(["openDiagnosticsLogs"])), cx)
              .child(icon("FolderOpen", 14.))
              .child(self.t("Open logs folder")),
          )
          .child(space())
          .child(
            self
              .button("copy-diagnostics", command("copy", json!(report.join("\n"))), cx)
              .bg(c.under)
              .child(icon("Copy", 14.))
              .child(self.t("Copy")),
          ),
      );
    column()
      .id("diagnostic-backdrop")
      .absolute()
      .inset_0()
      .occlude()
      .bg(black().opacity(0.22))
      .p(ui_size(16.))
      .justify_center()
      .items_center()
      .on_mouse_down(
        MouseButton::Left,
        cx.listener(|app, _, win, cx| {
          app.trigger(cmd("devtools"), Point::default(), win, cx);
          cx.stop_propagation();
        }),
      )
      .child(panel)
  }
}
