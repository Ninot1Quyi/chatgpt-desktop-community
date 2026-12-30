//! Isolated interactive fixture for screenshots and local acceptance tests.
//! Uses the same bridge, store, layout and input handlers as the live app.
use anyhow::{Result, bail};
use serde_json::{Value, json};
use std::collections::VecDeque;

#[derive(Default)]
pub struct Sample {
  #[cfg(feature = "visual-tests")]
  pending_quota: Option<(u64, Value)>,
  #[cfg(feature = "visual-tests")]
  pub pending_sync: Option<(u64, Value)>,
  #[cfg(feature = "visual-tests")]
  writer_shown: bool,
  prepared: std::collections::HashMap<(u64, String), Value>,
  next: u32,
  turns: u64,
  reset_used: bool,
  configuration: Value,
  remote_enabled: bool,
  paired: bool,
  demo_installed: bool,
  demo_kimi: bool,
  update_staged: bool,
  cli_installed: bool,
  skill_disabled: bool,
  goals: std::collections::HashMap<String, Value>,
  sessions: std::collections::HashMap<String, Value>,
  documents: std::collections::HashMap<String, String>,
  extra: Vec<Value>,
}

impl Sample {
  // Hold an automatic refresh until GPUI has captured the pending frame.
  // This exercises the real store and dialog without racing a fixed delay.
  #[cfg(feature = "visual-tests")]
  pub fn quota_step(&mut self, owner: u64, remaining: Option<u8>, outgoing: &mut VecDeque<(u64, Value)>) {
    if let Some(percent) = remaining {
      let (window, id) = self.pending_quota.take().expect("No pending usage check");
      assert!(window == owner && id.is_number());
      outgoing.push_back((owner, json!({"id":id,"data":Self::quota(percent)})));
    } else {
      self.pending_quota = Some((owner, Value::Null));
      outgoing.push_back((owner, json!({"channel":"agent-runtime:usage-changed","data":"antigravity"})));
    }
  }

  #[cfg(feature = "visual-tests")]
  pub fn hold_quota(&mut self, owner: u64, msg: &Value) -> bool {
    if let Some((window, id)) = &mut self.pending_quota
      && *window == owner
      && msg["channel"] == "agent-runtime:account"
      && msg["args"][0]["runtime"] == "antigravity"
    {
      assert!(id.is_null(), "Overlapping usage requests");
      *id = msg["id"].clone();
      return true;
    }
    false
  }

  fn quota(percent: u8) -> Value {
    json!({"ok":true,"result":{"groups":[{"name":"Antigravity","buckets":[{"name":"Gemini","remaining":percent}]}]}})
  }

