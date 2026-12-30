//! Exercise Rust -> host bridge -> store -> Rust, including asynchronous
//! notifications. Live tests are opt-in and never print user data.
use super::{
  fixture,
  host::{Backend, Client},
  preferences,
};
use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};
use std::time::{Duration, Instant};

struct Window {
  client: Client,
  stream: async_channel::Receiver<Value>,
  state: Value,
}

impl Window {
  fn new(backend: &std::sync::Arc<Backend>) -> Self {
    let (client, stream) = backend.connect("main");
    Self { client, stream, state: json!({}) }
  }
  fn until(&mut self, phase: &str, check: impl Fn(&Value) -> bool) -> Result<()> {
    let start = Instant::now();
    loop {
      if start.elapsed() > Duration::from_secs(45) {
        bail!("Timed out at {phase}");
      }
      match self.stream.try_recv() {
        Ok(mut msg) => {
          if msg["reply"] == "oneShot"
            && let Some(error) = msg["error"].as_str()
          {
            bail!("Single command: {error}");
          }
          if msg["reply"] == "pty"
            && msg["error"]
              .as_str()
              .is_some_and(|e| e.contains("streaming command/exec is not supported"))
          {
            self.state["ptyUnsupported"] = json!(true);
            if check(&self.state) {
              return Ok(());
            }
            continue;
          }
          ensure!(
            msg.get("warning").is_none() && msg.get("fatal").is_none() && msg.get("error").is_none(),
            "Bridge failure during {phase}"
          );
          if let Value::Object(patch) = msg["patch"].take() {
            self.state.as_object_mut().unwrap().extend(patch);
          }
          if let Some(reply) = msg["reply"].as_str() {
            self.state[reply] = msg["value"].clone();
          }
          if let Some(panel) = msg["panel"].as_str() {
            self.state["panelRequest"] = json!(panel);
          }
          if msg["terminal"]["deltaBase64"].is_string() {
            self.state["ptyOutput"] = json!(true);
          }
          if check(&self.state) {
            return Ok(());
          }
        }
        Err(async_channel::TryRecvError::Empty) => std::thread::sleep(Duration::from_millis(10)),
        Err(_) => bail!("Window disconnected at {phase}"),
      }
    }
  }
  fn ready(&mut self) -> Result<()> {
    self.until("startup", |s| {
      s["status"] == "ready" && s["accountChecked"] == true && s["externalAuthChecked"] == true
    })
  }
  fn action(&self, name: &str, args: Value) {
    self.client.action(name, args);
  }
}

#[test]
fn local_avatar_uses_the_profile_directory_across_windows_and_restarts() -> Result<()> {
  let temp = tempfile::tempdir()?;
  let root = temp.path().join("profile");
  let source = temp.path().join("我的头像.png");
  fixture::prepare(&root)?;
  let make_avatar = |color| -> Result<String> {
    ::image::RgbaImage::from_pixel(292, 104, ::image::Rgba(color)).save(&source)?;
    preferences::avatar::prepare(&source)
  };
  let first = make_avatar([47, 154, 112, 255])?;
  let second = make_avatar([230, 191, 54, 255])?;
  assert_ne!(first, second);
  {
    let backend = Backend::start(root.clone(), temp.path().to_owned(), "light", true)?;
    let mut a = Window::new(&backend);
    let mut b = Window::new(&backend);
    a.ready()?;
    b.ready()?;
    assert!(a.state["localAvatar"].is_null());
    a.action("setLocalAvatar", json!([first]));
    a.until("avatar source", |s| s["localAvatar"] == first)?;
    b.until("avatar synced", |s| s["localAvatar"] == first)?;
    b.action("setLocalAvatar", json!([second]));
    a.until("replaced from another window", |s| s["localAvatar"] == second)?;
    a.action("setModel", json!(["sonnet", "claude"]));
    a.until("switch after setting avatar", |s| s["runtime"] == "claude")?;
    assert_eq!(a.state["localAvatar"], second);
    backend.shutdown();
  }
  std::fs::remove_file(&source)?;
  let backend = Backend::start(root.clone(), temp.path().to_owned(), "dark", true)?;
  let mut win = Window::new(&backend);
  win.until("restored local avatar", |s| s["localAvatar"] == second)?;
  win.action("setLocalAvatar", json!([null]));
  win.until("avatar removed", |s| s["localAvatar"].is_null())?;
  assert!(!root.join("profile-avatar.png").exists());
  assert!(!std::fs::read_to_string(root.join("renderer-prefs.json"))?.contains("data:image"));
  Ok(())
}

#[test]
fn catalog_checks_targets_after_codex_install_and_filters_skill_scopes() -> Result<()> {
  let temp = tempfile::tempdir()?;
  let root = temp.path().join("profile");
  fixture::prepare(&root)?;
  let backend = Backend::start(root, temp.path().to_owned(), "light", true)?;
  let mut win = Window::new(&backend);
  win.ready()?;
  let id = "github@openai-curated-remote";
  win.action("navigate", json!(["plugins"]));
  win.until("catalog", |s| s["catalog"]["rows"][0]["id"] == id)?;
  assert_eq!(win.state["catalog"]["sections"][0]["ids"], json!([1, 2, 0]));
  assert_eq!(win.state["catalog"]["personal"][0]["ids"], json!([4]));
  win.action("catalog", json!(["detail", id]));
  win.until("compatibility", |s| s["catalogDetail"]["targets"][1]["available"] == false)?;
  win.action("catalog", json!(["install", "all"]));
  win.until("installed on both", |s| {
    s["catalogDetail"]["targets"][1]["installed"] == true && s["catalogBusy"] == json!([])
  })?;
  assert_eq!(win.state["catalogDetail"]["targets"][0]["installed"], true);
  assert_eq!(win.state["catalogDetail"]["targets"][2]["available"], false);
  win.action("ui", json!([{"settingsOpen":true,"settingsSection":"plugins"}]));
  win.until("manage", |s| s["catalog"]["page"] == "manager" && s["catalog"]["marketplaceCount"] == 1)?;
  win.action("catalog", json!(["toggle", id]));
  win.until("disabled", |s| s["catalog"]["rows"][0]["enabled"] == false)?;
  win.action("catalog", json!(["remove", id]));
  win.until("uninstalled", |s| s["catalog"]["rows"][0]["name"] == "Spreadsheets")?;
  for (tab, name) in [("apps", "Drive"), ("mcps", "atlas"), ("skills", "Release notes")] {
    win.action("catalog", json!(["tab", tab]));
    win.until(tab, |s| s["catalog"]["rows"][0]["name"] == name)?;
  }
  for key in ["plugins", "apps", "mcps", "skills"] {
    assert!(win.state["catalog"]["counts"][key].is_number(), "Missing count for {key}");
  }
  win.action("catalog", json!(["tab", "marketplace"]));
  win.until("cached marketplace", |s| {
    s["catalog"]["tab"] == "marketplace" && s["catalog"]["marketplaces"][0]["name"].is_string()
  })?;
  win.action("ui", json!([{"settingsOpen":false,"pluginsTab":"skills"}]));
  win.until("directory", |s| {
    s["catalog"]["page"] == "directory" && s["catalog"]["scopes"][0]["title"] == "Personal"
  })?;
  assert_eq!(win.state["catalog"]["installed"]["ids"].as_array().unwrap().len(), 2);
  let index = win.state["catalog"]["scopes"][0]["ids"][0].as_u64().unwrap() as usize;
  let path = win.state["catalog"]["rows"][index]["id"].clone();
  win.action("catalog", json!(["detail", path]));
  win.until("skill", |s| s["catalogDetail"]["folder"].is_string())?;
  assert!(win.state["catalogDetail"]["body"].as_str().unwrap().starts_with("整理发布说明"));
  win.action("catalog", json!(["toggle", path]));
  win.until("toggle skill", |s| s["catalogDetail"]["enabled"] == false)?;
  win.action("catalog", json!(["prompt", 0]));
  win.until("prefill", |s| {
    s["ui"]["navView"] == "chats" && s["composerPrefill"]["text"] == "请整理本次发布说明 "
  })?;
  assert_eq!(win.state["composerPrefill"]["skills"][0]["path"], path);
  Ok(())
}

