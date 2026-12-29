use crate::desktop::*;
use base64::{Engine, engine::general_purpose::STANDARD};
use std::{cell::Cell, num::NonZeroU16, rc::Rc};
use vt100::Color;

type Coord = (u16, u16);
const FONT: f32 = 12.;
const LINE: f32 = 16.2;
const COLORS: [u32; 16] = [
  0x6e6e6e, 0xf14c4c, 0x23d18b, 0xe2c08d, 0x3b8eea, 0xd670d6, 0x29b8db, 0xd4d4d4, 0x8a8a8a, 0xff6764,
  0x4ee6a0, 0xf5d67b, 0x6ab0ff, 0xe582e5, 0x4adbe6, 0xffffff,
];
fn palette(color: Color, fallback: Hsla) -> Hsla {
  match color {
    Color::Default => fallback,
    Color::Rgb(r, g, b) => rgb((r as u32) << 16 | (g as u32) << 8 | b as u32).into(),
    Color::Idx(i @ 0..16) => rgb(COLORS[i as usize]).into(),
    Color::Idx(i @ 16..232) => {
      let i = i - 16;
      let val = |n: u8| if n == 0 { 0 } else { 55 + 40 * n as u32 };
      rgb(val(i / 36) << 16 | val(i % 36 / 6) << 8 | val(i % 6)).into()
    }
    Color::Idx(i) => rgb(0x010101 * (8 + (i - 232) as u32 * 10)).into(),
  }
}
fn nz(value: u16) -> NonZeroU16 {
  NonZeroU16::new(value.max(1)).unwrap()
}

pub struct Terminal {
  id: String,
  cwd: String,
  screen: vt100::Parser,
  pub focus: FocusHandle,
  exited: bool,
  output: bool,
  command: Option<Entity<InputState>>,
  pending: bool,
  bounds: Rc<Cell<Bounds<Pixels>>>,
  advance: f32,
  selection: Option<(Coord, Coord)>,
  dragging: bool,
}

impl Terminal {
  fn point(&self, pt: Point<Pixels>) -> Coord {
    let origin = self.bounds.get().origin;
    let (rows, cols) = self.screen.screen().size();
    let y = (f32::from(pt.y - origin.y) / LINE).floor() as u16;
    let x = (f32::from(pt.x - origin.x) / self.advance).round() as u16;
    (y.min(rows.get() - 1), x.min(cols.get()))
  }
  fn selected(&self) -> Option<(Coord, Coord)> {
    let (a, b) = self.selection?;
    (a != b).then_some((a.min(b), a.max(b)))
  }
  fn copy(&self) -> Option<String> {
    self.selected().map(|(a, b)| self.screen.screen().contents_between(a.0, a.1, b.0, b.1))
  }
  fn print(&mut self, text: &str) {
    self.screen.process(text.replace("\r\n", "\n").replace('\n', "\r\n").as_bytes());
  }
  fn line(&self, y: u16, cols: u16, c: &Colors) -> StyledText {
    let mut value = String::new();
    let mut marks = Vec::<(std::ops::Range<usize>, HighlightStyle)>::new();
    let selected = self.selected();
    for x in 0..cols {
      let Some(cell) = self.screen.screen().cell(y, x) else {
        break;
      };
      if cell.is_wide_continuation() {
        continue;
      }
      let start = value.len();
      if cell.has_contents() {
        value.push_str(cell.contents());
      } else {
        value.push(' ');
      }
      let fg = palette(cell.fgcolor(), c.fg);
      let bg = palette(cell.bgcolor(), c.surface);
      let highlight = selected.is_some_and(|(a, b)| a <= (y, x) && (y, x) < b);
      let highlight = HighlightStyle {
        color: Some(if cell.inverse() { bg } else { fg }),
        background_color: if highlight {
          Some(c.accent.opacity(0.38))
        } else if cell.inverse() {
          Some(fg)
        } else if cell.bgcolor() != Color::Default {
          Some(bg)
        } else {
          None
        },
        font_weight: cell.bold().then_some(FontWeight::BOLD),
        font_style: cell.italic().then_some(FontStyle::Italic),
        underline: cell.underline().then_some(UnderlineStyle {
          thickness: px(1.),
          color: None,
          wavy: false,
        }),
        ..Default::default()
      };
      if let Some((range, previous)) = marks.last_mut()
        && previous == &highlight
      {
        range.end = value.len();
      } else {
        marks.push((start..value.len(), highlight));
      }
    }
    StyledText::new(value).with_highlights(marks)
  }
}