  pub fn invoke(
    &mut self,
    channel: &str,
    args: &Value,
    outgoing: &mut VecDeque<(u64, Value)>,
    owner: u64,
  ) -> Result<Option<Value>> {
    let request = &args[0];
    #[cfg(feature = "visual-tests")]
    if crate::fixture_background() && std::env::var("COMMUNITY_FIXTURE").as_deref() == Ok("handoff") {
      if channel == "conversations:writer" {
        return Ok(Some(json!({"pid":1234,"desktop":true})));
      }
      if request["method"] == "thread/inject_items" && !self.writer_shown {
        self.writer_shown = true;
        bail!("thread {} already has an active writer", request["params"]["threadId"].as_str().unwrap());
      }
    }
    let atlas = "D:/Atlas";
    let notes = "D:/Field Notes";
    let at = chrono::Utc::now().timestamp();
    let setup = matches!(std::env::var("COMMUNITY_FIXTURE").as_deref(), Ok("cli" | "cli-dark"));
    let signed_out = setup || std::env::var("COMMUNITY_FIXTURE").as_deref() == Ok("login");
    if channel == "appserver:get-status" && crate::fixture_background() {
      return Ok(Some(
        json!({"status":"ready","binary":"D:/Tools/codex.exe","codexHome":"D:/Atlas/.codex"}),
      ));
    }
    if std::env::var("COMMUNITY_FIXTURE").is_ok_and(|v| matches!(v.as_str(), "updates" | "updates-dark"))
    {
      let visual = crate::fixture_background();
      match channel {
        "update:status-get" | "update:check" | "update:install" => {
          if visual {
            return Ok(Some(json!({"status":"none","manualDownload":true})));
          }
          if channel == "update:install" {
            self.update_staged = true;
          }
          let state = json!({"status":if self.update_staged{"downloaded"}else{"available"},"version":"1.2.3","manualDownload":true});
          if channel == "update:status-get" {
            return Ok(Some(state));
          }
          outgoing.push_back((owner, json!({"channel":"update:status","data":state})));
          return Ok(Some(if channel == "update:install" { json!("ok") } else { json!(true) }));
        }
        "provider:status" | "provider:check" => {
          if visual {
            return Ok(Some(json!({
              "codex":{"current":"0.180.0","phase":"error"},
              "kimi":{"current":"2.11.0","latest":"2.11.1","phase":"installing","detail":{"received":29,"total":100}},
              "claude":{"current":"2.1.358","phase":"current"}
            })));
          }
          return Ok(Some(json!({
            "codex":{"current":"0.178.0","latest":"0.179.0","phase":"available"},
            "kimi":{"current":"1.0.0","phase":"current"},
            "claude":{"current":"2.0.0","phase":"current"}
          })));
        }
        "provider:upgrade" => return Ok(Some(json!("busy"))),
        _ => {}
      }
    }
    let row = |id: &str, name: &str, cwd: &str, elapsed: i64| {
      json!({
        "id":id,"name":name,"cwd":cwd,"preview":name,"updatedAt":at-elapsed,"createdAt":at-elapsed,
        "status":{"type":"idle"},"source":"cli"
      })
    };
    let native_archive = || {
      let mut rows =
        vec![row("rel", "检查发布构建", atlas, 86400), row("plan", "整理迭代计划", notes, 128000)];
      if cfg!(test) || std::env::var("COMMUNITY_FIXTURE").as_deref() == Ok("archive") {
        for n in 0..85 {
          rows.push(row(
            &format!("archive-{n}"),
            &format!("核对归档记录 {}", n + 1),
            if n % 3 == 0 { notes } else { atlas },
            200000 + n * 3600,
          ));
        }
      }
      rows
    };
    let mut data = vec![row("build", "检查构建日志", atlas, 12), row("docs", "整理项目文档", atlas, 700)];
    data.extend(self.extra.clone());
    let model = |name: &str| {
      json!({"model":name,"id":name,"displayName":name,"isDefault":true,"defaultReasoningEffort":"high",
      "supportedReasoningEfforts":[{"reasoningEffort":"low"},{"reasoningEffort":"medium"},{"reasoningEffort":"high"},{"reasoningEffort":"xhigh"}]})
    };
    let output = match channel {
      "gs:read" => json!({}),
      // Preview data must not open a browser, launch the editor or change the user's desktop.
      "shell:open-external"
      | "shell:open-editor"
      | "shell:open-path"
      | "shell:show-item"
      | "diagnostics:open-logs" => json!(true),
      "dialog:pick-directory" => Value::Null,
      "agent-runtime:cli-status" => {
        let external = json!({"source":"external","managed":false});
        let managed = json!({"source":"managed","managed":true});
        let missing = json!({"source":"missing","managed":false});
        json!({"ok":true,"result":{
          "codex":if !setup {&external} else if self.cli_installed {&managed} else {&missing},
          "kimi":managed,"claude":external,"antigravity":if setup {&missing} else {&managed}
        }})
      }
      "agent-runtime:prepare" | "agent-runtime:uninstall" if setup && request == "codex" => {
        self.cli_installed = channel == "agent-runtime:prepare";
        outgoing.push_back((
          owner,
          json!({"channel":"agent-runtime:cli-progress","data":{
            "runtime":"codex","done":true,"success":true
          }}),
        ));
        json!({"ok":true,"result":true})
      }
      "agent-runtime:usage-prepare" => json!({"ok":true,"result":true}),
      "agent-runtime:auth-status" if signed_out => json!({"ok":true,"result":{}}),
      "native:agents" => json!([{"name":"build-audit","desc":"检查构建配置"}]),
      "agent-runtime:plugin-targets" => json!({"ok":true,"result":{"targets":[
        {"id":"codex","label":"Codex","available":true,"installed":request["plugin"]["installed"],"description":"在 Codex 中使用此插件"},
        {"id":"kimi","label":"Kimi Code","available":self.demo_installed,"installed":self.demo_kimi,"description":"从本地安装包导入技能"},
        {"id":"claude","label":"Claude Code","available":false,"reason":"未提供兼容的安装包"}
      ]}}),
      "agent-runtime:plugin-install"
        if request["runtime"] == "kimi" && request["plugin"]["installed"] == true =>
      {
        self.demo_kimi = true;
        json!({"ok":true,"result":true})
      }
      "profile:read" => json!({"name":"Atlas","username":"atlas-example"}),
      "agent-runtime:account" if request["runtime"] == "kimi" => json!({"ok":true,"result":{
        "profile":{"username":"Kimi Code account","id":"Atlas"},
        "profileStatus":"not_connected","usage":{
          "summary":{"label":"Weekly limit","limit":100,"remaining":54,"resetInSeconds":196200},
          "limits":[{"label":"5-hour usage limit","limit":100,"remaining":81,"resetInSeconds":10800}],
          "parallel":{"used":1,"remaining":2,"limit":3},
          "boosterWallet":{"status":"STATUS_ACTIVE","balance":{"remainingCents":5800,"totalCents":10000,"currency":"CNY"},
            "monthlyUsed":{"cents":4200},"monthlyChargeLimitEnabled":false,"allowTopup":true},
          "metadata":{"domain":"DOMAIN_KIMI","authenticationMethod":"METHOD_OAUTH"}
        }
      }}),
      "agent-runtime:account" if request["runtime"] == "antigravity" => {
        if request["refresh"] == true && (cfg!(test) || crate::fixture_background()) {
          return Ok(Some(json!({"ok":true,"result":{"groups":[]}})));
        }
        Self::quota(72)
      }
      "agent-runtime:account" => json!({"ok":true,"result":{}}),
      "agent-runtime:auth-status" => {
        json!({"ok":true,"result":{"claude":{"loggedIn":true},"kimi":{"loggedIn":true},"antigravity":{"loggedIn":true}}})
      }
      "agent-runtime:catalog" => json!({"ok":true,"result":{
        "claude":{"id":"claude","available":true,"models":[model("sonnet")]},
        "kimi":{"id":"kimi","available":true,"models":[model("kimi-for-coding")]},
        "antigravity":{"id":"antigravity","available":true,"models":[model("gemini")]}
      }}),
      "claude-history:read" | "kimi-history:read" | "antigravity-history:read" => {
        let runtime = channel.split('-').next().unwrap();
        let id = request["sessionId"].as_str().unwrap();
        if !id.starts_with(&format!("{runtime}:")) {
          bail!("Wrong target history");
        }
        let title = match id {
          "claude:nav" => "修复移动端导航",
          "claude:review" => "审查样式变更",
          "kimi:sync" => "同步产品需求",
          _ => "检查发布构建",
        };
        let value=self.sessions.entry(id.into()).or_insert_with(||json!({
          "thread":row(id,title,atlas,86000),"version":"fixture-1",
          "turns":[exchange("t1","请核对当前项目的进展。","构建与自动化测试已完成，下一步是核对发布说明。")]
        }));
        json!({"ok":true,"result":value})
      }
      "agent-runtime:sync-history" if request["operation"].is_string() => {
        let op = request["operation"].as_str().unwrap();
        let mut transfer = request.clone();
        transfer.as_object_mut().unwrap().remove("operation");
        assert!(self.prepared.insert((owner, op.to_owned()), transfer).is_none());
        json!({"ok":true,"result":{"prepared":op}})
      }
      "agent-runtime:finish-history" => {
        let op = request["operation"].as_str().unwrap();
        let transfer = self.prepared.remove(&(owner, op.to_owned())).unwrap();
        if request["commit"] == true {
          return self.invoke("agent-runtime:sync-history", &json!([transfer]), outgoing, owner);
        }
        json!({"ok":false,"unchanged":true,"error":"Synchronization cancelled"})
      }
      "agent-runtime:sync-history" => {
        if request.get("prompt").is_some() {
          bail!("History sync cannot send a prompt");
        }
        let runtime = request["runtime"].as_str().unwrap();
        self.next += 1;
        let token = request["sessionId"]
          .as_str()
          .map(str::to_owned)
          .unwrap_or_else(|| format!("local-{}", self.next));
        let id = format!("{runtime}:{token}");
        let history = self
          .sessions
          .entry(id.clone())
          .or_insert_with(|| json!({"thread":row(&id,"核对构建流程",atlas,1),"turns":[]}));
        if request["nativeVersion"] != history["version"] {
          bail!("Unexpected native version");
        }
        let turns = history["turns"].as_array_mut().unwrap();
        if request["nativeCount"] != turns.len() {
          bail!("Incorrect native offset");
        }
        for previous in request["nativeHistory"].as_array().unwrap() {
          turns.push(exchange(
            &format!("sync-{}", turns.len()),
            previous["user"].as_str().unwrap(),
            previous["reply"].as_str().unwrap(),
          ));
        }
        let count = turns.len();
        history["version"] = json!(format!("fixture-{}", self.next));
        json!({"ok":true,"result":{"sessionId":token,"turnCount":count,"version":history["version"]}})
      }
      "agent-runtime:send" => {
        let runtime = request["runtime"].as_str().unwrap();
        if !matches!(runtime, "claude" | "kimi" | "antigravity") {
          bail!("Unknown runtime");
        }
        self.next += 1;
        let token = request["sessionId"]
          .as_str()
          .map(str::to_owned)
          .unwrap_or_else(|| format!("local-{}", self.next));
        let id = format!("{runtime}:{token}");
        let prompt = request["prompt"].as_str().unwrap();
        if request.get("nativeHistory").is_some() || prompt.contains("[Community handoff ") {
          bail!("A send cannot contain imported conversation history");
        }
        if prompt == "fail-local-send" {
          return Ok(Some(json!({"ok":false,"error":"Simulated failure"})));
        }
        let mut history = self
          .sessions
          .remove(&id)
          .unwrap_or_else(|| json!({"thread":row(&id,"核对构建流程",atlas,1),"turns":[]}));
        let turns = history["turns"].as_array_mut().unwrap();
        let name = match runtime {
          "kimi" => "Kimi Code",
          "claude" => "Claude Code",
          _ => "Antigravity",
        };
        let response = format!("{name} 已对照 {} 轮历史检查了构建流程。", turns.len());
        turns.push(exchange(&format!("step-{}", turns.len() + 1), prompt, &response));
        history["version"] = json!(format!("fixture-{}", self.next));
        self.sessions.insert(id.clone(), history.clone());
        json!({"ok":true,"result":history})
      }
      "claude-history:list" => json!({"ok":true,"result":{"sessions":[
        row("claude:nav","修复移动端导航",atlas,86500),row("claude:review","审查样式变更",atlas,88000)
      ]}}),
      "antigravity-history:list" => json!({"ok":true,"result":{"sessions":[]}}),
      "kimi-history:list" => {
        json!({"ok":true,"result":{"sessions":[row("kimi:sync","同步产品需求",atlas,90000),
          row("kimi:build","检查发布构建",atlas,120000),row("kimi:search","规划离线搜索",atlas,200000),
          row("kimi:hotkeys","核对键盘快捷键",atlas,290000),row("kimi:md","改进 Markdown 预览",notes,370000),
          row("kimi:scroll","刷新后保持滚动位置",notes,490000)
        ]}})
      }
      "rpc:respond" => json!(true),
      "rpc:request" => {
        let params = &request["params"];
        let id = params["threadId"].as_str().unwrap_or_default();
        let result = match request["method"].as_str().unwrap_or_default() {
          "thread/realtime/listVoices" => {
            json!({"voices":{"defaultV2":"marin","v2":["marin","cedar","coral"]}})
          }
          "config/read" => {
            json!({"config":if self.configuration.is_object(){self.configuration.clone()}else{json!({"desktop":{}})}})
          }
          "config/value/write" if params["mergeStrategy"] == "replace" => {
            self.configuration[params["keyPath"].as_str().unwrap()] = params["value"].clone();
            json!({})
          }
          "hooks/list" => json!({"data":[
            {"cwd":"D:/Atlas","hooks":[
              {"key":"note","eventName":"Stop","command":"echo summary","source":"user"},
              {"key":"format","eventName":"PostToolUse","command":"npm run format","source":"project"},
              {"key":"build","eventName":"SessionStart","pluginId":"Compiler@Demo","command":"npm run build"}]},
            {"cwd":"D:/Field Notes","hooks":[
              {"key":"note","eventName":"Stop","command":"echo summary","source":"user"},
              {"key":"demo","eventName":"Stop","command":"echo complete","source":"project"}]}
          ]}),
          "remoteControl/status/read" | "remoteControl/enable" | "remoteControl/disable" => {
            if request["method"] != "remoteControl/status/read" {
              assert_eq!(params["ephemeral"], false);
              self.remote_enabled = request["method"] == "remoteControl/enable";
            }
            if self.remote_enabled {
              json!({"status":"connected","serverName":"Atlas","environmentId":"atlas-local"})
            } else {
              json!({"status":"disabled"})
            }
          }
          "remoteControl/client/list" if params["environmentId"] == "atlas-local" => {
            if self.paired {
              json!({"data":[{"clientId":"local-sample","deviceModel":"Tablet","deviceType":"Tablet","platform":"Example"}]})
            } else {
              json!({"data":[]})
            }
          }
          "remoteControl/pairing/start" if self.remote_enabled && params["manualCode"] == true => {
            json!({"pairingCode":"fixture-session","manualPairingCode":"ABCD-1234","expiresAt":(at+100)*1000})
          }
          "remoteControl/pairing/status"
            if params["manualPairingCode"] == "ABCD-1234"
              && params["pairingCode"] == "fixture-session" =>
          {
            self.paired = true;
            json!({"claimed":true})
          }
          "remoteControl/client/revoke"
            if params["environmentId"] == "atlas-local" && params["clientId"] == "local-sample" =>
          {
            self.paired = false;
            json!({})
          }
          "skills/config/write" => {
            self.skill_disabled = params["enabled"] != true;
            json!({"effectiveEnabled":!self.skill_disabled})
          }
          "skills/list" if params["cwds"][0].as_str().is_some_and(|s| s != atlas && s != notes) => {
            let home = params["cwds"][0].as_str().unwrap();
            json!({"data":[{"cwd":home,"skills":[
              {"name":"release-notes","enabled":!self.skill_disabled,"interface":{"displayName":"Release notes","shortDescription":"整理发布说明","defaultPrompt":"请整理本次发布说明"},"scope":"user","path":format!("{home}/.codex/skills/release-notes/SKILL.md")},
              {"name":"compiler:build","scope":"user","path":format!("{home}/.codex/skills/compiler/SKILL.md")},
              {"name":"check-build","enabled":true,"shortDescription":"核对项目构建输出","scope":"system","path":format!("{home}/.codex/skills/check-build/SKILL.md")}
            ]}]})
          }
          "skills/list" => json!({"data":[{"skills":[
            {"name":"release-notes","interface":{"displayName":"Release notes","shortDescription":"整理发布说明"},"scope":"user","path":"D:/Atlas/.codex/skills/release-notes/SKILL.md"},
            {"name":"check-build","shortDescription":"核对项目构建输出","scope":"system","path":"D:/Atlas/.codex/skills/check-build/SKILL.md"}
          ]}]}),
          "fuzzyFileSearch" => {
            json!({"files":[{"path":"docs/build.md","name":"build.md"},{"path":"scripts/build.mjs","name":"build.mjs"}]})
          }
          "account/read" => json!({"requiresOpenaiAuth":signed_out,"account":null}),
          "account/login/start" if params["type"] == "chatgpt" => {
            json!({"type":"chatgpt","loginId":"demo-login","authUrl":"https://example.invalid/local-auth"})
          }
          "account/login/cancel" if params["loginId"] == "demo-login" => json!({}),
          "model/list" => json!({"data":[model("gpt-5.4")]}),
          "thread/list" if params["archived"] == true => {
            let mut archived = native_archive();
            archived.retain(|entry| !self.extra.iter().any(|t| t["id"] == entry["id"]));
            json!({"data":archived})
          }
          "thread/list" => json!({"data":data}),
          "thread/read" if self.sessions.contains_key(id) => json!({"thread":self.sessions[id]}),
          "thread/read" => {
            let mut thread = data
              .iter()
              .find(|t| t["id"] == id)
              .cloned()
              .unwrap_or_else(|| row(id, "新建对话", atlas, 10));
            thread["turns"] = json!([{"id":"t1","status":"completed","items":[
              {"id":"q","type":"userMessage","content":[{"type":"text","text":"这次构建比上次慢了多少？"}]},
              {"id":"a","type":"agentMessage","text":"两次构建相差 18 秒，主要耗时在安装依赖。\n\n| 步骤 | 上次 | 本次 |\n|---|---|---|\n| 安装依赖 | 12 秒 | 29 秒 |\n| 编译 | 8 秒 | 9 秒 |\n| 打包 | 16 秒 | 16 秒 |\n\n这次没有命中依赖缓存。可以先核对缓存键和锁文件，再用同一份代码重新构建。"}
            ]}]);
            if id.starts_with("markdown") {
              thread["name"] = json!("验证本地构建");
              thread["turns"] = json!([exchange(
                "docs",
                "怎么确认缓存键生效了？给我一份本地验证步骤。",
                "先核对 `docs/构建说明.md:12` 和 [构建脚本](scripts/build.mjs)，确认都使用 `package-lock.json` 生成缓存键。\n\n## 1. 首次构建\n\n在项目根目录执行以下命令，记录 `cache hit` 的值。\n\n```sh\nnpm ci\nnpm run build\n```\n\n## 2. 对照验证\n\n不改动文件，直接再跑一次。\n\n```sh\nnpm run build\n```\n\n| 构建 | 预期结果 |\n| --- | --- |\n| 首次 | 写入依赖缓存 |\n| 再次 | 命中同一个缓存键 |"
              )]);
            }
            if id == "viewer" {
              thread["name"] = json!("检查界面截图");
              let screenshot = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("../../docs/screenshots/workspace-zh.png");
              thread["turns"][0]["items"][0]["content"] = json!([
                {"type":"localImage","path":screenshot},{"type":"text","text":"帮我阅读这张截图里的构建数据。"}
              ]);
            }
            if id == "progress" {
              thread["name"] = json!("优化构建缓存");
              thread["turns"][0]["status"] = json!("inProgress");
            }
            if id == "activity" {
              thread["name"] = json!("修复构建缓存");
              thread["turns"] = json!([{"id":"work","status":"completed","completedAt":at-90,"items":[
                {"type":"userMessage","content":[{"type":"text","text":"<in-app-browser-context>fixture only</in-app-browser-context>## My request for Codex:\n请检查缓存键，修复后跑一遍构建。"}]},
                {"type":"reasoning","summary":["must stay out of the visible turn"]},
                {"type":"commandExecution","command":"rg --files","status":"completed","aggregatedOutput":"scripts/build.mjs\ndocs/build.md"},
                {"type":"commandExecution","command":"pwsh -Command \"$scratch = Join-Path $env:TEMP 'atlas-build-cache'\r\n  $script = Join-Path 'scripts' 'build.mjs'\r\n  Get-Content $script\"","status":"completed","aggregatedOutput":"const cacheKey = branch;"},
                {"type":"commandExecution","command":"$scratch = Join-Path $env:TEMP 'atlas-build-cache'\n$lock = 'package-lock.json'\nGet-FileHash $lock","status":"completed","aggregatedOutput":"SHA256  39bca7ad"},
                {"type":"agentMessage","phase":"commentary","text":"缓存键只包含分支名，锁文件变化后仍可能使用旧缓存。我会把锁文件摘要加入缓存键。"},
                {"type":"fileChange","status":"completed","changes":[
                  {"path":"scripts/build.mjs","diff":"-const cacheKey = branch;\n+const cacheKey = [branch, lockHash].join('-');"},
                  {"path":"docs/build.md","diff":"+缓存与锁文件保持同步。"}
                ]},
                {"type":"commandExecution","command":"npm run build","status":"completed","aggregatedOutput":"Build succeeded in 8.1s"},
                {"type":"agentMessage","text":"已更新 `scripts/build.mjs` 并同步构建文档。\n\n构建通过，用时 **8.1 秒**。下次更改依赖时会自动刷新缓存。"}
              ]}]);
            }
            if id == "approval" {
              outgoing.push_back((owner,json!({"channel":"rpc:server-request","data":{"id":71,"method":"item/tool/requestUserInput","params":{
                "threadId":id,"turnId":"t1","itemId":"question","questions":[
                  {"id":"choice","question":"优先检查哪个步骤？","options":[
                    {"label":"安装依赖","description":"检查缓存和锁文件。"},
                    {"label":"编译","description":"检查增量构建配置。"}
                  ]},
                  {"id":"note","question":"还有哪些补充信息？"}
                ]
              }}})));
            }
            if id == "long" {
              thread["turns"]=Value::Array((1..=300).map(|i|json!({
                "id":format!("t{i}"),"status":"completed","items":[
                  {"id":format!("q{i}"),"type":"userMessage","content":[{"type":"text","text":format!("第 {i} 条构建记录的耗时是多少？")}]},
                  {"id":format!("a{i}"),"type":"agentMessage","text":format!("第 **{i}** 次构建共用时 {} 秒。\n\n检查步骤\n\n- 安装依赖\n- 编译\n- 打包",i+30)}
                ]
              })).collect());
            }
            if id == "build" {
              self.sessions.insert(id.to_owned(), thread.clone());
            }
            json!({"thread":thread})
          }
          "thread/start" => {
            self.next += 1;
            let thread = row(&format!("mock-{}", self.next), "新建对话", atlas, 0);
            self.extra.push(thread.clone());
            let mut session = thread.clone();
            session["turns"] = json!([]);
            self.sessions.insert(thread["id"].as_str().unwrap().to_owned(), session);
            json!({"thread":thread})
          }
          "thread/inject_items"
            if self.sessions.contains_key(id)
              && params["items"].as_array().is_some_and(|items| {
                items.len() >= 2
                  && items.len().is_multiple_of(2)
                  && items
                    .as_chunks::<2>()
                    .0
                    .iter()
                    .all(|msg| msg[0]["role"] == "user" && msg[1]["role"] == "assistant")
              }) =>
          {
            json!({})
          }
          "thread/resume" => json!({"thread":row(id,"检查构建日志",atlas,0)}),
          "turn/start" => {
            self.turns += 1;
            let turn_id = format!("turn-{}", self.turns);
            let response_id = format!("answer-{}", self.turns);
            let turn = json!({"id":turn_id,"status":"inProgress","items":[]});
            if let Some(session) = self.sessions.get_mut(id) {
              let input = params["input"][0]["text"].as_str().unwrap_or("");
              session["turns"].as_array_mut().unwrap().push(exchange(
                &turn_id,
                input,
                "已收到测试消息。",
              ));
            }
            let mut notify = |method: &str, params: Value| {
              outgoing.push_back((
                owner,
                json!({
                  "channel":"rpc:notification","data":{"method":method,"params":params}
                }),
              ))
            };
            notify("turn/started", json!({"threadId":id,"turn":turn}));
            notify(
              "item/started",
              json!({"threadId":id,"turnId":turn_id,"item":{"id":response_id,"type":"agentMessage","text":""}}),
            );
            notify(
              "item/agentMessage/delta",
              json!({"threadId":id,"turnId":turn_id,"itemId":response_id,"delta":"已收到测试消息。"}),
            );
            notify(
              "item/completed",
              json!({"threadId":id,"turnId":turn_id,"item":{"id":response_id,"type":"agentMessage","text":"已收到测试消息。"}}),
            );
            notify(
              "turn/completed",
              json!({"threadId":id,"turn":{"id":turn_id,"status":"completed","items":[]}}),
            );
            json!({"turn":turn})
          }
          "turn/steer" if id == "progress" && params["expectedTurnId"] == "t1" => {
            outgoing.push_back((owner,json!({"channel":"rpc:notification","data":{"method":"item/completed","params":{
              "threadId":id,"turnId":"t1","item":{"type":"userMessage","id":"echo","content":params["input"],"clientId":params["clientUserMessageId"]}
            }}})));
            json!({"turnId":"t1"})
          }
          "thread/goal/get" => {
            if id == "progress" {
              for (method, params) in [
                (
                  "turn/plan/updated",
                  json!({"threadId":id,"turnId":"t1","plan":[
                  {"step":"核对安装耗时","status":"completed"},{"step":"修复缓存键","status":"inProgress"},
                  {"step":"使用相同锁文件复测构建","status":"pending"}]}),
                ),
                (
                  "turn/diff/updated",
                  json!({"threadId":id,"turnId":"t1","diff":"diff --git a/scripts/build.mjs b/scripts/build.mjs\n--- a/scripts/build.mjs\n+++ b/scripts/build.mjs\n@@ -1,1 +1,2 @@\n-const key = branch;\n+const key = [branch, hash].join('-');\n+useCache(key);\n"}),
                ),
              ] {
                outgoing.push_back((
                  owner,
                  json!({"channel":"rpc:notification","data":{"method":method,"params":params}}),
                ));
              }
              self.goals.entry(id.into()).or_insert_with(||json!({
                "objective":"优化构建缓存，让同一份代码在不同分支下都能复用已安装的依赖。\n在锁文件有变化时重新验证依赖，并记录两次构建的耗时。",
                "status":"active","tokenBudget":8000,"timeUsedSeconds":123
              }));
            }
            json!({"goal":self.goals.get(id)})
          }
          "thread/goal/set" => {
            let goal = self.goals.entry(id.into()).or_insert_with(|| json!({}));
            if params["objective"].is_string() {
              *goal = json!({"objective":params["objective"],"tokenBudget":params["tokenBudget"],"status":"active"});
            }
            if params["status"].is_string() {
              goal["status"] = params["status"].clone();
            }
            json!({"goal":goal})
          }
          "thread/goal/clear" => {
            self.goals.remove(id);
            outgoing.push_back((owner,json!({"channel":"rpc:notification","data":{"method":"thread/goal/cleared","params":{"threadId":id}}})));
            json!({})
          }
          "thread/unarchive" => {
            if let Some(entry) = native_archive().into_iter().find(|t| t["id"] == id)
              && !self.extra.iter().any(|t| t["id"] == id)
            {
              self.extra.push(entry);
            }
            json!({})
          }
          "thread/name/set" | "turn/interrupt" => json!({}),
          "account/usage/read" => {
            let today = chrono::Local::now().date_naive();
            let buckets: Vec<_> = (0..84)
              .map(|days| {
                let date = today - chrono::Duration::days(days);
                json!({"date":date.to_string(),"tokens":(days*23%17+1)*10000})
              })
              .collect();
            json!({"summary":{"lifetimeTokens":7500000,"peakDailyTokens":170000,"longestRunningTurnSec":4201,
              "currentStreakDays":12,"longestStreakDays":18},"dailyUsageBuckets":buckets})
          }
          "account/rateLimitResetCredit/consume" => {
            if params["creditId"] != "reserved-one"
              || params["idempotencyKey"].as_str().is_none_or(|s| s.len() != 36)
              || self.reset_used
            {
              bail!("Invalid reset request");
            }
            self.reset_used = true;
            json!({})
          }
          "account/rateLimits/read" => json!({"rateLimits":{"limitId":"codex","planType":"plus",
            "credits":{"hasCredits":true,"balance":"42.00"},
            "primary":{"usedPercent":34,"windowDurationMins":300,"resetsAt":at+10800},
            "secondary":{"usedPercent":58,"windowDurationMins":10080,"resetsAt":at+288000}},
            "rateLimitResetCredits":{"availableCount":if self.reset_used{0}else{1},"credits":[{"id":"reserved-one",
              "status":if self.reset_used{"used"}else{"available"},"expiresAt":at+604800}]},
            "rateLimitsByLimitId":{"extra":{"limitName":"Extra","primary":{"usedPercent":20,"windowDurationMins":1440}}}}),
          "mcpServer/tool/call" if params["tool"] == "github.search_prs" => {
            if params["threadId"] == "docs" {
              bail!("Connector unavailable");
            }
            let (number, title, state, age) =
              match params["arguments"]["query"].as_str().unwrap_or_default() {
                "author:@me" => (18, "补充部署说明", "OPEN", 7800),
                "review-requested:@me" => (42, "更新构建缓存策略", "OPEN", 800),
                _ => (39, "拆分编辑器组件", "MERGED", 146000),
              };
            let mut items = vec![json!({"url":format!("https://github.com/example/atlas/pull/{number}"),
              "title":title,"number":number,"state":state,"headRefName":format!("topic/{number}"),"author":{"login":"atlas"},
              "updatedAt":at-age,"repo":"example/atlas","additions":number*3,"deletions":number})];
            if number == 39 {
              items.push(
                json!({"url":"https://github.com/example/atlas/pull/42","title":"duplicate","number":42}),
              );
            }
            json!({"structuredContent":{"items":items}})
          }
          "command/exec" if params["command"][0] == "gh" && params["command"][1] == "api" => {
            json!({"stdout":"owner"})
          }
          "command/exec" if params["command"][0] == "gh" => {
            let rows = json!([{"number":51,"title":"验证本地仓库","author":{"login":"owner"},"state":"OPEN",
              "url":"https://github.com/example/atlas/pull/51","headRefName":"feature/local","baseRefName":"main",
              "body":"第一行\n第二行","updatedAt":at-1200}]);
            json!({"stdout":rows.to_string()})
          }
          "app/list" => json!({"data":[{"id":"drive","name":"Drive","description":"浏览已连接的文件"}]}),
          "mcpServerStatus/list" => {
            json!({"data":[{"name":"atlas","serverInfo":{"name":"Atlas tools"},"tools":{"read":{}}}]})
          }
          "plugin/install"
            if params["pluginName"] == "github-remote"
              && params["remoteMarketplaceName"] == "openai-curated-remote" =>
          {
            self.demo_installed = true;
            json!({})
          }
          "plugin/uninstall" if params["pluginId"] == "github@openai-curated-remote" => {
            self.demo_installed = false;
            json!({})
          }
          "plugin/read" => {
            json!({"plugin":{"summary":{"localVersion":"1.2.0"},"apps":[{"name":"connector_openai_source_control"}],
            "skills":[{"name":"review","description":"整理提交并审查改动。"}]}})
          }
          "plugin/list" | "plugin/installed" => {
            json!({"marketplaces":[{"name":"openai-curated-remote","plugins":[
              {"id":"github@openai-curated-remote","name":"github","remotePluginId":"github-remote","installed":self.demo_installed,
                "enabled":self.configuration["plugins.\"github@openai-curated-remote\".enabled"].as_bool().unwrap_or(true),
                "interface":{"displayName":"GitHub","category":"Developer Tools","brandColor":"#24292F","developerName":"Atlas",
                  "shortDescription":"查看代码与拉取请求","defaultPrompt":["查看最近的提交","审查本次构建变更"]}},
              {"id":"spreadsheets@openai-curated-remote","name":"spreadsheets","installed":true,"enabled":true,
                "interface":{"displayName":"Spreadsheets","category":"Productivity","shortDescription":"创建和编辑表格","brandColor":"#188755"}},
              {"id":"presentations@openai-curated-remote","name":"presentations","installed":false,
                "interface":{"displayName":"Presentations","category":"Productivity","shortDescription":"制作演示文稿","brandColor":"#bd4a2d"}},
              {"id":"sites@openai-curated-remote","name":"sites","installed":true,"enabled":true,
                "interface":{"displayName":"Sites","category":"Creativity","defaultPrompt":["请创建一个网站"],"shortDescription":"创建并发布网站"}}
            ]},{"name":"personal","path":"D:/Atlas/plugins","plugins":[
              {"id":"atlas@personal","name":"atlas","installed":true,"enabled":true,
                "interface":{"displayName":"Atlas","shortDescription":"整理开发笔记","brandColor":"#5765cd"}}
            ]}]})
          }
          "fs/readDirectory" if params["path"].as_str().is_some_and(|s| s.ends_with("/automations")) => {
            json!({"entries":[{"fileName":"later","isDirectory":true},{"fileName":"early","isDirectory":true},
              {"fileName":"weekly","isDirectory":true},{"fileName":"../wrong","isDirectory":true}]})
          }
          "fs/readFile" if params["path"].as_str().is_some_and(|s| s.ends_with("/automation.toml")) => {
            use base64::{Engine, engine::general_purpose::STANDARD};
            let path = params["path"].as_str().unwrap();
            let (name, status, schedule) = if path.contains("/weekly/") {
              ("更新周报", "PAUSED", "FREQ=WEEKLY;BYDAY=MO;BYHOUR=17")
            } else if path.contains("/early/") {
              ("构建检查", "ACTIVE", "FREQ=DAILY;BYHOUR=9;BYMINUTE=5")
            } else {
              ("构建检查", "ACTIVE", "FREQ=DAILY;BYHOUR=15;BYMINUTE=15")
            };
            json!({"dataBase64":STANDARD.encode(format!("name = \"{name}\"\nstatus = \"{status}\"\nrrule = \"{schedule}\"\ncwds = [\"D:/Atlas\"]"))})
          }
          "fs/readDirectory" => {
            let path = request["params"]["path"].as_str().unwrap_or("");
            let rows = if path.ends_with("docs") {
              vec![("build.md", false)]
            } else if path.ends_with("scripts") {
              vec![("build.mjs", false)]
            } else {
              vec![("docs", true), ("scripts", true), ("README.md", false), ("package.json", false)]
            };
            let entries = rows
              .into_iter()
              .map(|(name, dir)| json!({"fileName":name,"isDirectory":dir,"isFile":!dir}))
              .collect::<Vec<_>>();
            json!({"entries":entries})
          }
          "fs/readFile" if params["path"].as_str().is_some_and(|s| s.ends_with("/SKILL.md")) => {
            json!({"content":"---\nname: release-notes\n---\n# Release notes\n\n整理发布说明\n\n## 工作方式\n\n- 汇总已合入的变更\n- 标注需要迁移的数据\n- 检查回退步骤"})
          }
          "fs/readFile" => {
            let path = request["params"]["path"].as_str().unwrap_or("");
            let original = if path.ends_with(".md") {
              "# Atlas\n\n## 构建说明\n\n执行以下命令检查产物。\n\n```sh\nnpm run build\n```"
            } else if path.ends_with(".json") {
              "{\n  \"name\": \"atlas\",\n  \"private\": true\n}\n"
            } else {
              "export const format = \"esm\";\n"
            };
            json!({"content":self.documents.get(path).map(String::as_str).unwrap_or(original)})
          }
          "fs/writeFile" => {
            let p = &request["params"];
            self.documents.insert(
              p["path"].as_str().unwrap_or("").into(),
              p["content"].as_str().unwrap_or("").to_owned(),
            );
            json!({})
          }
          "command/exec"
            if params["tty"] == true
              && std::env::var("COMMUNITY_FIXTURE").as_deref() == Ok("terminal-fallback") =>
          {
            bail!("streaming command/exec is not supported with windows sandbox")
          }
          "command/exec" if params["tty"] == true => json!({
            "stdout":"\u{1b}[32mAtlas\u{1b}[0m > npm run build\n\u{1b}[36m正在检查构建产物...\u{1b}[0m\n\u{1b}[32mBuild complete\u{1b}[0m",
            "exitCode":0
          }),
          "thread/backgroundTerminals/list" => json!({"terminals":[]}),
          "command/exec" if params["command"][0] == "sqlite3" && params["command"][1] == "-readonly" => {
            json!({"stdout":"40\nhigh|30\n40\n","exitCode":0})
          }
          "command/exec" => {
            let cmd = &request["params"]["command"];
            let cmd = if cmd[1] == "-c" { json!(["git", cmd[3], cmd[4]]) } else { cmd.clone() };
            let out = match cmd[1].as_str().unwrap_or("") {
              _ if cmd.as_array().is_some_and(|a| a.last() == Some(&json!("git --version"))) => {
                "git version (test)"
              }
              "rev-parse" if cmd[2] == "--abbrev-ref" => "main\n",
              "status" => " M docs/build.md\nM  scripts/build.mjs\n?? README.md\n",
              "diff" if cmd[2] == "HEAD" => " 2 files changed, 3 insertions(+), 2 deletions(-)",
              "diff" if cmd[2] == "--cached" => {
                "diff --git a/scripts/build.mjs b/scripts/build.mjs\n--- a/scripts/build.mjs\n+++ b/scripts/build.mjs\n@@ -1 +1 @@\n-export const format = \"cjs\";\n+export const format = \"esm\";\n"
              }
              "diff" => {
                "diff --git a/docs/build.md b/docs/build.md\n--- a/docs/build.md\n+++ b/docs/build.md\n@@ -1,2 +1,3 @@\n # Atlas\n-构建失败\n+构建成功\n+产物已检查\n"
              }
              _ => "true",
            };
            json!({"stdout":out,"exitCode":0})
          }
          _ => bail!("No local fixture for this request"),
        };
        json!({"ok":true,"result":result})
      }
      "provider:status" | "provider:check" => json!({}),
      "provider:check-due" => json!(86_400_000),
      _ => return Ok(None),
    };
    Ok(Some(output))
  }
}