#[test]
fn navigation_sorts_cjk_tasks_and_preserves_site_drafts_and_pr_sources() -> Result<()> {
  let temp = tempfile::tempdir()?;
  let root = temp.path().join("profile");
  fixture::prepare(&root)?;
  let backend = Backend::start(root, temp.path().to_owned(), "light", true)?;
  let mut win = Window::new(&backend);
  win.ready()?;
  win.action("navigate", json!(["scheduled"]));
  win.until("scheduled", |s| s["navigation"]["rows"][0]["name"] == "构建检查")?;
  let rows = &win.state["navigation"]["rows"];
  assert_eq!(rows.as_array().unwrap().len(), 3);
  assert_eq!(rows[0]["schedule"], "Daily at 9:05 AM");
  assert_eq!(rows[2]["status"], "PAUSED");
  win.action("navigate", json!(["sites"]));
  win.until("sites", |s| s["navigation"]["plugin"]["installed"] == true)?;
  win.action("openSites", json!([true]));
  win.until("site prefill", |s| {
    s["ui"]["navView"] == "chats" && s["composerPrefill"]["skills"][0]["name"] == "sites"
  })?;
  assert_eq!(win.state["composerPrefill"]["text"], "请创建一个网站 ");
  for (tab, creator) in [("skills", "skill-creator"), ("plugins", "plugin-creator")] {
    win.action("ui", json!([{"navView":"plugins","pluginsTab":tab}]));
    win.until(tab, |s| s["ui"]["navView"] == "plugins" && s["ui"]["pluginsTab"] == tab)?;
    win.action("createExtensionDraft", json!([]));
    win.until(creator, |s| {
      s["ui"]["navView"] == "chats" && s["composerPrefill"]["skills"][0]["name"] == creator
    })?;
    assert_eq!(win.state["composerPrefill"]["text"], "");
  }
  win.action("navigate", json!(["pull-requests"]));
  win.until("connector", |s| s["navigation"]["rows"][0]["number"] == 42)?;
  assert_eq!(win.state["navigation"]["rows"].as_array().unwrap().len(), 3);
  assert_eq!(win.state["navigation"]["rows"][0]["_bucket"], "review-requested:@me");
  win.action("openThread", json!(["docs"]));
  win.until("change project", |s| s["activeThreadId"] == "docs" && s["ui"]["navView"] == "chats")?;
  win.action("navigate", json!(["pull-requests"]));
  win.until("gh fallback", |s| s["navigation"]["rows"][0]["number"] == 51)?;
  assert_eq!(win.state["navigation"]["me"], "owner");
  Ok(())
}

#[test]
fn settings_group_hooks_and_drop_pairing_when_leaving_connections() -> Result<()> {
  let temp = tempfile::tempdir()?;
  let root = temp.path().join("profile");
  fixture::prepare(&root)?;
  let backend = Backend::start(root, temp.path().to_owned(), "light", true)?;
  let mut win = Window::new(&backend);
  win.ready()?;
  let select =
    |win: &Window, id: &str| win.action("ui", json!([{"settingsOpen":true,"settingsSection":id}]));
  select(&win, "personalization");
  win.until("personalization", |s| s["ui"]["settingsSection"] == "personalization")?;
  win.action("instructions", json!(["先写测试"]));
  win.until("save instructions", |s| s["preferences"]["customInstructions"] == "先写测试")?;
  select(&win, "configuration");
  win.until("config", |s| s["ui"]["settingsSection"] == "configuration")?;
  win.action("defaults", json!(["approval_policy", "untrusted"]));
  win.until("permission changed", |s| s["permission"] == "approve")?;
  win.client.call("api", json!(["rpc", "config/read", {}]), "updatedConfig");
  win.until("config verified", |s| s["updatedConfig"]["config"]["approval_policy"] == "untrusted")?;
  assert_eq!(win.state["updatedConfig"]["config"]["instructions"], "先写测试");
  select(&win, "hooks");
  win.until("groups", |s| s["hookGroups"]["plugins"][0]["label"] == "Compiler")?;
  assert_eq!(win.state["hookGroups"]["user"].as_array().unwrap().len(), 1);
  assert_eq!(win.state["hookGroups"]["projects"][1]["label"], "Field Notes");
  select(&win, "connections");
  win.until("remote disabled", |s| s["devices"]["status"] == "disabled" && s["devices"]["busy"] == "")?;
  win.action("device", json!(["enable"]));
  win.until("allow device", |s| s["devices"]["enabled"] == true && s["devices"]["busy"] == "")?;
  win.action("device", json!(["pair"]));
  win.until("pairing", |s| s["devices"]["code"] == "ABCD-1234" && s["devices"]["busy"] == "")?;
  assert!(win.state["devices"]["expires"].as_i64().unwrap() < 10_000_000_000);
  win.action("device", json!(["check"]));
  win
    .until("paired", |s| s["devices"]["clients"][0]["title"] == "Tablet" && s["devices"]["busy"] == "")?;
  assert!(win.state["devices"]["code"].is_null());
  win.action("device", json!(["revoke", "local-sample"]));
  win.until("revoke", |s| s["devices"]["clients"] == json!([]) && s["devices"]["busy"] == "")?;
  win.action("device", json!(["pair"]));
  win.until("new code", |s| s["devices"]["code"].is_string())?;
  select(&win, "appearance");
  win.until("dismiss", |s| s["devices"].is_null())?;
  Ok(())
}

#[test]
fn profile_and_provider_switches_reuse_snapshots_and_bound_usage_resets() -> Result<()> {
  let temp = tempfile::tempdir()?;
  let root = temp.path().join("profile");
  fixture::prepare(&root)?;
  let backend = Backend::start(root, temp.path().to_owned(), "light", true)?;
  let mut win = Window::new(&backend);
  win.ready()?;
  win.action("ui", json!([{"settingsOpen":true,"settingsSection":"profile"}]));
  win.until("daily profile", |s| {
    s["profileReport"]["loading"] == false
      && s["profileReport"]["skills"] == 2
      && s["profileReport"]["chats"] == "40"
  })?;
  assert_eq!(win.state["profileReport"]["percent"], 75);
  assert_eq!(win.state["tokenChart"]["series"].as_array().unwrap().len(), 14);
  for mode in ["weekly", "monthly", "cumulative"] {
    win.action("profileMode", json!([mode]));
    win.until("chart projection", |s| s["tokenChart"]["mode"] == mode)?;
    let chart = &win.state["tokenChart"];
    if mode == "monthly" {
      assert!(chart["series"][0]["tokens"].is_null());
      assert!(chart["series"][11]["label"].as_str().unwrap().contains('月'));
      assert_eq!(chart["rows"][0], chart["series"][11]);
    } else if mode == "cumulative" {
      assert_eq!(
        chart["series"][13]["value"].as_u64(),
        Some((0..14).map(|i| (i * 23 % 17 + 1) * 10000).sum())
      );
    }
  }
  win.action("ui", json!([{"settingsOpen":false}]));
  win.until("profile closed", |s| s["profileReport"].is_null() && s["tokenChart"].is_null())?;
  win.action("providerOpen", json!(["kimi"]));
  win.action("refreshExternalAccount", json!(["kimi",{"refresh":true}]));
  win.until("kimi limits", |s| s["kimiUsage"]["windows"][1]["remaining"] == 81)?;
  assert_eq!(win.state["runtime"], "codex");
  win.action("getUsage", json!([]));
  win.until("credits", |s| s["billing"]["resets"]["count"] == 1)?;
  for credit in ["unavailable", "reserved-one", "reserved-one"] {
    win.action("resetUsage", json!([credit]));
  }
  win.until("consumed once", |s| s["billing"]["resets"]["count"] == 0 && s["usageBusy"] == false)?;
  win.action("providerOpen", json!([false]));
  Ok(())
}