fn sequence(stroke: &Keystroke, application: bool) -> Option<String> {
  let key = stroke.key.as_str();
  let mods = stroke.modifiers;
  if mods.control
    && !mods.shift
    && key.len() == 1
    && (key.as_bytes()[0].is_ascii_alphabetic() || "@[\\]^_".contains(key))
  {
    return Some(char::from(key.as_bytes()[0].to_ascii_uppercase() & 31).to_string());
  }
  if mods.platform {
    return None;
  }
  let modifier = 1 + mods.shift as u8 + 2 * mods.alt as u8 + 4 * mods.control as u8;
  let arrow = match key {
    "up" => "A",
    "down" => "B",
    "right" => "C",
    "left" => "D",
    "home" => "H",
    "end" => "F",
    _ => "",
  };
  if !arrow.is_empty() {
    return Some(if modifier > 1 {
      format!("\x1b[1;{modifier}{arrow}")
    } else if application {
      format!("\x1bO{arrow}")
    } else {
      format!("\x1b[{arrow}")
    });
  }
  let text = match key {
    "enter" => "\r",
    "escape" => "\x1b",
    "backspace" => "\x7f",
    "delete" => "\x1b[3~",
    "insert" => "\x1b[2~",
    "tab" if mods.shift => "\x1b[Z",
    "tab" => "\t",
    "space" => " ",
    "pageup" => "\x1b[5~",
    "pagedown" => "\x1b[6~",
    "f1" => "\x1bOP",
    "f2" => "\x1bOQ",
    "f3" => "\x1bOR",
    "f4" => "\x1bOS",
    "f5" => "\x1b[15~",
    "f6" => "\x1b[17~",
    "f7" => "\x1b[18~",
    "f8" => "\x1b[19~",
    "f9" => "\x1b[20~",
    "f10" => "\x1b[21~",
    "f11" => "\x1b[23~",
    "f12" => "\x1b[24~",
    _ => stroke.key_char.as_deref()?,
  };
  Some(if mods.alt && !text.starts_with('\x1b') { format!("\x1b{text}") } else { text.to_owned() })
}

