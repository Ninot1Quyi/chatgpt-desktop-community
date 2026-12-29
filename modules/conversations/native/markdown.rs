use super::*;
use base64::{Engine, engine::general_purpose::STANDARD};
use gpui_base::{TextView, TextViewStyle};
use gpui_component::text::{
  MarkdownExtensions, MarkdownNode, MarkdownParseContext, MarkdownPlugin, markdown_ast,
};
use std::{
  path::PathBuf,
  sync::{Arc, LazyLock},
  time::{Duration, Instant},
};

pub(super) fn image_path(value: &str) -> Option<PathBuf> {
  let raw = if let Some(encoded) = value.strip_prefix("codex-file://local/") {
    percent_encoding::percent_decode_str(encoded).decode_utf8().ok()?.into_owned()
  } else {
    value.to_owned()
  };
  if raw.starts_with("//") || raw.starts_with(r"\\") || raw.contains('\0') {
    return None;
  }
  let path = PathBuf::from(raw);
  if !path.is_absolute() {
    return None;
  }
  match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
    "jpg" | "jpeg" | "png" | "gif" | "webp" | "bmp" | "ico" | "avif" | "svg" => Some(path),
    _ => None,
  }
}

pub fn image_source(value: &str) -> Option<ImageSource> {
  if let Some(data) = value.strip_prefix("data:image/") {
    let (kind, raw) = data.split_once(";base64,")?;
    if raw.len() > 40 * 1024 * 1024 {
      return None;
    }
    let format = match kind {
      "png" => ImageFormat::Png,
      "jpg" | "jpeg" => ImageFormat::Jpeg,
      "gif" => ImageFormat::Gif,
      "webp" => ImageFormat::Webp,
      _ => return None,
    };
    let bytes = STANDARD.decode(raw).ok()?;
    let image = Arc::new(Image::from_bytes(format, bytes));
    return Some(image.into());
  }
  image_path(value).map(Into::into)
}

fn destination(value: &str, cwd: &str, home: &str) -> Option<(&'static str, String)> {
  if value.starts_with("http://") || value.starts_with("https://") {
    let url = url::Url::parse(value).ok()?;
    return Some(("openExternal", url.into()));
  }
  if value.starts_with("//") || value.starts_with(r"\\") || value.contains("://") || value.contains('\0')
  {
    return None;
  }
  let mut value = percent_encoding::percent_decode_str(value).decode_utf8().ok()?.into_owned();
  if value.starts_with("//") || value.starts_with(r"\\") || value.contains("://") || value.contains('\0')
  {
    return None;
  }
  for _ in 0..2 {
    if let Some((prefix, loc)) = value.rsplit_once(':')
      && loc.parse::<usize>().is_ok()
    {
      value.truncate(prefix.len());
    }
  }
  let path = if let Some(rel) = value.strip_prefix("~/") {
    Path::new(home).join(rel)
  } else {
    Path::new(cwd).join(value)
  };
  if !path.is_absolute() {
    return None;
  }
  match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
    "exe" | "cmd" | "com" | "bat" | "ps1" | "lnk" | "desktop" | "app" | "vbs" | "js" | "jar" | "sh"
    | "msi" | "scr" | "url" | "hta" | "cpl" | "wsf" | "command" => {
      Some(("showItemInFolder", path.to_string_lossy().into_owned()))
    }
    _ => Some(("openPath", path.to_string_lossy().into_owned())),
  }
}

fn file_reference(text: &str) -> Option<(&str, &str)> {
  static LOCATION: LazyLock<regex::Regex> =
    LazyLock::new(|| regex::Regex::new(r":\d+(?::\d+)?$").unwrap());
  static FILE: LazyLock<regex::Regex> = LazyLock::new(|| {
    regex::Regex::new(r"^(?:[~./]|[A-Za-z]:[\\/])?[\w.@+\-/\\ ()一-鿿]*\.[A-Za-z0-9]{1,10}$").unwrap()
  });
  static KNOWN: LazyLock<regex::Regex> = LazyLock::new(|| {
    regex::Regex::new(r"(?i)\.(md|txt|py|js|ts|tsx|jsx|java|json|ya?ml|toml|pdf|docx?|pptx?|png|jpe?g|gif|svg|html?|css|sh|sql|log|csv)$").unwrap()
  });
  if text.is_empty() || text.len() > 2048 {
    return None;
  }
  let path = LOCATION.find(text).map_or(text, |m| &text[..m.start()]);
  if !FILE.is_match(path)
    || path.starts_with("//")
    || path.starts_with(r"\\")
    || (!path.contains(['/', '\\']) && !path.starts_with('.') && !KNOWN.is_match(path))
  {
    return None;
  }
  Some((path, path.rsplit(['/', '\\']).next()?))
}