#[test]
fn usage_windows_and_alerts_are_scoped_to_the_visible_agent() -> Result<()> {
  let temp = tempfile::tempdir()?;
  let root = temp.path().join("profile");
  fixture::prepare(&root)?;
  let backend = Backend::start(root, temp.path().to_owned(), "light", true)?;
  let mut win = Window::new(&backend);
  win.ready()?;
  win.action("getUsage", json!([]));
  win.until("usage sections", |s| s["codexUsage"][0]["windows"][1]["remaining"] == 42)?;
  assert_eq!(win.state["codexUsage"][1]["windows"][0]["remaining"], 80);
  win.action("notifyCodexRateLimits", json!([{"limitId":"codex","primary":{"usedPercent":86}}]));
  win.until("low usage", |s| s["usageReminder"]["threshold"] == 15)?;
  assert_eq!(win.state["usageReminder"]["remaining"], 14);
  assert!(win.state["usageReminder"]["reset"].is_string());
  win.action("setRuntime", json!(["kimi"]));
  win.until("hidden usage", |s| s["runtime"] == "kimi" && s["usageReminder"].is_null())?;
  Ok(())
}

#[test]
fn shortcut_overrides_reset_and_project_pins_use_the_shared_store() -> Result<()> {
  let temp = tempfile::tempdir()?;
  let profile = temp.path().join("profile");
  fixture::prepare(&profile)?;
  let backend = Backend::start(profile, temp.path().to_owned(), "light", true)?;
  let mut win = Window::new(&backend);
  win.ready()?;
  let original = win.state["bindings"]["renameChat"].clone();
  assert!(original.is_string());
  win.action(
    "captureBinding",
    json!(["renameChat",{"ctrlKey":true,"shiftKey":true,"key":"Enter","code":"Enter"}]),
  );
  win.until("remapped rename", |s| {
    s["bindings"]["renameChat"].as_str().is_some_and(|v| v.ends_with('↵'))
  })?;
  assert_eq!(win.state["customBindings"], json!(["renameChat"]));
  win.action("setKeybinding", json!(["renameChat", null]));
  win.until("default rename", |s| s["bindings"]["renameChat"] == original)?;
  assert_eq!(win.state["customBindings"], json!([]));
  for id in ["newChat", "renameChat"] {
    win.action(
      "captureBinding",
      json!([id,{"ctrlKey":true,"shiftKey":true,"key":"}","code":"BracketRight"}]),
    );
    win
      .until("physical punctuation", |s| s["bindings"][id].as_str().is_some_and(|v| v.ends_with(']')))?;
  }
  assert_eq!(win.state["customBindings"], json!(["newChat", "renameChat"]));
  win.action("resetBindings", json!([]));
  win.until("reset shortcuts", |s| {
    s["customBindings"] == json!([]) && s["bindings"]["renameChat"] == original
  })?;
  win.action("openThread", json!(["build"]));
  win.until("project", |s| s["chat"]["loaded"] == true && s["sidebar"]["local"][0]["name"] == "Atlas")?;
  let pinned = win.state["sidebar"]["local"][0]["pinned"].clone();
  let chats = win.state["pinnedThreadIds"].clone();
  let cwd = win.state["chat"]["thread"]["cwd"].clone();
  for value in [!pinned.as_bool().unwrap(), pinned.as_bool().unwrap()] {
    win.action("togglePinnedProject", json!([cwd]));
    win.until("toggle project", |s| s["sidebar"]["local"][0]["pinned"] == value)?;
    assert_eq!(win.state["pinnedThreadIds"], chats);
    assert_eq!(win.state["activeThreadId"], "build");
  }
  Ok(())
}

#[test]
fn removing_a_project_keeps_pinned_chats_and_undo_restores_the_group() -> Result<()> {
  let temp = tempfile::tempdir()?;
  let profile = temp.path().join("profile");
  fixture::prepare(&profile)?;
  let backend = Backend::start(profile, temp.path().to_owned(), "light", true)?;
  let mut win = Window::new(&backend);
  win.ready()?;
  win.action("openThread", json!(["build"]));
  win.until("project read", |s| {
    s["chat"]["loaded"] == true && s["sidebar"]["local"][0]["name"] == "Atlas"
  })?;
  let atlas = win.state["sidebar"]["local"][0]["id"].clone();
  let pinned = |s: &Value| {
    s["sidebar"]["pinnedThreads"].as_array().is_some_and(|rows| rows.iter().any(|t| t["id"] == "build"))
  };
  if !pinned(&win.state) {
    win.action("togglePinnedThread", json!(["build"]));
    win.until("pin chat", pinned)?;
  }
  win.action("hideProject", json!([atlas, true, "sidebar"]));
  let visible = |s: &Value| {
    s["sidebar"]["local"].as_array().is_some_and(|rows| rows.iter().any(|p| p["id"] == atlas))
  };
  win.until("hide project", |s| {
    !visible(s)
      && s["toasts"].as_array().is_some_and(|toasts| {
        toasts.last().is_some_and(|t| t["message"] == "Project removed from sidebar")
      })
  })?;
  assert!(pinned(&win.state));
  let undo = win.state["toasts"].as_array().unwrap().last().unwrap();
  assert_eq!(undo["action"]["label"], "Undo");
  win.action("toastAction", json!([undo["id"]]));
  win.until("undo removal", visible)?;
  assert!(pinned(&win.state));
  assert_eq!(win.state["activeThreadId"], "build");
  assert_eq!(win.state["chat"]["thread"]["cwd"], "D:/Atlas");
  Ok(())
}

