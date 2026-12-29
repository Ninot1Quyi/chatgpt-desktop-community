use crate::desktop::*;

mod sidebar;
pub mod workspace;
pub use sidebar::SidebarState;
mod catalog;
mod inbox;
mod logos;
mod views;
pub use views::Navigation;
mod menus;
pub use menus::{Entry, Flyout};
pub const CAPTION_MENUS: [&str; 4] = ["File", "Edit", "View", "Help"];

const NAV: &[(&str, &str, &str)] = &[
  ("chats", "New chat", "IconNavNewChat"),
  ("pull-requests", "Pull requests", "IconNavPullRequests"),
  ("scheduled", "Scheduled", "IconNavScheduled"),
  ("sites", "Sites", "IconNavSites"),
  ("plugins", "Plugins", "IconNavPlugins"),
];

impl Desktop {
  pub fn login_view(&self, cx: &Cx) -> Div {
    let c = self.colors;
    let s = &self.state;
    let mut content = column().w(ui_size(400.)).items_center().text_size(ui_size(13.));
    if !self.ready() {
      if s["status"] == "crashed" {
        content = content
          .gap(ui_size(12.))
          .w(ui_size(580.))
          .max_w_full()
          .px(ui_size(20.))
          .child(
            div()
              .text_color(c.danger)
              .font_weight(FontWeight::SEMIBOLD)
              .child(self.t("ChatGPT Desktop Community backend failed to start")),
          )
          .child(div().text_color(c.sub).text_center().child(format!(
              "{} {}\n{}",
              self.t("Tried to launch:"),
              s["binary"].as_str().unwrap_or("codex"),
              self.t(
                s["backendError"].as_str().unwrap_or("The bundled Codex runtime could not be started.")
              )
            )));
        if !s["binaryCandidates"].list().is_empty() {
          let open = self.expanded.contains("binary-list");
          content = content.child(
            self
              .button("binary-list", command("expand", json!("binary-list")), cx)
              .child(icon(if open { "ChevronDown" } else { "ChevronRight" }, 13.))
              .child(self.t("Show searched locations")),
          );
          if open {
            let mut locations = column()
              .id("searched")
              .w_full()
              .max_h(ui_size(240.))
              .overflow_y_scroll()
              .text_color(c.muted)
              .text_size(ui_size(12.));
            for path in s["binaryCandidates"].list() {
              locations = locations.child(div().child(path.text().to_string()));
            }
            content = content.child(locations);
          }
        }
        content = content.child(
          self
            .button("retry", run("api", json!(["restartAppServer"])), cx)
            .bg(c.hover)
            .child(self.t("Retry")),
        );
      } else {
        use gpui_component::{Sizable, spinner::Spinner};
        content = content
          .gap(ui_size(12.))
          .text_color(c.muted)
          .when(!self.reduce_motion(cx), |el| el.child(Spinner::new().with_size(px(22.)).color(c.muted)))
          .child(self.t(match s["status"].text() {
            "starting" => "Starting ChatGPT Desktop Community…",
            "ready" => "Checking account…",
            _ => "Connecting…",
          }));
      }
    } else {
      let active = s["runtimeOrder"]
        .list()
        .iter()
        .map(Data::text)
        .filter(|id| s["providers"][*id] == "enabled")
        .collect::<Vec<_>>();
      content = content
        .child(
          row()
            .justify_center()
            .size(ui_size(48.))
            .border_1()
            .border_color(c.border)
            .rounded(ui_size(16.))
            .bg(c.raised)
            .child(icon("IconChat", 24.)),
        )
        .child(
          div()
            .mt(ui_size(20.))
            .text_size(ui_size(22.))
            .font_weight(FontWeight::SEMIBOLD)
            .line_height(ui_size(33.))
            .child(env!("PRODUCT_NAME")),
        )
        .child(div().mt(ui_size(8.)).max_w(ui_size(340.)).text_color(c.muted).text_center().child(
          self.t(if active.is_empty() {
            "Enable a provider to start chatting."
          } else {
            "Sign in with any provider below to use its account and models."
          }),
        ));
      let mut list = column().w_full().mt(ui_size(24.)).gap(ui_size(8.));
      for id in active {
        let codex = id == "codex";
        let status = if codex {
          s["loginStatus"].text()
        } else if s["preparingAgents"][id].flag() {
          "starting"
        } else {
          "idle"
        };
        let text = match status {
          "starting" => "Starting…",
          "waiting" => "In browser…",
          "completing" => "Finishing…",
          _ => "Connect",
        };
        let action = if codex {
          run("startChatgptLogin", json!([]))
        } else {
          run("startExternalLogin", json!([id]))
        };
        let control = row()
          .flex_none()
          .px(ui_size(12.))
          .h(ui_size(28.))
          .text_size(ui_size(12.))
          .font_weight(FontWeight::MEDIUM)
          .rounded(ui_size(8.))
          .bg(c.fg)
          .text_color(c.surface)
          .child(self.t(text));
        let mut vendor = row()
          .w_full()
          .gap(ui_size(12.))
          .px(ui_size(16.))
          .py(ui_size(12.))
          .rounded(ui_size(12.))
          .border_1()
          .border_color(c.light)
          .bg(c.under)
          .child(row().size(ui_size(24.)).justify_center().child(agent_icon(id, 20., c.sub)))
          .child(
            column()
              .min_w_0()
              .flex_1()
              .child(div().font_weight(FontWeight::MEDIUM).child(agent_name(id)))
              .child(
                div().text_color(c.muted).line_height(ui_size(16.)).text_size(ui_size(11.)).child(
                  self
                    .t(if codex {
                      "Sign in with your ChatGPT account"
                    } else {
                      "Sign in via the {provider} CLI (opens a window)"
                    })
                    .replace("{provider}", agent_name(id)),
                ),
              ),
          );
        if text == "Connect" {
          vendor =
            vendor.child(self.solid_button(format!("connect-{id}"), action, cx).px_0().child(control));
        } else {
          vendor = vendor.child(control.opacity(0.60));
        }
        if codex && status == "waiting" {
          vendor = vendor.child(
            self
              .button("cancel-login", run("cancelChatgptLogin", json!([])), cx)
              .px_0()
              .text_color(c.muted)
              .text_size(ui_size(12.))
              .child(self.t("Cancel")),
          );
        }
        list = list.child(vendor);
      }
      content = content
        .child(list)
        .child(
          self
            .button("manage", command("settings", json!("general")), cx)
            .mt(ui_size(16.))
            .h(ui_size(20.))
            .text_color(c.accent)
            .child(self.t("Manage providers")),
        )
        .when_some(s["loginError"].as_str(), |d, message| {
          d.child(
            div().mt(ui_size(16.)).text_size(ui_size(12.)).text_color(c.danger).child(self.t(message)),
          )
        })
        .child(
          div()
            .mt(ui_size(24.))
            .text_center()
            .text_color(c.faint)
            .text_size(ui_size(11.))
            .line_height(ui_size(16.))
            .child(self.t("Credentials are handled and stored locally by each provider's runtime.")),
        );
    }
    crate::shell::draggable(column().size_full().bg(c.surface)).child(
      column().id("sign-in-scroll").overflow_y_scroll().min_h_0().items_center().flex_1().child(
        div()
          .my_auto()
          .occlude()
          .flex_none()
          .py(ui_size(16.))
          .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
          .child(content),
      ),
    )
  }
}
