use super::*;
use gpui_component::slider::{Slider, SliderEvent, SliderState, SliderValue};

const FIELDS: [&str; 5] = ["accent", "background", "foreground", "uiFont", "codeFont"];

impl Desktop {
  pub fn ui_font(&self) -> &'static str {
    match self.state["appearance"]["uiFont"].text() {
      "sf" => "SF Pro Text",
      "sf-mono" => "SF Mono",
      "helvetica" => "Helvetica Neue",
      "georgia" => "Georgia",
      _ => shell::FONT,
    }
  }
  pub fn mono_font(&self) -> &'static str {
    match self.state["appearance"]["codeFont"].text() {
      "sf-mono" => "SF Mono",
      "menlo" => "Menlo",
      "jetbrains" => "JetBrains Mono",
      "fira" => "Fira Code",
      "consolas" => "Consolas",
      _ => shell::MONO,
    }
  }
  pub fn contrast_slider(cx: &mut Cx) -> Entity<SliderState> {
    let slider = cx.new(|_| SliderState::new().min(0.).max(100.).step(1.).default_value(50.));
    cx.subscribe(&slider, |app, _, event: &SliderEvent, _| {
      if let SliderEvent::Change(SliderValue::Single(v)) = event {
        app.act("setAppearance", json!([{"contrast":v.round() as i32}]));
      }
    })
    .detach();
    slider
  }
  pub(super) fn exchange_theme(&mut self, action: &str, cx: &mut Cx) {
    if action == "copy-theme" {
      let mut saved = json!({});
      for k in FIELDS {
        saved[k] = self.state["appearance"][k].clone();
      }
      cx.write_to_clipboard(ClipboardItem::new_string(serde_json::to_string_pretty(&saved).unwrap()));
      self.notice = self.t("Copied");
    } else {
      let parsed = cx
        .read_from_clipboard()
        .and_then(|i| i.text())
        .and_then(|s| serde_json::from_str::<Value>(&s).ok())
        .unwrap_or_default();
      let mut patch = json!({});
      for k in FIELDS {
        if strings()["appearance"][k].list().iter().any(|row| row["id"] == parsed[k]) {
          patch[k] = parsed[k].clone();
        }
      }
      if patch.as_object().unwrap().is_empty() {
        self.notice = self.tr("No recognized theme in clipboard", "剪贴板中没有可用的主题");
      } else {
        self.act("setAppearance", json!([patch]));
      }
    }
  }
  pub(super) fn segmented(
    &self,
    id: &'static str,
    selected: &str,
    options: &[(&str, &str)],
    cx: &Cx,
  ) -> Div {
    let c = self.colors;
    let mut group = row()
      .p(ui_size(2.))
      .border_1()
      .border_color(c.light)
      .bg(c.surface)
      .rounded(ui_size(8.))
      .gap(ui_size(2.));
    for &(key, name) in options {
      let intent = match id {
        "theme" | "terminalLocation" => set(json!({(id):key})),
        _ => command("pref", json!([id, key])),
      };
      group = group.child(
        self
          .button(format!("{id}-{key}"), intent, cx)
          .text_size(ui_size(12.))
          .h(ui_size(26.))
          .rounded(ui_size(6.))
          .px(ui_size(10.))
          .text_color(c.sub)
          .when(selected == key, |s| s.bg(c.active).text_color(c.fg).font_weight(FontWeight::MEDIUM))
          .child(self.t(name)),
      );
    }
    group
  }
  pub(super) fn appearance_view(&self, cx: &Cx) -> Div {
    let c = self.colors;
    let match_agent = self.ui()["followAgentTheme"].flag();
    let prefs = &self.state["appearance"];
    let theme = self
      .card("Theme")
      .child(self.tile(
        "Theme",
        "",
        self.segmented(
          "theme",
          self.ui()["theme"].text(),
          &[("system", "System"), ("light", "Light mode"), ("dark", "Dark mode")],
          cx,
        ),
      ))
      .child(self.tile(
        "Match agent colors",
        "Change the workspace colors with the active agent. When off, only the sidebar name changes.",
        self.toggle("agent-colors", match_agent, set(json!({"followAgentTheme":!match_agent})), cx),
      ))
      .child(
        column()
          .mx(ui_size(16.))
          .my(ui_size(14.))
          .p(ui_size(16.))
          .gap(ui_size(4.))
          .rounded(ui_size(12.))
          .bg(c.surface)
          .border_1()
          .border_color(c.light)
          .child(
            div()
              .text_size(ui_size(18.))
              .line_height(ui_size(27.))
              .font_weight(FontWeight::MEDIUM)
              .child("Aa"),
          )
          .child(
            div()
              .text_size(ui_size(12.))
              .line_height(ui_size(18.))
              .text_color(c.muted)
              .child(env!("PRODUCT_NAME")),
          )
          .child(
            row()
              .mt(ui_size(8.))
              .gap(ui_size(8.))
              .text_size(ui_size(12.))
              .child(
                self
                  .button("copy-theme", cmd("copy-theme"), cx)
                  .px(ui_size(10.))
                  .border_1()
                  .border_color(c.border)
                  .child(self.t("Copy theme")),
              )
              .child(
                self
                  .button("paste-theme", cmd("paste-theme"), cx)
                  .px(ui_size(10.))
                  .border_1()
                  .border_color(c.border)
                  .child(self.t("Import")),
              ),
          ),
      );
    let mut colors = self.card("Colors");
    for (key, label, default) in [
      ("accent", "Accent", c.accent),
      ("background", "Background", c.surface),
      ("foreground", "Foreground", c.fg),
    ] {
      let mut palette = row().gap(ui_size(6.));
      for entry in strings()["appearance"][key].list() {
        let id = entry["id"].text();
        let selected = prefs[key] == id;
        let swatch = entry["swatch"].as_str().unwrap_or(entry["color"].text());
        let color = swatch
          .strip_prefix('#')
          .and_then(|s| u32::from_str_radix(s, 16).ok())
          .map(|n| rgb(n).into())
          .unwrap_or(default);
        palette = palette.child(
          self
            .button(format!("{key}-{id}"), run("setAppearance", json!([{(key):id}])), cx)
            .size(ui_size(if selected { 22. } else { 20. }))
            .px_0()
            .rounded_full()
            .bg(color)
            .border_1()
            .border_color(if selected { c.fg } else { c.faint }),
        );
      }
      colors = colors.child(self.tile(label, "", palette));
    }
    let mut fonts = self.card("Fonts");
    for (key, label) in [("uiFont", "UI font"), ("codeFont", "Code font")] {
      let name = strings()["appearance"][key]
        .list()
        .iter()
        .find(|opt| opt["id"] == prefs[key])
        .map(|v| v["label"].text())
        .unwrap_or("System default");
      fonts = fonts.child(self.tile(
        label,
        "",
        self.choice(key, name, Intent::Menu("appearance", json!(key)), cx),
      ));
    }
    let translucent = prefs["translucentSidebar"].flag();
    let display = self
      .card("Display")
      .child(self.tile(
        "Translucent sidebar",
        "Blend the sidebar with the desktop background.",
        self.toggle(
          "translucent",
          translucent,
          run("setAppearance", json!([{"translucentSidebar":!translucent}])),
          cx,
        ),
      ))
      .child(
        self.tile(
          "Contrast",
          "",
          row().gap(ui_size(8.)).child(div().w(ui_size(140.)).child(Slider::new(&self.contrast))).child(
            div()
              .w(ui_size(24.))
              .text_size(ui_size(12.))
              .text_color(c.muted)
              .child(prefs["contrast"].to_string()),
          ),
        ),
      );
    let pointer = self.state["preferences"]["appearance.pointerCursors"] != false;
    let motion = self.state["preferences"]["appearance.reduceMotion"].as_str().unwrap_or("system");
    let options = self
      .card("Preferences")
      .child(self.tile(
        "Use pointer cursors",
        "Change the cursor to a pointer when hovering over interactive elements",
        self.toggle(
          "pointer",
          pointer,
          command("pref", json!(["appearance.pointerCursors", !pointer])),
          cx,
        ),
      ))
      .child(self.tile(
        "Reduce motion",
        "Reduce animations or match your system",
        self.segmented(
          "appearance.reduceMotion",
          motion,
          &[("system", "System"), ("on", "On"), ("off", "Off")],
          cx,
        ),
      ));
    column()
      .gap(ui_size(24.))
      .text_size(ui_size(13.))
      .child(theme)
      .child(colors)
      .child(fonts)
      .child(display)
      .child(options)
  }
}