#[test]
fn moving_a_chat_does_not_change_workspace_and_can_be_undone() -> Result<()> {
  let temp = tempfile::tempdir()?;
  let root = temp.path().join("profile");
  fixture::prepare(&root)?;
  let backend = Backend::start(root, temp.path().to_owned(), "light", true)?;
  let mut win = Window::new(&backend);
  win.ready()?;
  win.action("openThread", json!(["build"]));
  win.until("read", |s| s["activeThreadId"] == "build" && s["chat"]["loaded"] == true)?;
  let args = json!([{"id":"build","cwd":"D:/Atlas"}]);
  win.client.call("workspaceId", args.clone(), "workspace-original");
  win.until("original workspace", |s| s["workspace-original"].is_string())?;
  let target = win.state["sidebar"]["destinations"]
    .as_array()
    .unwrap()
    .iter()
    .find(|row| row["name"] == "Field Notes")
    .context("Field Notes")?["id"]
    .clone();
  win.action("moveChat", json!(["build", target]));
  win.until("move", |s| {
    s["sidebarEdits"]["moves"]["build"]["id"] == target && s["toasts"][0]["action"]["label"] == "Undo"
  })?;
  assert_eq!(win.state["chat"]["thread"]["cwd"], "D:/Atlas");
  win.client.call("workspaceId", args, "workspace-new");
  win.until("same grant", |s| s["workspace-new"].is_string())?;
  assert_eq!(win.state["workspace-new"], win.state["workspace-original"]);
  win.action("toastAction", json!([win.state["toasts"][0]["id"]]));
  win.until("undo", |s| s["sidebarEdits"]["moves"]["build"].is_null())?;
  win.client.call("asMarkdown", json!([]), "markdown");
  win.until("export", |s| {
    s["markdown"].as_str().is_some_and(|v| v.starts_with("## User\n") && v.contains("## Assistant\n"))
  })?;
  Ok(())
}

#[test]
fn worktree_action_forks_after_the_fixture_reports_success() -> Result<()> {
  let temp = tempfile::tempdir()?;
  let root = temp.path().join("profile");
  fixture::prepare(&root)?;
  let backend = Backend::start(root, temp.path().to_owned(), "light", true)?;
  let mut win = Window::new(&backend);
  win.ready()?;
  win.action("openThread", json!(["build"]));
  win.until("read", |s| s["activeThreadId"] == "build" && s["chat"]["loaded"] == true)?;
  win.client.call("worktree", json!(["build", "codex/new-work"]), "worktree");
  win.until("worktree response", |s| {
    s["worktree"].is_string() && s["activeThreadId"].as_str().is_some_and(|v| v.starts_with("branch-"))
  })?;
  assert!(win.state["worktree"].as_str().unwrap().ends_with("/worktrees/Atlas-codex-new-work"));
  assert_eq!(win.state["chat"]["thread"]["forkedFromId"], "build");
  assert_eq!(win.state["chat"]["thread"]["cwd"], win.state["worktree"]);
  Ok(())
}

#[test]
fn visible_activity_and_branch_keep_the_original_turn_reference() -> Result<()> {
  let temp = tempfile::tempdir()?;
  let root = temp.path().join("profile");
  fixture::prepare(&root)?;
  let backend = Backend::start(root, temp.path().to_owned(), "light", true)?;
  let mut win = Window::new(&backend);
  win.ready()?;
  win.action("openThread", json!(["activity"]));
  win.until("activity", |s| s["activeThreadId"] == "activity" && s["chat"]["loaded"] == true)?;
  let turn = &win.state["turns"]["changed"][0][1];
  assert_eq!(turn["items"][0]["text"], "请检查缓存键，修复后跑一遍构建。");
  let entries = turn["items"][1]["entries"].as_array().unwrap();
  assert_eq!(entries.len(), 3);
  assert!(entries[1]["command"].as_str().unwrap().contains("\r\n  Get-Content $script"));
  assert_eq!(turn["changes"][0]["added"], 1);
  assert!(!turn.to_string().contains("must stay out"));
  assert!(!turn.to_string().contains("fixture only"));
  win.client.call("replyAction", json!(["copy", "activity", 0, "work"]), "copied");
  win.until("copy complete reply", |s| {
    s["copied"].as_str().is_some_and(|v| v.contains("缓存键") && v.contains("8.1"))
  })?;
  win.client.call("replyAction", json!(["branch", "activity", 0, "work"]), "fork");
  win.until("branch", |s| {
    s["fork"].as_str().is_some_and(|v| v.starts_with("branch-")) && s["activeThreadId"] == s["fork"]
  })?;
  assert_eq!(win.state["turns"]["length"], 1);
  assert_eq!(win.state["chat"]["thread"]["forkedFromId"], "activity");
  Ok(())
}

#[test]
fn plus_menu_and_project_branch_follow_the_selected_context() -> Result<()> {
  let temp = tempfile::tempdir()?;
  let root = temp.path().join("profile");
  fixture::prepare(&root)?;
  let backend = Backend::start(root, temp.path().to_owned(), "light", true)?;
  let mut win = Window::new(&backend);
  win.ready()?;
  win.client.call("additions", json!([]), "additions");
  win.until("menu", |s| s["additions"].is_object())?;
  let additions = &win.state["additions"];
  assert_eq!(additions["agents"][0]["prompt"], "@build-audit ");
  assert_eq!(additions["plugins"][0]["name"], "Spreadsheets");
  assert_eq!(additions["chats"][0]["prompt"], "Chat: 检查构建日志 ");
  assert_eq!(win.state["sidebar"]["local"][0]["name"], "Atlas");
  win.client.call("workspaceGit", json!(["D:/Atlas", true]), "git");
  win.until("branch", |s| s["git"]["branch"] == "main")?;
  assert_eq!(win.state["git"]["inside"], true);
  Ok(())
}

#[test]
fn active_plan_goal_steering_and_queue_follow_the_thread() -> Result<()> {
  let temp = tempfile::tempdir()?;
  let root = temp.path().join("profile");
  fixture::prepare(&root)?;
  let backend = Backend::start(root, temp.path().to_owned(), "light", true)?;
  let mut win = Window::new(&backend);
  win.ready()?;
  win.action("openThread", json!(["progress"]));
  win.until("plan with changes", |s| {
    s["progress"]["count"] == 1 && s["chat"]["goal"]["timeUsedSeconds"] == 123
  })?;
  assert_eq!(
    win.state["progress"],
    json!({"current":1,"count":1,"added":2,"deleted":1,"elapsed":"2m 3s"})
  );
  assert_eq!(win.state["canSwitchAgent"], false);
  win.action("goal", json!([{"status":"paused"},"progress"]));
  win.until("paused goal", |s| s["chat"]["goal"]["status"] == "paused")?;
  assert_eq!(win.state["chat"]["goal"]["tokenBudget"], 8000);
  win.action("goal", json!([{"objective":"缓存测试\n复测","tokenBudget":3200},"progress"]));
  win.until("updated goal", |s| s["chat"]["goal"]["objective"] == "缓存测试\n复测")?;
  assert_eq!(win.state["chat"]["goal"]["tokenBudget"], 3200);
  win.action("compose", json!(["thread:progress",{"text":"请保留原有缓存"}]));
  win.until("steer echo", |s| s["turns"]["changed"].to_string().contains("请保留原有缓存"))?;
  win.action("compose", json!(["thread:progress",{"text":"再跑一遍"},{"steer":false}]));
  win.until("queued", |s| s["queue"][0]["text"] == "再跑一遍")?;
  assert_eq!(win.state["turns"]["length"], 1);
  win.action("removeQueuedMessage", json!(["progress", win.state["queue"][0]["id"]]));
  win.until("unqueued", |s| s["queue"] == json!([]))?;
  win.action("goal", json!([null, "progress"]));
  win.until("cleared", |s| s["chat"]["goal"].is_null() && s["chat"]["plan"].is_null())?;
  win.action("openThread", json!(["build"]));
  win.until("next thread", |s| s["activeThreadId"] == "build" && s["chat"]["loaded"] == true)?;
  assert_eq!(win.state["progress"]["count"], 0);
  Ok(())
}

