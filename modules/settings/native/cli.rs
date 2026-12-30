use super::*;
use gpui_component::{Sizable, spinner::Spinner};

fn percent(detail: &Value) -> Option<u64> {
  let total = detail["total"].as_u64().filter(|n| *n > 0)?;
  let received = detail["received"].as_u64()?.min(total);
  Some((u128::from(received) * 100 / u128::from(total)) as u64)
}

impl Desktop {
  pub(super) fn cli_busy(&self, id: &str) -> bool {
    self.state["cliActivity"]["runtime"] == id
  }

  fn cli_login_pending(&self, id: &str) -> bool {
    (id == "codex" && matches!(self.state["loginStatus"].text(), "starting" | "waiting" | "completing"))
      || self.state["preparingAgents"][id].flag()
  }

  pub(super) fn cli_detail(&self, id: &str) -> String {
    let s = &self.state;
    if self.cli_busy(id) {
      let detail = &s["cliActivity"]["detail"];
      return match detail["step"].text() {
        "download" => {
          let size = percent(detail)
            .map(|n| format!("{n}%"))
            .unwrap_or_else(|| format!("{:.1} MB", detail["received"].number(0.) / 1_048_576.));
          format!("{} {size}", self.tr("Downloading", "正在下载"))
        }
        "verify" => self.t("Verifying download…"),
        "extract" => self.tr("Unpacking…", "正在解压…"),
        "probe" => self.t("Verifying CLI version…"),
        "remove" => self.tr("Uninstalling…", "正在卸载…"),
        _ => self.tr("Preparing download…", "正在准备下载…"),
      };
    }
    if id == "codex" && s["loginStatus"] == "waiting" {
      return self.t("In browser…");
    }
    match s["cliErrors"][id].text() {
      "busy" => return self.tr("Finish the current task and retry.", "请等当前任务结束后再重试。"),
      "verify" => return self.t("Verification failed. Download again."),
      "install" => {
        return self
          .tr("Install failed. Check your connection and retry.", "安装失败，请检查网络后重试。");
      }
      "remove" => {
        return self
          .tr("Close the CLI and retry uninstalling.", "卸载失败，请关闭正在使用的 CLI 后重试。");
      }
      _ => {}
    }
    let entry = &s["cliStatus"][id];
    let connected = s["connected"].list().contains(&json!(id));
    let source = match entry["source"].text() {
      "managed" => self.tr("App-managed CLI", "应用内安装"),
      "external" if entry["managed"].flag() => {
        self.tr("System CLI in use · App copy installed", "使用系统 CLI · 另有应用内副本")
      }
      "external" => self.tr("System CLI", "系统已安装"),
      "missing" => return self.tr("CLI not installed", "未安装 CLI"),
      "configured" => return self.tr("Check the configured CLI path", "请检查自定义 CLI 路径"),
      "invalid" => return self.tr("Invalid CLI directory or file", "CLI 目录或文件异常"),
      "unavailable" => return self.tr("Could not detect CLI", "无法检测 CLI"),
      _ => return self.t("Checking…"),
    };
    let account = if connected { self.t("Signed in") } else { self.tr("Signed out", "未登录") };
    format!("{source} · {account}")
  }

  pub(super) fn cli_button(&self, id: &str, cx: &Cx) -> Option<Button> {
    let s = &self.state;
    let entry = &s["cliStatus"][id];
    let busy = self.cli_busy(id);
    let blocked = !s["cliActivity"].is_null()
      || self.cli_login_pending(id)
      || self.data("provider-status")[id]["phase"] == "installing"
      || matches!(s["updateStatus"]["status"].text(), "downloading" | "installing");
    let (action, title) = match entry["source"].text() {
      "missing" => (
        command("install-cli", json!(id)),
        self.t(if s["cliErrors"][id].is_string() { "Retry" } else { "Install" }),
      ),
      "external" if entry["managed"].flag() => {
        (command("ask-remove-cli", json!(id)), self.tr("Remove app copy", "卸载应用内副本"))
      }
      "managed" => (command("ask-remove-cli", json!(id)), self.t("Uninstall")),
      "unavailable" | "configured" | "invalid" => (run("refreshCliStatus", json!([])), self.t("Retry")),
      _ => return None,
    };
    let primary = entry["source"] == "missing" && !blocked;
    let button = self
      .control(format!("cli-action-{id}"), if blocked { Intent::Disabled } else { action }, cx)
      .px(ui_size(11.))
      .min_w(ui_size(62.))
      .text_size(ui_size(12.))
      .font_weight(FontWeight::MEDIUM)
      .border_1()
      .border_color(self.colors.border)
      .when(!primary && !blocked, |b| b.hover(|b| b.bg(self.colors.hover)))
      .when(primary, |b| b.bg(self.colors.fg).text_color(self.colors.surface).hover(|b| b.opacity(0.86)))
      .when(blocked, |b| b.cursor_default().opacity(if busy { 0.8 } else { 0.45 }));
    Some(if busy && !self.reduce_motion(cx) {
      button.child(Spinner::new().with_size(px(14.)).color(self.colors.sub))
    } else {
      button.child(title)
    })
  }

