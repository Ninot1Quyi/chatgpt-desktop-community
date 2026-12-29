use crate::desktop::*;
use std::{
  cell::Cell,
  rc::Rc,
  time::{Duration, Instant},
};
use wry::{
  Rect, WebView, WebViewBuilder,
  dpi::{LogicalPosition, LogicalSize},
};

const ORIGIN: &str = env!("KIMI_WEB_ORIGIN");
const READ_PROFILE: &str = include_str!(concat!(env!("OUT_DIR"), "/profile.js"));

fn trusted(url: &str) -> bool {
  url::Url::parse(url).is_ok_and(|u| u.scheme() == "https" && u.origin().ascii_serialization() == ORIGIN)
}

// The child page has no IPC bridge. Only these fields can leave its isolated session.
fn decode(input: &str) -> Option<Value> {
  if input.len() > 8192 {
    return None;
  }
  let data: Value = serde_json::from_str(input).ok()?;
  let row = data.as_object()?;
  if row.get("isAnonymous") != Some(&Value::Bool(false)) {
    return None;
  }
  let mut fields = json!({"isAnonymous":false});
  for (key, max) in [("nickname", 200), ("id", 200), ("avatarUrl", 2048), ("region", 100)] {
    let Some(item) = row.get(key) else {
      continue;
    };
    let v = if item.is_number() { item.to_string() } else { item.text().trim().to_owned() };
    if !v.is_empty() && v.len() <= max {
      fields[key] = json!(v);
    }
  }
  (fields["id"].is_string() || fields["nickname"].is_string()).then_some(fields)
}

pub struct ProfileWindow {
  view: WebView,
  bounds: Cell<Option<Bounds<Pixels>>>,
}
impl ProfileWindow {
  fn layout(&self, b: Bounds<Pixels>) {
    if self.bounds.replace(Some(b)) == Some(b) {
      return;
    }
    let _ = self.view.set_bounds(Rect {
      position: LogicalPosition::new(f32::from(b.origin.x), f32::from(b.origin.y)).into(),
      size: LogicalSize::new(f32::from(b.size.width).max(1.), f32::from(b.size.height).max(1.)).into(),
    });
    let _ = self.view.set_visible(true);
  }
}

impl Desktop {
  pub fn open_profile(&mut self, window: &mut Window, cx: &mut Cx) {
    if self.profile_window.is_some() {
      return;
    }
    self.mount_child(
      window,
      cx,
      |parent| {
        WebViewBuilder::new()
          .with_url(ORIGIN)
          .with_incognito(true)
          .with_visible(false)
          .with_navigation_handler(|s| {
            url::Url::parse(&s).is_ok_and(|u| u.scheme() == "https" && u.has_host())
          })
          .with_new_window_req_handler(|url, _| {
            if url::Url::parse(&url).is_ok_and(|u| u.scheme() == "https" && u.has_host()) {
              wry::NewWindowResponse::Allow
            } else {
              wry::NewWindowResponse::Deny
            }
          })
          .with_devtools(false)
          .build_as_child(parent)
      },
      Self::profile_ready,
    );
  }
  fn profile_ready(&mut self, view: WebView, window: &mut Window, cx: &mut Cx) {
    if !self.modal.as_ref().is_some_and(|(k, v)| k == "provider" && v == "kimi")
      || self.profile_window.is_some()
    {
      return;
    }
    let portal = Rc::new(ProfileWindow { view, bounds: Cell::new(None) });
    self.profile_window = Some(portal.clone());
    let weak = Rc::downgrade(&portal);
    let (tx, rx) = async_channel::bounded(1);
    // Same origin checks in both processes handle a redirect while evaluation is pending.
    let script = format!(
      r#"(() => {{
      if (location.origin !== {ORIGIN:?} || window !== window.top) return null;
      const current = window.__communityProfile;
      if (current) return current;
      if (!window.__communityChecking) {{
        window.__communityChecking = true;
        ({READ_PROFILE}).then(result => {{
          if (result.status === "connected" && result.profile?.isAnonymous === false) {{
            const {{ id, nickname, avatarUrl, region, isAnonymous }} = result.profile;
            window.__communityProfile = {{ id, nickname, avatarUrl, region, isAnonymous }};
          }}
        }}).finally(() => {{ window.__communityChecking = false; }});
      }}
      return null;
    }})()"#
    );
    cx.spawn_in(window, async move |this, cx| {
      let since = Instant::now();
      loop {
        cx.background_executor().timer(Duration::from_millis(1200)).await;
        let Some(portal) = weak.upgrade() else {
          return;
        };
        if since.elapsed() >= Duration::from_secs(600) {
          let _ = this.update(cx, |app, cx| {
            app.profile_window = None;
            app.notice = app.tr("Profile sign-in timed out.", "资料登录超时。");
            cx.notify();
          });
          return;
        }
        if !portal.view.url().is_ok_and(|uri| trusted(&uri)) {
          continue;
        }
        if let Ok(result) = rx.try_recv() {
          let _ = this.update(cx, |app, cx| {
            app.profile_window = None;
            app.client.connect_profile(result);
            cx.notify();
          });
          return;
        }
        let tx = tx.clone();
        let _ = portal.view.evaluate_script_with_callback(&script, move |response| {
          if let Some(row) = decode(&response) {
            let _ = tx.try_send(row);
          }
        });
      }
    })
    .detach();
    cx.notify();
  }
  pub fn profile_overlay(&self, cx: &Cx) -> Option<impl IntoElement> {
    let portal = self.profile_window.clone()?;
    Some(
      div()
        .id("profile-view")
        .absolute()
        .inset_0()
        .occlude()
        .flex()
        .items_center()
        .justify_center()
        .bg(rgba(0x00000050))
        .child(
          column()
            .w(relative(0.88))
            .max_w(ui_size(960.))
            .h(relative(0.9))
            .rounded(ui_size(16.))
            .p(ui_size(8.))
            .bg(self.colors.raised)
            .child(
              row()
                .px(ui_size(8.))
                .pb(ui_size(6.))
                .gap(ui_size(8.))
                .child(icon("Lock", 15.))
                .child(div().flex_1().child(self.tr("Connect Kimi profile", "连接 Kimi 个人资料")))
                .child(self.tool("cancel-profile", "X", cmd("cancel-profile"), cx)),
            )
            .child(canvas(|_, _, _| (), move |bounds, _, _, _| portal.layout(bounds)).flex_1().w_full()),
        ),
    )
  }
}

#[cfg(test)]
mod tests {
  use super::{decode, json, trusted};
  #[test]
  fn profile_result_is_origin_and_field_limited() {
    assert!(trusted("https://www.kimi.com/chat"));
    for url in [
      "https://www.kimi.com.evil.invalid",
      "https://www.kimi.com@evil.invalid",
      "https://www.kimi.com:8443",
      "http://www.kimi.com",
    ] {
      assert!(!trusted(url));
    }
    assert_eq!(
      decode(r#"{"id":12,"nickname":"A","other":"secret","isAnonymous":false}"#),
      Some(json!({"id":"12","nickname":"A","isAnonymous":false}))
    );
    assert!(decode(r#"{"isAnonymous":true,"nickname":"A"}"#).is_none());
    assert!(decode(r#"{"isAnonymous":false,"nickname":{}}"#).is_none());
    assert!(decode(&"a".repeat(8193)).is_none());
  }
}