#[test]
fn archive_tabs_group_search_paginate_refresh_and_restore_in_place() -> Result<()> {
  let temp = tempfile::tempdir()?;
  let profile = temp.path().join("profile");
  fixture::prepare(&profile)?;
  let backend = Backend::start(profile, temp.path().to_owned(), "light", true)?;
  let mut win = Window::new(&backend);
  win.ready()?;
  let section =
    |w: &Window, id: &str| w.action("ui", json!([{"settingsOpen":true,"settingsSection":id}]));
  let history = |w: &Window, action: &str, value: Value| w.action("history", json!([action, value]));
  section(&win, "archived");
  win.until("first archive page", |s| s["history"]["count"] == 87 && s["history"]["loading"] == false)?;
  assert_eq!(win.state["history"]["pages"], 3);
  assert_eq!(win.state["history"]["visible"][0]["count"], 57);
  assert_eq!(win.state["history"]["visible"][0]["rows"].as_array().unwrap().len(), 40);
  history(&win, "page", json!(2));
  win.until("last page", |s| s["history"]["page"] == 2)?;
  assert_eq!(win.state["history"]["start"], 80);
  assert_eq!(win.state["history"]["end"], 87);
  history(&win, "search", json!("  d:/FIELD NoTeS "));
  win.until("search path", |s| s["history"]["count"] == 30 && s["history"]["page"] == 0)?;
  history(&win, "search", json!(""));
  let project = win.state["history"]["visible"][0]["project"]["id"].clone();
  history(&win, "project", project);
  win.until("project filter", |s| s["history"]["selected"].is_object() && s["history"]["count"] == 30)?;
  history(&win, "tab", json!("kimi"));
  history(&win, "tab", json!("codex"));
  history(&win, "tab", json!("kimi"));
  win.until("rapid tab switches", |s| {
    s["history"]["runtime"] == "kimi" && s["history"]["loading"] == false && s["history"]["count"] == 5
  })?;
  assert!(win.state["history"]["selected"].is_null());
  history(&win, "search", json!("Markdown"));
  win.until("single result", |s| s["history"]["count"] == 1)?;
  assert_eq!(win.state["history"]["visible"][0]["rows"][0]["id"], "kimi:md");
  history(&win, "restore", json!("kimi:md"));
  win.until("local restoration", |s| s["history"]["count"] == 0 && s["history"]["busy"].is_null())?;
  history(&win, "tab", json!("codex"));
  win.until("original archive", |s| s["history"]["count"] == 87 && s["history"]["loading"] == false)?;
  assert_eq!(win.state["history"]["visible"][0]["rows"][0]["nativeArchive"], true);
  history(&win, "restore", json!("rel"));
  win.until("native restoration", |s| s["history"]["count"] == 86 && s["history"]["busy"].is_null())?;
  history(&win, "reload", Value::Null);
  let id = win.state["sidebar"]["local"][0]["id"].clone();
  win.action("hideProject", json!([id, true]));
  section(&win, "removed-projects");
  win.until("hidden projects", |s| s["history"]["removed"] == true && s["history"]["count"] == 1)?;
  let hidden = win.state["history"]["visible"][0]["rows"][0]["id"].clone();
  win.action("setSidebarEdit", json!(["hiddenProjects", hidden, null]));
  win.until("restore to sidebar", |s| {
    s["history"]["count"] == 0
      && s["sidebar"]["local"].as_array().is_some_and(|ps| ps.iter().any(|p| p["id"] == id))
  })?;
  section(&win, "general");
  win.until("release archive", |s| s["history"].is_null())?;
  Ok(())
}

#[test]
fn open_send_search_archive_and_reopen() -> Result<()> {
  let temp = tempfile::tempdir()?;
  let root = temp.path().join("profile");
  fixture::prepare(&root)?;
  let backend = Backend::start(root.clone(), temp.path().to_owned(), "light", true)?;
  let mut win = Window::new(&backend);
  win.ready()?;
  win.action("openThread", json!(["build"]));
  win.until("read", |s| s["activeThreadId"] == "build" && s["chat"]["loaded"] == true)?;
  win.action("sendMessage", json!(["Hello", [], []]));
  win.until("turn", |s| {
    s["turns"]["length"] == 2
      && s["chat"]["activeTurnId"].is_null()
      && s["turns"]["changed"].to_string().contains("已收到测试消息")
  })?;
  win.action("sendMessage", json!(["Second message", [], []]));
  win.until("second turn", |s| {
    s["turns"]["length"] == 3
      && s["chat"]["activeTurnId"].is_null()
      && s["turns"]["changed"].to_string().contains("已收到测试消息")
  })?;
  win.action("setSearchTerm", json!(["文档"]));
  win.until("search", |s| s["searchTerm"] == "文档")?;
  win.action("setSearchTerm", json!([""]));
  win.action("archiveThread", json!(["docs"]));
  win.until("archive", |s| s["chatVisibilityRevision"].as_i64().unwrap_or(0) > 0)?;
  win.action("ui", json!([{"settingsOpen":true,"settingsSection":"archived"}]));
  win.until("history", |s| {
    s["history"]["runtime"] == "codex"
      && s["history"]["loading"] == false
      && s["history"]["visible"][0]["rows"][0]["id"] == "docs"
  })?;
  assert_eq!(win.state["history"]["pages"], 3);
  win.action("history", json!(["restore", "docs"]));
  win.until("restore", |s| s["chatVisibilityRevision"].as_i64().unwrap_or(0) > 1)?;
  win.action("ui", json!([{"theme":"dark","language":"en-US","settingsOpen":false}]));
  win.until("theme", |s| s["dark"] == true)?;
  drop(win);
  drop(backend);
  ensure!(
    preferences::read(&root.join("renderer-prefs.json"))?["ui.theme"] == "dark",
    "Preference not flushed at exit"
  );
  let backend = Backend::start(root, temp.path().to_owned(), "light", true)?;
  let mut win = Window::new(&backend);
  win.ready()?;
  ensure!(
    win.state["ui"]["language"] == "en-US" && win.state["dark"] == true,
    "Restart did not restore preferences"
  );
  Ok(())
}

#[test]
fn review_and_files_use_the_open_workspace() -> Result<()> {
  let temp = tempfile::tempdir()?;
  let root = temp.path().join("profile");
  fixture::prepare(&root)?;
  let backend = Backend::start(root, temp.path().to_owned(), "light", true)?;
  let mut win = Window::new(&backend);
  win.ready()?;
  win.action("openThread", json!(["build"]));
  win.until("thread opened", |s| s["chat"]["loaded"] == true)?;
  win.action("selectPanel", json!(["review"]));
  win.until("panel selection", |s| s["ui"]["rightOpen"] == true && s["ui"]["rightTab"] == "review")?;
  win.until("panel actions and suggestions", |s| {
    s["suggested"][0]["name"].is_string() && s["panelActions"]["empty"][0]["kind"] == "review"
  })?;
  assert_eq!(win.state["panelActions"]["empty"][1]["kind"], "terminal");
  assert_eq!(win.state["panelActions"]["menu"][1]["kind"], "files");
  assert!(win.state["panelActions"]["menu"][1]["hint"].is_string());
  assert_eq!(win.state["suggested"][0]["full"], "D:/Atlas/README.md");
  win.client.call("review", json!([]), "changes");
  win.until("review", |s| s["changes"].is_object())?;
  ensure!(win.state["panelRequest"].is_null(), "Selecting a native panel queued another open request");
  let changes = &win.state["changes"];
  ensure!(changes["unstaged"][0]["added"] == 2 && changes["staged"][0]["deleted"] == 1, "Hunk counts");
  ensure!(changes["branch"] == "main" && changes["untracked"][0]["path"] == "README.md", "Git state");
  win.action("ui", json!([{"outputsOpen":true}]));
  win.until("outputs", |s| s["outputGit"]["valid"] == true && s["files"]["sources"].is_array())?;
  win.action("ui", json!([{"outputsOpen":false}]));
  win.until("outputs closed", |s| s["outputGit"].is_null() && s["ui"]["outputsOpen"] == false)?;
  win.client.call("panelAgents", json!([]), "agents");
  win.until("agents", |s| s["agents"].is_array())?;
  let path = "D:/Atlas/docs/build.md";
  win.client.call("api", json!(["rpc","fs/writeFile",{"path":path,"content":"重新构建"}]), "written");
  win.until("write", |s| s["written"].is_object())?;
  win.client.call("api", json!(["rpc","fs/readFile",{"path":path}]), "opened");
  win.until("read", |s| s["opened"]["content"] == "重新构建")?;
  Ok(())
}

