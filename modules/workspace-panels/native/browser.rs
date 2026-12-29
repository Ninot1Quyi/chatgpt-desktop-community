use crate::desktop::*;
use std::{cell::Cell, rc::Rc};
use wry::{
  PageLoadEvent, Rect, WebContext, WebView, WebViewBuilder,
  dpi::{LogicalPosition, LogicalSize},
};

fn allowed(url: &str) -> bool {
  url::Url::parse(url).is_ok_and(|u| {
    matches!(u.scheme(), "http" | "https")
      && u.has_host()
      && u.username().is_empty()
      && u.password().is_none()
  })
}

fn address(input: &str) -> Option<String> {
  let text = input.trim();
  if text.is_empty() {
    return None;
  }
  if allowed(text) {
    return Some(text.to_owned());
  }
  if text.contains("://")
    || text.to_lowercase().starts_with("javascript:")
    || text.to_lowercase().starts_with("data:")
  {
    return None;
  }
  if let Some((prefix, port)) = text.split_once(':')
    && !port.split('/').next().is_some_and(|s| s.parse::<u16>().is_ok())
    && prefix.chars().all(|c| c.is_ascii_alphanumeric() || "+-.".contains(c))
  {
    return None;
  }
  if !text.contains(' ') && (text.contains('.') || text.starts_with("localhost")) {
    let prefix = if text.starts_with("localhost") || text.starts_with("127.") { "http" } else { "https" };
    let result = format!("{prefix}://{text}");
    if allowed(&result) {
      return Some(result);
    }
  }
  let mut url = url::Url::parse("https://www.google.com/search").ok()?;
  url.query_pairs_mut().append_pair("q", text);
  Some(url.into())
}

enum PageEvent {
  Title(String),
  Popup(String),
  Load { url: String, loading: bool },
}

pub struct Browser {
  pub view: WebView,
  visible: Cell<bool>,
  bounds: Cell<Option<Bounds<Pixels>>>,
}
impl Browser {
  pub(super) fn width(&self) -> f32 {
    self.bounds.get().map_or(1., |b| f32::from(b.size.width))
  }
  fn show(&self, show: bool) {
    if self.visible.replace(show) != show {
      let _ = self.view.set_visible(show);
    }
  }
  fn layout(&self, bounds: Bounds<Pixels>) {
    if self.bounds.replace(Some(bounds)) != Some(bounds) {
      let _ = self.view.set_bounds(Rect {
        position: LogicalPosition::new(f32::from(bounds.origin.x), f32::from(bounds.origin.y)).into(),
        size: LogicalSize::new(
          f32::from(bounds.size.width).max(1.),
          f32::from(bounds.size.height).max(1.),
        )
        .into(),
      });
    }
    self.show(true);
  }
}

impl Desktop {
  pub fn browse(&mut self, url: &str, win: &mut Window, cx: &mut Cx) {
    let Some(url) = address(url) else {
      self.notice = self.tr("Enter an HTTP or HTTPS address.", "请输入 HTTP 或 HTTPS 地址。");
      return;
    };
    self.panels.web.reset();
    self.panels.web.url = url.clone();
    self.panels.web.title.clear();
    self.act("preference", json!(["browser.url", url]));
    self.panels.address.update(cx, |s, cx| s.set_value(url.clone(), win, cx));
    if let Some(browser) = &self.panels.browser {
      if let Err(e) = browser.view.load_url(&url) {
        self.notice = e.to_string();
      }
      return;
    }
    let (tx, rx) = async_channel::unbounded::<PageEvent>();
    let popups = tx.clone();
    let titles = tx.clone();
    let path = self.client.backend.browser_path.clone();
    let epoch = self.panels.web.capture;
    self.mount_child(
      win,
      cx,
      move |parent| {
        let mut context = WebContext::new(Some(path));
        WebViewBuilder::new_with_web_context(&mut context)
          .with_visible(false)
          .with_url(url)
          .with_navigation_handler(|url| allowed(&url))
          .with_new_window_req_handler(move |url, _| {
            if allowed(&url) {
              let _ = popups.try_send(PageEvent::Popup(url));
            }
            wry::NewWindowResponse::Deny
          })
          .with_document_title_changed_handler(move |title| {
            let _ = titles.try_send(PageEvent::Title(
              title.chars().filter(|ch| !ch.is_control()).take(256).collect(),
            ));
          })
          .with_on_page_load_handler(move |event, url| {
            if allowed(&url) {
              let _ =
                tx.try_send(PageEvent::Load { url, loading: matches!(event, PageLoadEvent::Started) });
            }
          })
          .build_as_child(parent)
      },
      move |app, view, win, cx| {
        if epoch != app.panels.web.capture {
          return;
        }
        app.panels.browser =
          Some(Rc::new(Browser { view, visible: Cell::new(false), bounds: Cell::new(None) }));
        let current = Rc::downgrade(app.panels.browser.as_ref().unwrap());
        cx.spawn_in(win, async move |this, cx| {
          while let Ok(event) = rx.recv().await {
            if current.upgrade().is_none() {
              break;
            }
            if this
              .update_in(cx, |app, win, cx| {
                match event {
                  PageEvent::Title(title) => app.panels.web.title = title,
                  PageEvent::Popup(url) => app.browse(&url, win, cx),
                  PageEvent::Load { url, loading } => {
                    if loading {
                      app.panels.web.title.clear();
                    }
                    app.panels.web.url = url.clone();
                    app.panels.web.loading = loading;
                    app.panels.address.update(cx, |field, cx| field.set_value(url, win, cx));
                  }
                }
                cx.notify();
              })
              .is_err()
            {
              break;
            }
          }
        })
        .detach();
      },
    );
    cx.notify();
  }