// Extend the existing Markdown AST so selection, source offsets, fenced
// snippets and the original message used by copy/search stay intact.
type OpenLink = Arc<dyn Fn(&str, String) + Send + Sync>;
struct FileLinks {
  open: OpenLink,
  cwd: String,
  home: String,
  colors: Colors,
}
impl MarkdownPlugin for FileLinks {
  fn name(&self) -> &str {
    "file-reference"
  }
  fn parse(&self, node: &markdown_ast::Node, _: &MarkdownParseContext<'_>) -> Option<MarkdownNode> {
    use markdown_ast::Node;
    let (raw, label) = match node {
      Node::InlineCode(code) => (code.value.as_str(), None),
      Node::Link(link) => {
        let name = link
          .children
          .iter()
          .filter_map(|c| match c {
            Node::Text(s) => Some(s.value.as_str()),
            Node::InlineCode(s) => Some(s.value.as_str()),
            _ => None,
          })
          .collect::<String>();
        (link.url.as_str(), (!name.is_empty()).then_some(name))
      }
      _ => return None,
    };
    let (path, filename) = file_reference(raw)?;
    Some(
      MarkdownNode::new("file-reference", path.to_owned())
        .text(label.unwrap_or_else(|| filename.to_owned())),
    )
  }
  fn render(&self, node: &MarkdownNode, _: &mut Window, _: &mut App) -> impl IntoElement {
    let path = node.data::<String>().cloned().unwrap_or_default();
    let icon = crate::workspace_panels::file_icon(&path, 16., self.colors.dark);
    let target = destination(&path, &self.cwd, &self.home);
    let open = self.open.clone();
    let id = node.source_range().map_or(0, |s| s.start);
    let tint = if self.colors.dark {
      rgb(0x82b6e6)
    } else {
      self.colors.fg.to_rgb().blend(self.colors.accent.to_rgb().opacity(0.5))
    };
    row()
      .id(("file-mention", id))
      .cursor_pointer()
      .gap(ui_size(3.))
      .px(ui_size(2.))
      .max_w_full()
      .text_color(tint)
      .font_weight(FontWeight::MEDIUM)
      .hover(|el| el.underline())
      .child(icon)
      .child(label(node.as_text().to_string()))
      .tooltip(move |win, cx| gpui_component::tooltip::Tooltip::new(path.clone()).build(win, cx))
      .on_click(move |_, _, cx| {
        cx.stop_propagation();
        if let Some((kind, path)) = &target {
          open(kind, path.clone());
        }
      })
  }
}

#[derive(IntoElement)]
struct CopyCode {
  source: SharedString,
  label: SharedString,
  success: SharedString,
  colors: Colors,
}

impl RenderOnce for CopyCode {
  fn render(self, window: &mut Window, cx: &mut App) -> impl IntoElement {
    let c = self.colors;
    let state = window.use_keyed_state("copied-code", cx, |_, _| None::<Instant>);
    let copied = state.read(cx).is_some();
    // The action sits eight logical pixels inside a code block. Scope
    // the hover to this block's lines and the enclosing Markdown view.
    let lines = self.source.lines().count().max(1) as f32;
    div().relative().size_0().child(
      div()
        .absolute()
        .top(ui_size(-8.))
        .right(ui_size(-8.))
        .h(ui_size(lines * 19.2 + 22.))
        .w(ui_size(1024.))
        .group("code-hover")
        .opacity(if copied { 1. } else { 0. })
        .group_hover("markdown", |s| s.opacity(1.))
        .child(
          row()
            .id("copy-code")
            .absolute()
            .top(ui_size(6.))
            .right(ui_size(6.))
            .cursor_pointer()
            .gap(ui_size(4.))
            .rounded(ui_size(6.))
            .py(ui_size(2.))
            .px(ui_size(6.))
            .bg(c.raised)
            .text_size(ui_size(11.))
            .text_color(c.muted)
            .border_1()
            .border_color(c.border)
            .opacity(if copied { 1. } else { 0. })
            .group_hover("code-hover", |s| s.opacity(1.))
            .hover(move |s| s.text_color(c.fg))
            .whitespace_nowrap()
            .child(icon(if copied { "Check" } else { "Copy" }, 11.))
            .child(if copied { self.success } else { self.label })
            .on_click(move |_, _, cx| {
              cx.stop_propagation();
              cx.write_to_clipboard(ClipboardItem::new_string(self.source.to_string()));
              let now = Instant::now();
              state.update(cx, |value, cx| {
                *value = Some(now);
                cx.notify();
                cx.spawn(async move |this, cx| {
                  cx.background_executor().timer(Duration::from_millis(1200)).await;
                  let _ = this.update(cx, |value, cx| {
                    if *value == Some(now) {
                      *value = None;
                      cx.notify();
                    }
                  });
                })
                .detach();
              });
            }),
        ),
    )
  }
}