#[test]
fn browser_sign_in_can_be_cancelled_without_external_navigation() -> Result<()> {
  let temp = tempfile::tempdir()?;
  let root = temp.path().join("profile");
  fixture::prepare(&root)?;
  let backend = Backend::start(root, temp.path().to_owned(), "light", true)?;
  let mut win = Window::new(&backend);
  win.ready()?;
  win.action("startChatgptLogin", json!([]));
  win.until("waiting for browser", |s| s["loginStatus"] == "waiting" && s["loginId"] == "demo-login")?;
  win.action("cancelChatgptLogin", json!([]));
  win.until("login cancelled", |s| s["loginStatus"] == "idle" && s["loginId"].is_null())?;
  ensure!(win.state["loginError"].is_null());
  Ok(())
}

#[test]
fn disabled_providers_do_not_need_codex_or_any_logins() -> Result<()> {
  let temp = tempfile::tempdir()?;
  let profile = temp.path().join("profile");
  preferences::write(
    &profile.join("renderer-prefs.json"),
    &json!({"community.providers":{
      "codex":"disabled","claude":"disabled","kimi":"disabled","antigravity":"disabled"
    }}),
  )?;
  let backend = Backend::start(profile, temp.path().to_owned(), "light", false)?;
  let mut win = Window::new(&backend);
  win.ready()?;
  ensure!(win.state["codexOffline"] == true && win.state["connected"] == json!([]));
  Ok(())
}

#[test]
fn closing_immediately_after_typing_keeps_the_last_draft() -> Result<()> {
  let temp = tempfile::tempdir()?;
  let root = temp.path().join("profile");
  fixture::prepare(&root)?;
  let backend = Backend::start(root.clone(), temp.path().to_owned(), "light", true)?;
  let mut win = Window::new(&backend);
  win.ready()?;
  let key = win.state["composerKey"].clone();
  for i in 1..=12 {
    win.action("draft", json!([key,{"text":format!("窗口关闭前 {i}")}]));
  }
  drop(win);
  backend.shutdown();
  let saved = preferences::read(&root.join("native-drafts.json"))?;
  ensure!(saved.to_string().contains("窗口关闭前 12"));
  Ok(())
}

#[test]
fn separate_window_modes_and_persistent_drafts() -> Result<()> {
  let temp = tempfile::tempdir()?;
  let profile = temp.path().join("profile");
  fixture::prepare(&profile)?;
  let backend = Backend::start(profile.clone(), temp.path().to_owned(), "light", true)?;
  let mut win = Window::new(&backend);
  win.ready()?;
  let mode = win.state["mode"].clone();
  let (client, stream) = backend.connect("quick");
  let mut quick = Window { client, stream, state: json!({}) };
  quick.ready()?;
  ensure!(quick.state["mode"] == "chatgpt");
  win.action("openThread", json!(["build"]));
  win.until("load draft", |s| s["composerKey"] == "thread:build" && s["chat"]["loaded"] == true)?;
  ensure!(win.state["mode"] == mode);
  win.client.call("complete", json!(["skill", "release"]), "suggestions");
  win.until("skill", |s| s["suggestions"][0]["name"] == "release-notes")?;
  let draft = json!({"text":"核对构建","mentions":[win.state["suggestions"][0]],"images":["D:/Atlas/build.png"],"files":["D:/Atlas/build.md"]});
  win.action("draft", json!(["thread:build", draft]));
  win.action("openThread", json!(["docs"]));
  win.until("new draft", |s| s["composerKey"] == "thread:docs" && s["draft"]["text"] == "")?;
  quick.action("openThread", json!(["build"]));
  quick.until("shared draft", |s| s["composerKey"] == "thread:build")?;
  assert_eq!(quick.state["draft"]["text"], draft["text"]);
  assert_eq!(quick.state["draft"]["files"], draft["files"]);
  assert_eq!(quick.state["mode"], "chatgpt");
  quick.action("draft", json!(["thread:build", null]));
  quick.action("openThread", json!(["docs"]));
  quick.until("leave cleared draft", |s| s["composerKey"] == "thread:docs")?;
  win.action("openThread", json!(["build"]));
  win.until("cleared draft", |s| s["composerKey"] == "thread:build")?;
  assert_eq!(win.state["draft"]["text"], "");
  assert_eq!(win.state["draft"]["files"], json!([]));
  win.action("draft", json!(["thread:build", draft]));
  drop(quick);
  drop(win);
  drop(backend);
  ensure!(!preferences::read(&profile.join("renderer-prefs.json"))?.to_string().contains("核对构建"));
  let backend = Backend::start(profile.clone(), temp.path().to_owned(), "light", true)?;
  let mut win = Window::new(&backend);
  win.ready()?;
  win.action("openThread", json!(["build"]));
  win.until("restore draft", |s| s["composerKey"] == "thread:build" && s["chat"]["loaded"] == true)?;
  ensure!(
    win.state["draft"]["text"] == "核对构建"
      && win.state["draft"]["mentions"][0]["name"] == "release-notes"
      && win.state["draft"]["files"] == draft["files"]
  );
  win.action("compose", json!(["thread:build", win.state["draft"]]));
  win.until("submit", |s| s["turns"]["length"] == 2 && s["chat"]["activeTurnId"].is_null())?;
  drop(win);
  drop(backend);
  ensure!(preferences::read(&profile.join("native-drafts.json"))?.as_object().unwrap().is_empty());
  Ok(())
}

#[test]
fn previewing_a_model_in_an_existing_thread_keeps_its_history_and_draft() -> Result<()> {
  let temp = tempfile::tempdir()?;
  let root = temp.path().join("profile");
  fixture::prepare(&root)?;
  let backend = Backend::start(root, temp.path().to_owned(), "light", true)?;
  let mut win = Window::new(&backend);
  win.ready()?;
  win.action("ui", json!([{"followAgentTheme":true}]));
  win.action("openThread", json!(["build"]));
  win.until("transferable thread", |s| {
    s["activeThreadId"] == "build"
      && s["canSwitchAgent"] == true
      && s["modelsByRuntime"]["kimi"][0]["model"].is_string()
  })?;
  let draft = win.state["composerKey"].clone();
  for (model, runtime) in [("kimi-for-coding", "kimi"), ("sonnet", "claude"), ("gpt-5.4", "codex")] {
    win.action("setModel", json!([model, runtime]));
    win.until("agent preview", |s| s["agentTheme"] == runtime && s["model"] == model)?;
    assert_eq!(win.state["activeThreadId"], "build");
    assert_eq!(win.state["turns"]["length"], 1);
    assert!(win.state["running"].as_array().unwrap().is_empty());
    assert_eq!(win.state["composerKey"], draft);
    assert_eq!(win.state["threadAgent"], "codex");
    assert!(win.state["historyStatus"].is_null());
    assert!(win.state["chat"]["syncing"].is_null());
    assert!(win.state["waiting"].is_null());
    assert_eq!(
      win.state["chat"]["handoffTarget"],
      if runtime == "codex" { Value::Null } else { json!(runtime) }
    );
  }
  Ok(())
}