impl Desktop {
  pub fn start_terminal(&mut self, slot: u64, win: &mut Window, cx: &mut Cx) {
    self.close_terminal(slot);
    let id = uuid::Uuid::new_v4().to_string();
    let focus = cx.focus_handle();
    focus.focus(win, cx);
    let cwd = self.cwd().to_owned();
    let mut params = json!({
      "command":strings()["interactiveCommand"],
      "tty":true,"processId":id,"streamStdin":true,
      "streamStdoutStderr":true,"disableTimeout":true,"size":{"rows":12,"cols":90}
    });
    if !cwd.is_empty() {
      params["cwd"] = json!(cwd);
    }
    self.rpc("command/exec", params, &format!("tty:exec:{id}"));
    let system = win.text_system();
    let advance = system
      .advance(system.resolve_font(&font(shell::MONO)), px(FONT), '0')
      .map_or(7.2, |s| f32::from(s.width))
      .max(1.);
    self.panels.terminals.insert(
      slot,
      Terminal {
        id,
        cwd,
        focus,
        advance,
        screen: vt100::Parser::new(nz(12), nz(90), 5000),
        exited: false,
        output: false,
        command: None,
        pending: false,
        selection: None,
        dragging: false,
        bounds: Default::default(),
      },
    );
  }
  pub fn close_terminal(&mut self, slot: u64) {
    if let Some(term) = self.panels.terminals.remove(&slot)
      && !term.exited
    {
      self.act("terminalControl", json!(["terminate",{"processId":term.id}]));
    }
  }
  pub fn stop_terminal(&mut self) {
    let slots = self.panels.terminals.keys().copied().collect::<Vec<_>>();
    for id in slots {
      self.close_terminal(id);
    }
  }
  pub fn terminal_output(&mut self, event: &Value) {
    if let Some(term) = self.panels.terminals.values_mut().find(|t| t.id == event["processId"])
      && let Ok(bytes) = STANDARD.decode(event["deltaBase64"].text())
    {
      term.screen.process(&bytes);
      term.output |= !bytes.is_empty();
    }
  }
  pub fn terminal_reply(&mut self, key: &str, msg: &Value, window: &mut Window, cx: &mut Cx) {
    let Some((kind, id)) = key.split_once(':') else {
      return;
    };
    let Some((&slot, term)) = self.panels.terminals.iter_mut().find(|(_, t)| t.id == id) else {
      return;
    };
    let value = &msg["value"];
    if kind == "exec" {
      term.exited = true;
    }
    term.pending = false;
    if let Some(err) = msg["error"].as_str() {
      let help = if err.contains("orchestrator_helper_exit_nonzero") {
        if self.zh {
          "Windows 沙箱初始化失败。请检查 Codex 中的沙箱设置，然后重试。"
        } else {
          "Windows sandbox setup failed. Check sandbox setup in Codex and retry."
        }
      } else if err.contains("streaming command/exec is not supported") {
        if self.zh {
          "当前沙箱不支持交互终端，已切换到单条命令模式。"
        } else {
          "Interactive terminal unavailable in this sandbox. Running one command at a time."
        }
      } else {
        err
      };
      term.print(&format!("\n[{help}]\n"));
      if kind == "exec" && !term.output {
        let input = cx.new(|cx| {
          InputState::new(window, cx).placeholder(if self.zh {
            "运行命令…"
          } else {
            "Run command…"
          })
        });
        cx.subscribe_in(&input, window, move |app, field, event: &InputEvent, win, cx| {
          if !matches!(event, InputEvent::PressEnter { .. }) {
            return;
          }
          let Some(t) = app.panels.terminals.get_mut(&slot) else {
            return;
          };
          if t.pending {
            return;
          }
          let line = field.read(cx).value().to_string();
          if line.trim().is_empty() {
            return;
          }
          t.print(&format!("$ {line}\n"));
          field.update(cx, |s, cx| s.set_value("", win, cx));
          t.pending = true;
          let args = strings()["oneShotCommand"]
            .list()
            .iter()
            .map(|v| if v == "__COMMAND__" { json!(line) } else { v.clone() })
            .collect::<Vec<_>>();
          let mut params = json!({"command":args,"timeoutMs":60000});
          if !t.cwd.is_empty() {
            params["cwd"] = json!(t.cwd);
          }
          let reply = format!("tty:single:{}", t.id);
          app.rpc("command/exec", params, &reply);
          cx.notify();
        })
        .detach();
        if term.focus.is_focused(window) {
          input.update(cx, |s, cx| s.focus(window, cx));
        }
        term.command = Some(input);
      }
    } else {
      if !term.output || kind == "single" {
        let stdout = value["stdout"].as_str().unwrap_or(value["output"].text());
        for text in [stdout, value["stderr"].text()] {
          if !text.is_empty() {
            term.print(text);
            term.print("\n");
          }
        }
      }
      if kind == "exec" {
        term.print(&format!(
          "\n[process exited with code {}]\n",
          value["exitCode"].as_i64().unwrap_or_default()
        ));
      }
    }
  }