// A short Markdown table should take only the width of its contents. The
// rich-text renderer still owns wrapping and horizontal scrolling.
fn intrinsic_table_width(text: &str, window: &Window) -> Option<Pixels> {
  if !text.contains('|') {
    return None;
  }
  let scale = f32::from(window.rem_size()) / 16.;
  let style = window.text_style();
  let mut columns: Vec<f32> = Vec::new();
  let mut has_header = false;
  let mut fenced = false;
  for line in text.lines() {
    let line = line.trim();
    if line.starts_with("```") || line.starts_with("~~~") {
      fenced = !fenced;
      continue;
    }
    if fenced || !line.contains('|') {
      continue;
    }
    if line.chars().all(|ch| matches!(ch, '|' | '-' | ':' | ' ' | '\t')) {
      has_header = true;
      continue;
    }
    for (i, cell) in line.trim_matches('|').split('|').enumerate() {
      let cell = cell.trim();
      if i > 40 || cell.len() > 512 {
        return None;
      }
      if i == columns.len() {
        columns.push(0.);
      }
      let run = style.to_run(cell.len());
      let width =
        window.text_system().shape_line(cell.to_owned().into(), px(13. * scale), &[run], None).width;
      columns[i] = columns[i].max(f32::from(width).ceil() + 21. * scale);
    }
  }
  let width = columns.iter().sum::<f32>() + 1.;
  (has_header && width > 20.).then(|| px(width))
}

fn heading_size(level: u8) -> f32 {
  match level {
    1 => 18.,
    2 => 16.,
    3 => 14.5,
    _ => 14.,
  }
}