#[test]
fn native_handoffs_import_once_and_replay_one_visible_conversation() -> Result<()> {
  let temp = tempfile::tempdir()?;
  let profile = temp.path().join("profile");
  fixture::prepare(&profile)?;
  let path = profile.join("renderer-prefs.json");
  let mut prefs = preferences::read(&path)?;
  prefs["community.providers"]["antigravity"] = json!("enabled");
  prefs["ui.followAgentTheme"] = json!(true);
  preferences::write(&path, &prefs)?;
  let backend = Backend::start(profile.clone(), temp.path().to_owned(), "light", true)?;
  let mut win = Window::new(&backend);
  win.ready()?;
  win.action("openThread", json!(["build"]));
  win.until("root", |s| {
    s["activeThreadId"] == "build"
      && s["canSwitchAgent"] == true
      && s["modelsByRuntime"]["antigravity"][0]["model"].is_string()
  })?;
  let steps = [
    ("kimi-for-coding", "kimi", "先检查依赖"),
    ("kimi-for-coding", "kimi", "复查缓存"),
    ("sonnet", "claude", "核对日志"),
    ("gemini", "antigravity", "查看测试"),
    ("gpt-5.4", "codex", "汇总结果"),
    ("kimi-for-coding", "kimi", "检查修复"),
    ("sonnet", "claude", "检查改动"),
    ("gemini", "antigravity", "检查日志"),
    ("gpt-5.4", "codex", "最终验收"),
  ];
  for (i, (model, runtime, prompt)) in steps.into_iter().enumerate() {
    if win.state["runtime"] != runtime {
      win.action("setModel", json!([model, runtime]));
      win.until("agent selection", |s| s["model"] == model && s["agentTheme"] == runtime)?;
    }
    let key = format!("sent-{i}");
    win.client.call("compose", json!(["thread:build",{"text":prompt}]), &key);
    win.until("agent reply", |s| s.get(&key).is_some() && s["chat"]["activeTurnId"].is_null())?;
    ensure!(
      win.state["turns"]["length"] == i + 2 && win.state["threadAgent"] == runtime,
      "Unexpected handoff to {runtime} at {i}: {} / {} / {}",
      win.state["threadAgent"],
      win.state["turns"]["length"],
      win.state["toasts"]
    );
    assert_eq!(win.state["activeThreadId"], "build");
    assert_eq!(win.state["composerKey"], "thread:build");
    assert_eq!(win.state["agentTheme"], runtime);
    assert_eq!(win.state["chat"]["error"], Value::Null);
  }
  let mut next = Window::new(&backend);
  next.ready()?;
  next.action("openThread", json!(["build"]));
  next.until("replay after reopening", |s| {
    s["activeThreadId"] == "build" && (s["chat"]["loaded"] == true || s["chat"]["error"].is_string())
  })?;
  assert_eq!(next.state["chat"]["error"], Value::Null, "{}", next.state["toasts"]);
  assert_eq!(next.state["turns"]["length"], steps.len() + 1);
  let visible = next.state["turns"]["changed"].to_string();
  for (_, _, prompt) in steps {
    ensure!(visible.contains(prompt), "Missing replay for {prompt}");
  }
  assert_eq!(next.state["agentTheme"], "codex");
  let folder = profile.join("conversation-links-v2");
  let entries = std::fs::read_dir(&folder)?
    .filter_map(|entry| entry.ok().map(|e| e.path()))
    .filter(|path| path.extension().is_some_and(|s| s == "json"))
    .collect::<Vec<_>>();
  assert_eq!(entries.len(), 1);
  let record = preferences::read(&entries[0])?;
  let link = &record["link"];
  assert_eq!(record["root"], "build");
  assert!(record["pending"].is_null());
  assert_eq!(link["sessions"]["codex"], "build");
  assert_eq!(link["sessions"].as_object().unwrap().len(), 4);
  assert_eq!(link["active"], "codex");
  assert_eq!(link["cursors"]["codex"]["through"], steps.len() + 1);
  assert_eq!(link["cursors"]["codex"]["count"], 3);
  for part in link["hops"].as_array().unwrap() {
    assert_eq!(part["sessionId"], link["sessions"][part["runtime"].as_str().unwrap()]);
    assert_eq!(part["nativeSync"], true);
  }
  for (_, _, prompt) in steps {
    assert!(!record.to_string().contains(prompt));
  }
  Ok(())
}

#[test]
fn theme_tracks_the_selected_agent_and_respects_user_preferences() -> Result<()> {
  let temp = tempfile::tempdir()?;
  let profile = temp.path().join("profile");
  fixture::prepare(&profile)?;
  let file = profile.join("renderer-prefs.json");
  let mut prefs = preferences::read(&file)?;
  prefs["community.providers"]["antigravity"] = json!("enabled");
  prefs["ui.followAgentTheme"] = json!(false);
  preferences::write(&file, &prefs)?;
  let backend = Backend::start(profile.clone(), temp.path().to_owned(), "light", true)?;
  let mut win = Window::new(&backend);
  win.ready()?;
  win.until("runtime catalog", |s| s["modelsByRuntime"]["kimi"][0]["model"].is_string())?;
  ensure!(win.state["agentTheme"].is_null());
  win.action("ui", json!([{"followAgentTheme":true}]));
  win.until("first paint", |s| s["agentTheme"] == "codex")?;
  for id in ["kimi", "claude", "antigravity", "codex", "kimi"] {
    win.action("setRuntime", json!([id]));
    win.until("switch agent", |s| s["runtime"] == id && s["agentTheme"] == id)?;
  }
  win.action("preference", json!(["appearance.reduceMotion", "on"]));
  win.action("ui", json!([{"theme":"dark"}]));
  win.until("dark and reduced motion", |s| {
    s["dark"] == true && s["preferences"]["appearance.reduceMotion"] == "on"
  })?;
  drop(win);
  drop(backend);
  let backend = Backend::start(profile, temp.path().to_owned(), "light", true)?;
  let mut win = Window::new(&backend);
  win.ready()?;
  ensure!(win.state["agentTheme"] == "kimi" && win.state["dark"] == true);
  ensure!(win.state["preferences"]["appearance.reduceMotion"] == "on");
  win.action("ui", json!([{"followAgentTheme":false}]));
  win.until("disabled", |s| s["agentTheme"].is_null())?;
  win.action("setRuntime", json!(["codex"]));
  win.until("untinted", |s| s["runtime"] == "codex")?;
  ensure!(win.state["agentTheme"].is_null());
  Ok(())
}