fn exchange(id: &str, prompt: &str, answer: &str) -> Value {
  json!({"id":id,"status":"completed","items":[
    {"id":format!("question-{id}"),"type":"userMessage","content":[{"type":"text","text":prompt}]},
    {"id":format!("answer-{id}"),"type":"agentMessage","text":answer},
  ]})
}

pub fn prepare(path: &std::path::Path) -> Result<()> {
  #[cfg(feature = "visual-tests")]
  if crate::fixture_background() && std::env::var("COMMUNITY_FIXTURE").as_deref() == Ok("handoff") {
    // Simulate reopening the isolated profile after an interrupted transfer.
    crate::conversations::journal::Journal::new(path).apply(
      1,
      &json!({"action":"begin","operation":"interrupted","root":"build","pending":{"kind":"fork","runtime":"kimi"}}),
    )?;
  }
  if std::env::var("COMMUNITY_FIXTURE").as_deref() == Ok("local") {
    let home = path.parent().unwrap().join(".codex");
    std::fs::create_dir_all(&home)?;
    return crate::preferences::write(
      &path.join("renderer-prefs.json"),
      &json!({
        "ui.language":"zh-CN","ui.theme":"light",
        "community.providers":{"codex":"enabled","claude":"disabled","kimi":"disabled","antigravity":"disabled"}
      }),
    );
  }
  let lighting = std::env::var("COMMUNITY_FIXTURE").is_ok_and(|v| {
    matches!(
      v.as_str(),
      "lighting"
        | "cli"
        | "cli-dark"
        | "lighting-dark"
        | "markdown"
        | "markdown-dark"
        | "updates"
        | "updates-dark"
        | "handoff"
    )
  });
  let english =
    matches!(std::env::var("COMMUNITY_FIXTURE").as_deref(), Ok("updates" | "activity" | "cli-dark"))
      && crate::fixture_background();
  let dark = std::env::var("COMMUNITY_FIXTURE").is_ok_and(|v| v.ends_with("-dark"));
  crate::preferences::write(
    &path.join("chat-visibility.json"),
    &json!({
      "kimi:build":"archived","kimi:search":"archived","kimi:hotkeys":"archived","kimi:md":"archived","kimi:scroll":"archived"
    }),
  )?;
  crate::preferences::write(
    &path.join("renderer-prefs.json"),
    &json!({
      "ui.language":if english {"en"}else{"zh-CN"},"ui.theme":if dark {"dark"}else{"light"},"ui.sidebarRatio":0.22,
      "ui.followAgentTheme":lighting,"community.runtimeOrder":["codex","kimi","claude","antigravity"],
      "community.providers":{"antigravity":if lighting {"enabled"}else{"removed"}},
      "community.projectLayout":{"folders":["D:/Atlas","D:/Field Notes"],"favorites":["folder:d:/atlas"]},
      "composer.cwd":"D:/Atlas","composer.effort":"high"
    }),
  )
}