  pub fn terminal_key(&mut self, stroke: &Keystroke, win: &Window, cx: &mut Cx) -> bool {
    if self.modal.is_some() || self.popup.is_some() || self.ui()["settingsOpen"].flag() {
      return false;
    }
    let right = self.ui()["rightOpen"].flag() && self.panels.current == "terminal";
    let active = self.panels.active_tab();
    let Some((_, term)) = self
      .panels
      .terminals
      .iter_mut()
      .find(|(k, t)| (**k == 0 || (right && **k == active)) && t.focus.is_focused(win))
    else {
      return false;
    };
    let mods = stroke.modifiers;
    if (mods.control || mods.platform)
      && stroke.key == "c"
      && let Some(text) = term.copy()
    {
      cx.write_to_clipboard(ClipboardItem::new_string(text));
      return true;
    }
    if (mods.control || mods.platform) && stroke.key == "a" && (mods.shift || mods.platform) {
      let (r, k) = term.screen.screen().size();
      term.selection = Some(((0, 0), (r.get() - 1, k.get())));
      cx.notify();
      return true;
    }
    if term.exited {
      return false;
    }
    let text = if (mods.control || mods.platform) && stroke.key == "v" {
      let text =
        cx.read_from_clipboard().and_then(|item| item.text()).unwrap_or_default().replace('\0', "");
      if term.screen.screen().bracketed_paste() {
        format!("\x1b[200~{}\x1b[201~", text.replace('\x1b', ""))
      } else {
        text.replace("\r\n", "\n").replace('\n', "\r")
      }
    } else if let Some(text) = sequence(stroke, term.screen.screen().application_cursor()) {
      text
    } else {
      return false;
    };
    let id = term.id.clone();
    term.screen.screen_mut().set_scrollback(0);
    term.selection = None;
    self.act(
      "terminalControl",
      json!(["write",{"processId":id,"deltaBase64":STANDARD.encode(text.as_bytes())}]),
    );
    cx.notify();
    true
  }