impl Desktop {
  pub fn markdown(&self, key: SharedString, text: &str, window: &Window) -> impl IntoElement + use<> {
    let c = self.colors;
    let mut table = StyleRefinement::default().rounded_none().border_color(c.border);
    table.overflow.x = Some(Overflow::Scroll);
    if let Some(width) = intrinsic_table_width(text, window) {
      table = table.max_w(width);
    }
    let ink = if c.dark { c.fg } else { black() };
    let mut code = StyleRefinement::default()
      .rounded(ui_size(12.5))
      .bg(ink.opacity(if c.dark { 0.06 } else { 0.05 }))
      .border_1()
      .border_color(c.light)
      .px(ui_size(12.))
      .py(ui_size(10.))
      .whitespace_nowrap()
      .font_family(self.mono_font())
      .line_height(ui_size(19.2))
      .text_size(ui_size(12.));
    code.overflow.x = Some(Overflow::Scroll);
    // CSS collapses a paragraph's 10px margin with the heading's 1em
    // margin. GPUI applies both as padding, so add only the excess here.
    let trimmed = text.trim_start();
    let title = trimmed.trim_start_matches('#');
    let leading = match trimmed.len() - title.len() {
      level @ 1..=6 if title.starts_with(char::is_whitespace) => heading_size(level as u8) - 10.,
      _ => 0.,
    };
    let style = TextViewStyle::default()
      .with_foreground(c.fg)
      .with_muted_foreground(c.sub)
      .with_link(c.accent)
      .with_link_hover(c.accent)
      .with_selection(c.accent.opacity(0.3))
      .with_code_background(c.under)
      .with_border(c.border)
      .with_dark(c.dark)
      .with_paragraph_gap(rems(0.625))
      .with_heading(|level| {
        let em = heading_size(level);
        StyleRefinement::default()
          .text_size(ui_size(em))
          .line_height(ui_size(em * 1.3))
          .font_weight(FontWeight(650.))
          .pt(ui_size(em - 10.))
          .pb(ui_size(em * 0.45))
      })
      .with_inline_code_style(
        StyleRefinement::default()
          .font_family(self.mono_font())
          .text_size(rems(0.805))
          .bg(c.fg.opacity(0.107059))
          .rounded(ui_size(6.))
          .px(ui_size(6.))
          .py(ui_size(1.)),
      )
      .with_blockquote_style(
        StyleRefinement::default()
          .py(ui_size(2.))
          .px(ui_size(12.))
          .border_l(ui_size(3.))
          .border_color(c.muted)
          .text_color(c.sub),
      )
      .with_list_style(StyleRefinement::default().text_color(c.fg).min_w(ui_size(21.)))
      .with_table(table)
      .with_table_head(
        StyleRefinement::default().bg(c.hover).text_color(c.fg).font_weight(FontWeight::SEMIBOLD),
      )
      .with_table_cell(
        StyleRefinement::default()
          .px(ui_size(10.))
          .py(ui_size(4.))
          .text_size(ui_size(13.))
          .line_height(ui_size(22.)),
      )
      .with_code_block(code);
    let cwd = self.cwd().to_owned();
    let home = self.state["appInfo"]["home"].text().to_owned();
    let open = Arc::new(self.client.link_opener());
    let files = FileLinks { open: open.clone(), cwd: cwd.clone(), home: home.clone(), colors: c };
    let copy = self.t("Copy");
    let copied = self.t("Copied");
    let content = TextView::markdown(key, text.to_owned())
      .style(style)
      .selectable(true)
      .markdown_extensions(MarkdownExtensions::default().plugin(files))
      .on_link_click(move |url, _, _, _| {
        if let Some((kind, target)) = destination(url, &cwd, &home) {
          open(kind, target);
        }
      })
      .image_source(|uri| image_source(uri).unwrap_or_else(|| ImageSource::Custom(Arc::new(|_, _| None))))
      .code_block_actions(move |code, _, _| CopyCode {
        source: code.code(),
        label: code.lang().unwrap_or_else(|| copy.clone().into()),
        success: copied.clone().into(),
        colors: c,
      })
      .w_full()
      .text_size(ui_size(14.))
      .line_height(ui_size(22.));
    div().w_full().min_w_0().mt(ui_size(-leading)).group("markdown").child(content)
  }
}

#[cfg(test)]
mod tests {
  use super::{destination, file_reference, image_source};
  #[test]
  fn inline_references_keep_file_names_and_ignore_locations_and_code() {
    assert_eq!(
      file_reference("src/文档/操作指南.md:11:5"),
      Some(("src/文档/操作指南.md", "操作指南.md"))
    );
    assert_eq!(file_reference(r"D:\build\lib.rs:12"), Some((r"D:\build\lib.rs", "lib.rs")));
    for text in [
      "abc.def",
      "node --version",
      "https://example.org/readme.md",
      "//host/name.txt",
      "<span>",
      "a\nb.py",
    ] {
      assert!(file_reference(text).is_none());
    }
    assert!(destination("%2F%2Fhost%2Freadme.md", "/cwd", "/home").is_none());
    let root = std::env::temp_dir();
    let cwd = root.to_str().unwrap();
    assert_eq!(
      destination("文档/测试.md:11:5", cwd, cwd),
      Some(("openPath", root.join("文档/测试.md").to_string_lossy().into_owned()))
    );
    assert_eq!(destination("scripts/test.CMD:23", cwd, cwd).unwrap().0, "showItemInFolder");
    for path in ["%5C%5Chost%5Cshare%5Ctest.md", "%00file.md", "data://test.md", "file:///test.md"] {
      assert!(destination(path, cwd, cwd).is_none());
    }
  }
  #[test]
  fn images_use_the_local_file_allowlist() {
    let home = std::env::temp_dir();
    let path = home.join("with space.png");
    let encoded =
      percent_encoding::utf8_percent_encode(path.to_str().unwrap(), percent_encoding::NON_ALPHANUMERIC);
    assert!(image_source(&format!("codex-file://local/{encoded}")).is_some());
    for value in [
      "../secret.jpg",
      "data:text/plain;base64,AAAA",
      "file:///image.png",
      "codex-file://foreign/p.png",
      "https://example.org/1.png",
      r"\\server\share\remote.png",
    ] {
      assert!(image_source(value).is_none());
    }
    assert!(image_source(home.join("a.json").to_str().unwrap()).is_none());
    assert!(destination("javascript:alert(1)", "", "").is_none());
    assert_eq!(destination("https://example.com/page", "", "").unwrap().0, "openExternal");
  }
}