#[test]
#[ignore = "requires an installed Codex CLI; checks initialisation only"]
fn live_two_windows_prepare_the_same_server_before_reading_models() -> Result<()> {
  ensure!(
    std::env::var_os("CODEX_CLI_PATH")
      .map(std::path::PathBuf::from)
      .is_some_and(|p| p.is_absolute() && p.is_file()),
    "Set CODEX_CLI_PATH to the installed CLI before running the preparation test"
  );
  let temp = tempfile::tempdir()?;
  let profile = temp.path().join("profile");
  preferences::write(
    &profile.join("renderer-prefs.json"),
    &json!({"community.providers":{
      "codex":"enabled","claude":"disabled","kimi":"disabled","antigravity":"disabled"
    }}),
  )?;
  let home = dirs::home_dir().context("No home folder")?;
  let backend = Backend::start(profile, home, "light", false)?;
  let mut first = Window::new(&backend);
  let mut second = Window::new(&backend);
  for win in [&first, &second] {
    win.client.call("api", json!(["agentRuntimePrepare", "codex"]), "prepared");
  }
  for win in [&mut first, &mut second] {
    win.until("initialization handshake", |s| s["prepared"] == true && s["status"] == "ready")?;
    win.client.call("api", json!(["rpc","model/list",{"limit":1}]), "probe");
    win.until("immediate read", |s| s["probe"]["data"].is_array())?;
  }
  assert_eq!(first.state["binary"], second.state["binary"]);
  assert_eq!(first.state["codexHome"], second.state["codexHome"]);
  Ok(())
}

#[test]
#[ignore = "requires an installed Codex CLI; performs only read operations"]
fn live_codex_read_only() -> Result<()> {
  let temp = tempfile::tempdir()?;
  let profile = temp.path().join("profile");
  preferences::write(
    &profile.join("renderer-prefs.json"),
    &json!({"community.providers":{
      "codex":"enabled","claude":"disabled","kimi":"disabled","antigravity":"disabled"
    }}),
  )?;
  let home = dirs::home_dir().context("No home folder")?;
  let backend = Backend::start(profile, home, "light", false)?;
  let mut win = Window::new(&backend);
  win.ready()?;
  ensure!(win.state["codexOffline"] != true, "App server offline");
  let source = tempfile::tempdir_in(env!("OUT_DIR"))?;
  let scratch = source.path();
  let path = scratch.join("build.md");
  std::fs::write(&path, "# Atlas\n")?;
  win.client.call("api", json!(["rpc","fs/readDirectory",{"path":scratch}]), "dir");
  win.until("temp directory", |s| s["dir"].is_object() || s["dir"].is_array())?;
  win.client.call("api", json!(["rpc","fs/readFile",{"path":path}]), "sampleFile");
  win.until("temp file", |s| !s["sampleFile"].is_null())?;
  ensure!(crate::workspace_panels::decode(&win.state["sampleFile"]) == "# Atlas\n", "File RPC mismatch");
  win.client.call("api", json!(["rpc","thread/list",{"limit":2,"archived":false}]), "history");
  win.until("models and history", |s| {
    s["history"]["data"].is_array() && s["models"].as_array().is_some_and(|a| !a.is_empty())
  })?;
  if let Some(id) = win.state["history"]["data"][0]["id"].as_str() {
    win.client.call("api", json!(["rpc","thread/read",{"threadId":id,"includeTurns":false}]), "thread");
    win.until("thread metadata", |s| s["thread"]["thread"]["id"].is_string())?;
    ensure!(win.state["thread"]["thread"]["id"] == win.state["history"]["data"][0]["id"]);
  }
  Ok(())
}

#[test]
#[ignore = "requires a working sandbox in the installed CLI and Git"]
fn live_terminal() -> Result<()> {
  let temp = tempfile::tempdir()?;
  let profile = temp.path().join("profile");
  preferences::write(
    &profile.join("renderer-prefs.json"),
    &json!({"community.providers":{
      "codex":"enabled","claude":"disabled","kimi":"disabled","antigravity":"disabled"
    }}),
  )?;
  let home = dirs::home_dir().context("No home folder")?;
  let backend = Backend::start(profile, home, "light", false)?;
  let mut win = Window::new(&backend);
  win.ready()?;
  let source = tempfile::tempdir_in(env!("OUT_DIR"))?;
  let scratch = source.path();
  win.client.call(
    "api",
    json!(["rpc","command/exec",{"command":["git","--version"],"cwd":scratch,"tty":true,
    "streamStdin":true,"streamStdoutStderr":true,"processId":uuid::Uuid::new_v4().to_string(),
    "timeoutMs":12000,"size":{"rows":12,"cols":80}}]),
    "pty",
  );
  win.until("PTY exit", |s| s["pty"]["exitCode"].is_number() || s["ptyUnsupported"] == true)?;
  if win.state["ptyUnsupported"] == true {
    let cmd = crate::ui::strings()["oneShotCommand"]
      .as_array()
      .unwrap()
      .iter()
      .map(|v| if v == "__COMMAND__" { json!("git --version") } else { v.clone() })
      .collect::<Vec<_>>();
    win.client.call(
      "api",
      json!(["rpc","command/exec",{"command":cmd,"cwd":scratch,"timeoutMs":15000}]),
      "oneShot",
    );
    win.until("non-streaming fallback", |s| s["oneShot"]["exitCode"].is_number())?;
    ensure!(
      win.state["oneShot"]["exitCode"] == 0
        && win.state["oneShot"]["stdout"].as_str().is_some_and(|s| s.contains("git version")),
      "Terminal fallback failed"
    );
    println!("command/exec verified with the one-shot shell");
  } else {
    ensure!(win.state["pty"]["exitCode"] == 0 && win.state["ptyOutput"] == true, "PTY output missing");
    println!("command/exec verified with PTY streaming");
  }
  Ok(())
}

#[test]
#[ignore = "requires an installed CLI and Git, reads only a disposable repository"]
fn live_git_review() -> Result<()> {
  let temp = tempfile::tempdir()?;
  let profile = temp.path().join("profile");
  preferences::write(
    &profile.join("renderer-prefs.json"),
    &json!({"community.providers":{
      "codex":"enabled","claude":"disabled","kimi":"disabled","antigravity":"disabled"
    }}),
  )?;
  let source = tempfile::tempdir_in(env!("OUT_DIR"))?;
  let cwd = source.path();
  let git = |args: &[&str]| -> Result<()> {
    let output = crate::locator::command("git").current_dir(cwd).args(args).output()?;
    ensure!(output.status.success(), "Cannot prepare isolated Git data");
    Ok(())
  };
  git(&["init", "--quiet"])?;
  let path = cwd.join("构建 记录.md");
  std::fs::write(&path, "Atlas\n")?;
  git(&["add", "--", "构建 记录.md"])?;
  std::fs::write(&path, "Atlas\n第二次构建\n")?;
  std::fs::write(cwd.join("notes.md"), "standalone")?;
  let home = dirs::home_dir().context("No home folder")?;
  let backend = Backend::start(profile, home, "light", false)?;
  let mut win = Window::new(&backend);
  win.ready()?;
  win.action("setCwd", json!([cwd]));
  win.client.call("review", json!([]), "changes");
  win.until("staged, unstaged and untracked", |s| s["changes"].is_object())?;
  let review = &win.state["changes"];
  ensure!(review["status"] == "ready", "Git status unavailable");
  for key in ["staged", "unstaged"] {
    ensure!(
      review[key][0]["path"] == "构建 记录.md" && review[key][0]["added"] == 1,
      "{key} diff mismatch: {:?}, count={}",
      review[key][0]["path"],
      review[key][0]["added"]
    );
  }
  ensure!(review["untracked"][0]["path"] == "notes.md", "Untracked list mismatch");
  Ok(())
}