  pub fn terminal_view(&self, slot: u64, cx: &Cx) -> Div {
    let c = self.colors;
    let mut panel = column().min_h_0().flex_1().w_full().relative().px(ui_size(9.)).py(ui_size(4.));
    let Some(term) = self.panels.terminals.get(&slot) else {
      return panel;
    };
    let screen = term.screen.screen();
    let (rows, cols) = screen.size();
    let cursor = screen.cursor_position();
    let advance = term.advance;
    let mut output = column()
      .id(format!("tty-{slot}"))
      .relative()
      .track_focus(&term.focus)
      .flex_1()
      .min_h_0()
      .w_full()
      .overflow_hidden()
      .font_family(shell::MONO)
      .text_size(px(FONT))
      .line_height(px(LINE))
      .cursor_text()
      .on_mouse_down(
        MouseButton::Left,
        cx.listener(move |app, e: &MouseDownEvent, w, cx| {
          if let Some(t) = app.panels.terminals.get_mut(&slot) {
            t.focus.focus(w, cx);
            let pt = t.point(e.position);
            t.dragging = true;
            t.selection = if e.click_count >= 2 {
              Some(((pt.0, 0), (pt.0, t.screen.screen().size().1.get())))
            } else {
              Some((pt, pt))
            };
            cx.notify();
          }
        }),
      )
      .on_mouse_move(cx.listener(move |app, e: &MouseMoveEvent, _, cx| {
        if let Some(t) = app.panels.terminals.get_mut(&slot)
          && t.dragging
        {
          if e.pressed_button != Some(MouseButton::Left) {
            t.dragging = false;
            return;
          }
          if let Some((start, _)) = t.selection {
            t.selection = Some((start, t.point(e.position)));
            cx.notify();
          }
        }
      }))
      .on_mouse_up(
        MouseButton::Left,
        cx.listener(move |app, _, _, _| {
          if let Some(t) = app.panels.terminals.get_mut(&slot) {
            t.dragging = false;
          }
        }),
      )
      .on_scroll(cx.listener(move |app, e: &ScrollEvent, _, cx| {
        if let Some(t) = app.panels.terminals.get_mut(&slot) {
          let screen = t.screen.screen_mut();
          let delta = f32::from(e.delta.pixel_delta(px(LINE)).y) / LINE;
          screen.set_scrollback((screen.scrollback() as f32 + delta).max(0.) as usize);
          t.selection = None;
          cx.notify();
        }
      }));
    for y in 0..rows.get() {
      output = output.child(div().flex_none().whitespace_nowrap().h(px(LINE)).child(term.line(
        y,
        cols.get(),
        &c,
      )));
    }
    if !term.exited && screen.scrollback() == 0 && !screen.hide_cursor() {
      output = output.child(
        div()
          .absolute()
          .left(px(cursor.1 as f32 * advance))
          .top(px(cursor.0 as f32 * LINE))
          .w(px(advance))
          .h(px(LINE))
          .bg(c.fg.opacity(0.45)),
      );
    }
    let entity = cx.weak_entity();
    let place = term.bounds.clone();
    output = output.child(
      canvas(
        move |bounds, _, _| {
          place.set(bounds);
          let height = (f32::from(bounds.size.height) / LINE).floor().max(4.) as u16;
          let width = (f32::from(bounds.size.width) / advance).floor().max(20.) as u16;
          (height, width)
        },
        move |_, (r, k), w, _| {
          if rows.get() == r && cols.get() == k {
            return;
          }
          w.on_next_frame(move |_, cx| {
            let _ = entity.update(cx, |app, cx| {
              if let Some(term) = app.panels.terminals.get_mut(&slot)
                && term.screen.screen().size() != (nz(r), nz(k))
              {
                term.screen.set_size(nz(r), nz(k));
                term.selection = None;
                if !term.exited {
                  let id = term.id.clone();
                  app.act(
                    "terminalControl",
                    json!(["resize",{"processId":id,"size":{"rows":r,"cols":k}}]),
                  );
                }
                cx.notify();
              }
            });
          });
        },
      )
      .absolute()
      .inset_0(),
    );
    panel = panel.child(output);
    if let Some(field) = &term.command {
      panel = panel.child(
        row()
          .gap(ui_size(6.))
          .py(ui_size(5.))
          .border_t_1()
          .border_color(c.light)
          .child(icon("ChevronRight", 14.))
          .child(div().flex_1().min_w_0().child(Input::new(field).appearance(false)))
          .when(term.pending, |d| d.child(self.t("Running…"))),
      );
    }
    panel.child(
      self
        .button(format!("tty-restart-{slot}"), command("restart-terminal", json!(slot)), cx)
        .absolute()
        .right(ui_size(10.))
        .top(ui_size(4.))
        .size(ui_size(24.))
        .px_0()
        .text_color(c.muted)
        .bg(c.surface.opacity(0.8))
        .child(icon("RefreshCw", 13.)),
    )
  }
}

#[cfg(test)]
mod tests {
  use super::{Color, Keystroke, nz, sequence};
  #[test]
  fn terminal_keyboard_and_wide_cells() {
    let mut key = Keystroke { key: "left".into(), ..Default::default() };
    assert_eq!(sequence(&key, true).as_deref(), Some("\x1bOD"));
    key.modifiers.control = true;
    assert_eq!(sequence(&key, false).as_deref(), Some("\x1b[1;5D"));
    key.key = "c".into();
    assert_eq!(sequence(&key, false).as_deref(), Some("\x03"));
    let mut terminal = vt100::Parser::new(nz(4), nz(20), 5000);
    terminal.process("\x1b[31m构建\x1b[0m ok".as_bytes());
    assert_eq!(terminal.screen().contents_between(0, 0, 0, 7), "构建 ok");
    assert_eq!(terminal.screen().cell(0, 0).unwrap().fgcolor(), Color::Idx(1));
    assert!(terminal.screen().cell(0, 1).unwrap().is_wide_continuation());
  }
}
