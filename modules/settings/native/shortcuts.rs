use super::*;

impl Desktop {
  pub(super) fn shortcut_settings(&self, cx: &Cx) -> Div {
    let c = self.colors;
    let query = self.shortcuts.search.read(cx).value().trim().to_lowercase();
    let search = row()
      .flex_1()
      .min_w_0()
      .h(ui_size(32.))
      .gap(ui_size(8.))
      .px(ui_size(10.))
      .rounded_full()
      .border_1()
      .border_color(c.light)
      .bg(c.surface)
      .child(icon("IconSearch", 13.).text_color(c.faint))
      .child(
        div()
          .min_w_0()
          .flex_1()
          .child(Input::new(&self.shortcuts.search).appearance(false).px_0().text_size(ui_size(14.))),
      );
    let header = row().mb(ui_size(16.)).gap(ui_size(12.)).child(search).child(
      self
        .button("reset-keys", run("resetBindings", json!([])), cx)
        .rounded_full()
        .px(ui_size(12.))
        .border_1()
        .border_color(c.border)
        .child("Reset all to defaults"),
    );
    let mut card = self.card("");
    let mut empty = true;
    // The same COMMANDS table supplies the labels, platform-specific primary key and extra keys.
    for entry in strings()["COMMANDS"].list() {
      let id = entry[0].text();
      let title = entry[1].text();
      let desc = entry[3].text();
      if !query.is_empty()
        && !title.to_lowercase().contains(&query)
        && !desc.to_lowercase().contains(&query)
      {
        continue;
      }
      empty = false;
      let primary = self.state["bindings"][id].as_str().unwrap_or(entry[2].text());
      let capturing = self.shortcuts.capture.as_deref() == Some(id);
      let mut keys = row().flex_none().gap(ui_size(6.)).text_size(ui_size(12.));
      let mut chips = std::iter::once(primary)
        .chain(entry[4].list().iter().map(|s| s.text()))
        .filter(|s| !s.is_empty())
        .peekable();
      if chips.peek().is_none() {
        keys = keys.child(div().text_color(c.faint).child("Unassigned"));
      }
      for (index, key) in chips.enumerate() {
        let editing = index == 0 && capturing;
        let tip = match (index, editing) {
          (0, true) => "Press new keys (Esc to cancel)",
          (0, false) => "Click to remap",
          _ => "Default binding",
        };
        let action = if index == 0 { command("remap", json!(id)) } else { Intent::Disabled };
        keys = keys.child(
          self
            .control(format!("rebind-{id}-{index}"), action, cx)
            .h(ui_size(22.))
            .px(ui_size(6.))
            .rounded(ui_size(6.))
            .font_family(self.mono_font())
            .border_1()
            .border_color(if editing { c.accent } else { c.border })
            .bg(if editing { c.accent_soft } else { c.hover })
            .text_color(if editing { c.accent } else { c.sub })
            .child(if editing { "press keys…" } else { key }.to_owned())
            .tooltip(move |win, cx| gpui_component::tooltip::Tooltip::new(tip).build(win, cx)),
        );
      }
      if self.state["customBindings"].list().iter().any(|value| value == id) {
        keys = keys.child(
          self
            .button(format!("reset-{id}"), run("setKeybinding", json!([id, null])), cx)
            .px(ui_size(4.))
            .h(ui_size(22.))
            .text_color(c.faint)
            .hover(move |s| s.text_color(c.danger))
            .child(icon("RotateCcw", 12.))
            .tooltip(|win, cx| gpui_component::tooltip::Tooltip::new("Reset to default").build(win, cx)),
        );
      }
      card = card.child(
        row()
          .flex_none()
          .gap(ui_size(16.))
          .py(ui_size(10.))
          .px(ui_size(16.))
          .child(
            column().flex_1().min_w_0().gap(ui_size(2.)).line_height(ui_size(19.5)).child(title).when(
              !desc.is_empty(),
              |v| {
                v.child(
                  div().text_size(ui_size(12.)).line_height(ui_size(18.)).text_color(c.muted).child(desc),
                )
              },
            ),
          )
          .child(keys),
      );
    }
    if empty {
      card = card.child(
        div()
          .px(ui_size(16.))
          .py(ui_size(12.))
          .text_size(ui_size(12.))
          .text_color(c.faint)
          .child("No matching shortcuts"),
      );
    }
    column().text_size(ui_size(13.)).child(header).child(card)
      .child(div().mt(ui_size(24.)).px(ui_size(4.)).text_size(ui_size(11.)).line_height(ui_size(16.5)).text_color(c.faint)
        .child("Click a shortcut to remap it. Non-editable: Enter (send), Shift+Enter (new line), Ctrl+Shift+Space (hotkey window), Ctrl+Alt+N (quick chat)."))
  }
}