  pub(super) fn cli_login_button(&self, id: &str, cx: &Cx) -> Button {
    let s = &self.state;
    let connected = s["connected"].list().contains(&json!(id));
    let ready = matches!(s["cliStatus"][id]["source"].text(), "external" | "managed")
      && !self.cli_busy(id)
      && self.data("provider-status")[id]["phase"] != "installing";
    let (title, action) = if id == "codex" && s["loginStatus"] == "waiting" {
      ("Cancel", run("cancelChatgptLogin", json!([])))
    } else if self.cli_login_pending(id) {
      ("Signing in…", Intent::Disabled)
    } else {
      (
        if connected { "Switch" } else { "Log in" },
        if ready { command("connect", json!(id)) } else { Intent::Disabled },
      )
    };
    let disabled = matches!(action, Intent::Disabled);
    let c = self.colors;
    self
      .solid_button(format!("connect-{id}"), action, cx)
      .min_w(ui_size(62.))
      .px(ui_size(11.))
      .text_size(ui_size(12.))
      .font_weight(FontWeight::MEDIUM)
      .when(!connected && !disabled, |b| b.bg(c.fg).text_color(c.surface))
      .when(connected, |b| b.border_1().border_color(c.border))
      .when(disabled, |b| b.bg(c.hover).text_color(c.muted).cursor_default())
      .child(self.t(title))
  }

  // Sign-in, account settings and the provider dialog share these controls.
  pub(crate) fn cli_row(&self, id: &str, cx: &Cx) -> Div {
    let c = self.colors;
    let s = &self.state;
    let confirm = self.confirm_cli.as_deref() == Some(id) && s["cliStatus"][id]["managed"].flag();
    let mut actions = row().gap(ui_size(7.)).flex_none();
    let detail = if confirm {
      actions = actions
        .child(self.button(format!("keep-{id}"), cmd("cancel-remove-cli"), cx).child(self.t("Cancel")))
        .child(
          self
            .solid_button(format!("remove-{id}"), command("remove-cli", json!(id)), cx)
            .bg(c.danger)
            .text_color(white())
            .px(ui_size(11.))
            .child(self.t("Uninstall")),
        );
      self.tr(
        "Remove the app copy only? Accounts, settings and chats stay on this device.",
        "仅卸载应用内的 CLI，保留账号、设置和对话。",
      )
    } else {
      if let Some(button) = self.cli_button(id, cx) {
        actions = actions.child(button);
      }
      actions = actions.child(self.cli_login_button(id, cx));
      self.cli_detail(id)
    };
    let failed = s["cliErrors"][id].is_string() && !confirm;
    let mut title = row().gap(ui_size(6.)).child(label(agent_name(id)).font_weight(FontWeight::MEDIUM));
    if s["connected"].list().contains(&json!(id)) && !confirm {
      title = title.child(icon("Check", 13.).text_color(c.success));
    }
    let info = column().flex_1().min_w_0().gap(ui_size(2.)).child(title).child(
      div()
        .text_size(ui_size(11.))
        .line_height(ui_size(16.))
        .text_color(if failed { c.danger } else { c.muted })
        .child(detail),
    );
    let mut layout = column().flex_none().w_full().gap(ui_size(8.)).text_size(ui_size(13.)).child(
      row()
        .gap(ui_size(12.))
        .child(row().size(ui_size(24.)).flex_none().justify_center().child(agent_icon(id, 20., c.fg)))
        .child(info)
        .child(actions.text_size(ui_size(12.))),
    );
    if self.cli_busy(id)
      && let Some(percent) = percent(&s["cliActivity"]["detail"])
    {
      layout = layout.child(
        div()
          .h(ui_size(3.))
          .rounded_full()
          .overflow_hidden()
          .bg(c.border)
          .child(div().h_full().w(relative(percent as f32 / 100.)).bg(c.accent)),
      );
    }
    layout
  }
}