  pub fn browser_visible(&self) -> bool {
    self.panels.web.snapshot.is_none()
      && self.ui()["rightOpen"].flag()
      && self.panels.current == "browser"
      && self.ui()["navView"] == "chats"
      && !self.ui()["settingsOpen"].flag()
      && !self.inspector
      && self.popup.is_none()
      && self.modal.is_none()
      && self.compose.preview.is_none()
      && self.profile_window.is_none()
      && !self.state["pendingChatRemoval"].is_object()
  }
  pub fn sync_browser(&self) {
    if !self.browser_visible()
      && let Some(browser) = &self.panels.browser
    {
      browser.show(false);
    }
  }
  pub fn browser_view(&self, cx: &Cx) -> Div {
    let c = self.colors;
    let tools = &self.panels.web;
    let current = self.panels.browser.as_ref();
    let mut bar = row()
      .px(ui_size(5.))
      .gap(ui_size(2.))
      .h(ui_size(40.))
      .border_b_1()
      .border_color(c.light)
      .flex_none();
    let mut panel = column().min_h_0().flex_1();
    if let Some(view) = self.annotation_view(cx) {
      bar = bar
        .child(self.tool("cancel-markup", "X", cmd("cancel-markup"), cx))
        .child(
          label(self.tr("Click to add a note", "点击页面添加备注"))
            .flex_1()
            .text_size(ui_size(12.))
            .text_color(c.muted),
        )
        .child(
          self
            .solid_button("apply-markup", cmd("apply-markup"), cx)
            .px(ui_size(8.))
            .text_size(ui_size(12.))
            .bg(c.accent)
            .text_color(white())
            .child(icon("Check", 13.))
            .child(self.t("Done")),
        );
      return panel.child(bar).child(view);
    }
    let back = current.is_some_and(|b| b.view.can_go_back().unwrap_or(false));
    let forward = current.is_some_and(|b| b.view.can_go_forward().unwrap_or(false));
    bar = bar
      .child(
        self
          .tool("browser-back", "ChevronLeft", cmd("browser-back"), cx)
          .size(ui_size(23.))
          .when(!back, |d| d.opacity(0.3)),
      )
      .child(
        self
          .tool("browser-forward", "ChevronRight", cmd("browser-forward"), cx)
          .size(ui_size(23.))
          .when(!forward, |d| d.opacity(0.3)),
      )
      .child(
        self
          .tool("browser-reload", if tools.loading { "X" } else { "RotateCw" }, cmd("browser-reload"), cx)
          .size(ui_size(23.)),
      )
      .child(
        div()
          .flex_1()
          .min_w_0()
          .rounded(ui_size(10.))
          .bg(c.under)
          .px(ui_size(4.))
          .child(Input::new(&self.panels.address).appearance(false)),
      );
    if let Some(browser) = current {
      if let Ok(url) = browser.view.url()
        && allowed(&url)
      {
        bar = bar.child(
          self
            .tool("external-page", "ExternalLink", run("api", json!(["openExternal", url])), cx)
            .size(ui_size(23.)),
        );
      }
      bar = bar
        .child(
          self
            .tool("start-markup", if tools.busy { "Loader" } else { "Pencil" }, cmd("annotate"), cx)
            .size(ui_size(23.)),
        )
        .child(self.tool("browser-menu", "Ellipsis", menu("browser-menu"), cx).size(ui_size(23.)));
    } else {
      bar = bar.child(self.tool("browser-go", "ArrowUpRight", cmd("browser-go"), cx));
    }
    panel = panel.child(bar);
    if let Some(browser) = self.panels.browser.clone() {
      let visible = self.browser_visible();
      panel = panel.child(
        canvas(
          |_, _, _| (),
          move |bounds, _, _, _| {
            if visible {
              browser.layout(bounds);
            }
          },
        )
        .flex_1()
        .w_full(),
      );
    } else {
      panel = panel.child(
        column()
          .flex_1()
          .items_center()
          .justify_center()
          .gap(ui_size(10.))
          .text_color(c.muted)
          .child(icon("Globe", 32.))
          .child(self.tr("Enter a URL or search", "输入网址或搜索")),
      );
    }
    panel
  }
}

#[cfg(test)]
mod tests {
  use super::address;
  #[test]
  fn browser_never_navigates_to_host_protocols() {
    for url in
      ["file:///C:/data", "codex-file://local/private", "javascript:alert(1)", "data:text/html,test"]
    {
      assert!(address(url).is_none());
    }
    assert_eq!(address("localhost:5173").as_deref(), Some("http://localhost:5173"));
    assert!(address("example.com").is_some_and(|s| s.starts_with("https://")));
  }
}
