mod continuation;

use super::*;
use std::{fs, path::Path, time::Instant};

struct ProviderTest {
  home: PathBuf,
  worker: Providers,
  rx: mpsc::Receiver<Event>,
  token: u64,
  _root: tempfile::TempDir,
}
impl ProviderTest {
  fn new(prepare: impl FnOnce(&Path, &mut HashMap<String, String>) -> Result<()>) -> Result<Self> {
    Self::with_network(false, prepare)
  }
  fn with_network(
    live: bool,
    prepare: impl FnOnce(&Path, &mut HashMap<String, String>) -> Result<()>,
  ) -> Result<Self> {
    let root = tempfile::tempdir()?;
    let home = root.path().join("测试工作区");
    for dir in [".codex", "profile", "repo", "bin"] {
      fs::create_dir_all(home.join(dir))?;
    }
    let mut vars = HashMap::from([
      ("PATH".into(), home.join("bin").to_string_lossy().into_owned()),
      ("HOME".into(), home.to_string_lossy().into_owned()),
      ("USERPROFILE".into(), home.to_string_lossy().into_owned()),
    ]);
    if let Ok(system) = std::env::var("SystemRoot") {
      vars.insert("SystemRoot".into(), system);
    }
    prepare(&home, &mut vars)?;
    let (tx, rx) = mpsc::channel();
    let local_http = (!live).then(|| vars.remove("TEST_PORT").and_then(|v| v.parse().ok()).unwrap_or(0));
    let env =
      Environment { home: home.clone(), temp: root.path().into(), cwd: home.clone(), vars, local_http };
    let worker = Providers::with_environment(&tx, 101, env)?;
    Ok(Self { _root: root, home, worker, rx, token: 1 })
  }
  fn send(&mut self, channel: &str, args: Value) -> Result<u64> {
    self.send_for(3, channel, args)
  }
  fn send_for(&mut self, owner: u64, channel: &str, args: Value) -> Result<u64> {
    self.token += 1;
    self.worker.send(json!({"id":self.token,"owner":owner,"channel":channel,"args":args,"config":{
      "directory":self.home.join("profile"),"binary":"codex","busy":false,
      "settings":{"community.providers":{"claude":"enabled","kimi":"enabled","antigravity":"enabled"}}
    }}))?;
    Ok(self.token)
  }
  fn read_until(&mut self, accept: impl Fn(&Value) -> bool) -> Result<Value> {
    let deadline = Instant::now() + Duration::from_secs(12);
    loop {
      let msg = self.rx.recv_timeout(deadline.saturating_duration_since(Instant::now()))?;
      let Event::Line(Service::Providers, 101, msg) = msg else { bail!("Provider exited early") };
      if accept(&msg) {
        return Ok(msg);
      }
    }
  }
  fn reply(&mut self, id: u64) -> Result<Value> {
    let reply = self.read_until(|msg| msg["id"] == id)?;
    ensure!(reply["error"].is_null(), "{reply}");
    let value = &reply["data"];
    ensure!(value["ok"] == true, "{value}");
    Ok(value["result"].clone())
  }
  fn run(&mut self, channel: &str, args: Value) -> Result<Value> {
    let id = self.send(channel, args)?;
    self.reply(id)
  }
}

#[test]
fn in_process_catalog_and_empty_history_need_no_node_or_external_cli() -> Result<()> {
  let mut worker = ProviderTest::new(|_, _| Ok(()))?;
  let catalog = worker.run("agent-runtime:catalog", json!([false]))?;
  for key in ["claude", "kimi", "antigravity"] {
    assert_eq!(catalog[key]["available"], false, "{catalog}");
  }
  assert!(!catalog["claude"]["models"].as_array().unwrap().is_empty());
  for channel in ["claude-history:list", "kimi-history:list"] {
    let list = worker.run(channel, json!([]))?;
    assert_eq!(list["sessions"], json!([]));
  }
  Ok(())
}

const SESSION: &str = "11111111-1111-1111-1111-111111111111";
fn fake_cli(home: &Path, vars: &mut HashMap<String, String>) -> Result<()> {
  let binary = home.join("bin").join(format!("mock-cli{}", std::env::consts::EXE_SUFFIX));
  let src = home.join("protocol.rs");
  fs::write(&src, include_str!("test_cli.rs"))?;
  let status = crate::locator::command("rustc")
    .current_dir(home)
    .args(["--edition", "2024", "--crate-name", "test_peer"])
    .arg(src)
    .arg("-o")
    .arg(&binary)
    .status()?;
  ensure!(status.success(), "Failed to compile the isolated CLI peer");
  for key in ["CLAUDE_CLI_PATH", "KIMI_CLI_PATH", "ANTIGRAVITY_CLI_PATH"] {
    vars.insert(key.into(), binary.to_string_lossy().into_owned());
  }
  let repo = home.join("repo");
  let claude = home.join(".claude/projects/example");
  fs::create_dir_all(&claude)?;
  let records = ["user", "assistant"]
    .map(|role| {
      json!({"type":role,"sessionId":SESSION,"cwd":repo,
        "message":{"role":role,"content":[{"type":"text","text":if role=="user"{"你好"}else{"测试输出"}}]}
      })
      .to_string()
    })
    .join("\n");
  fs::write(claude.join(format!("{SESSION}.jsonl")), records)?;
  let kimi = home.join(".kimi-code");
  let session = format!("session_{SESSION}");
  let path = kimi.join("sessions/repo").join(&session);
  fs::create_dir_all(path.join("agents/main"))?;
  fs::write(
    kimi.join("session_index.jsonl"),
    json!({"sessionId":session,"sessionDir":path,"workDir":repo}).to_string(),
  )?;
  fs::write(path.join("agents/main/wire.jsonl"),[
    json!({"type":"turn.prompt","input":[{"type":"text","text":"Kimi 问题"}]}),
    json!({"type":"context.append_message","message":{"role":"assistant","content":[{"type":"text","text":"Kimi 回答"}]}}),
  ].map(|v|v.to_string()).join("\n"))?;
  Ok(())
}

#[test]
fn prepared_antigravity_connection_reads_fresh_quota_without_starting_a_second_cli() -> Result<()> {
  let mut w = ProviderTest::new(|home, vars| {
    fake_cli(home, vars)?;
    vars.insert("QUOTA_FIXTURE".into(), home.to_string_lossy().into_owned());
    Ok(())
  })?;
  assert_eq!(w.run("agent-runtime:usage-prepare", json!([]))?, true);
  for remaining in [67, 25, 0, 100] {
    fs::write(w.home.join("percent"), remaining.to_string())?;
    let result = w.run("agent-runtime:account", json!([{"runtime":"antigravity"}]))?;
    assert_eq!(
      result["groups"],
      json!([{"name":"Gemini","buckets":[{"name":"Weekly","remaining":remaining}]}])
    );
  }
  Ok(())
}

#[test]
#[ignore = "read-only quota timing with an explicitly selected, signed-in Antigravity CLI"]
fn live_antigravity_quota_timing() -> Result<()> {
  let binary = std::env::var("ANTIGRAVITY_CLI_PATH")?;
  let mut w = ProviderTest::with_network(true, |_, vars| {
    *vars = Environment::system()?.vars;
    vars.insert("ANTIGRAVITY_CLI_PATH".into(), binary);
    Ok(())
  })?;
  let start = Instant::now();
  ensure!(w.run("agent-runtime:usage-prepare", json!([]))? == true, "No ACP quota support");
  eprintln!("Antigravity connection prepared in {} ms", start.elapsed().as_millis());
  for _ in 0..5 {
    let start = Instant::now();
    let value = w.run("agent-runtime:account", json!([{"runtime":"antigravity"}]))?;
    ensure!(value["groups"][0]["buckets"][0]["remaining"].is_number(), "Missing quota");
    eprintln!("Antigravity quota received in {} ms", start.elapsed().as_millis());
  }
  Ok(())
}

#[test]
fn antigravity_quota_follows_the_cli_response_across_refreshes() -> Result<()> {
  let mut w = ProviderTest::new(fake_cli)?;
  let reply = w.home.join("bin/usage.json");
  for (fraction, expected) in [(0.37, 37), (0.0, 0), (1.0, 100)] {
    let groups = json!([{"name":"Models","buckets":[
      {"name":"Unreported"},
      {"id":"model","name":"Gemini","remaining_fraction":fraction},
    ]}]);
    fs::write(&reply, json!({"command":{"data":{"groups":groups}}}).to_string())?;
    let result = w.run("agent-runtime:account", json!([{"runtime":"antigravity","refresh":true}]))?;
    let rows = &result["groups"][0]["buckets"];
    assert_eq!(rows, &json!([{"id":"model","name":"Gemini","remaining":expected}]));
  }
  fs::write(&reply, "{}")?;
  let empty = w.run("agent-runtime:account", json!([{"runtime":"antigravity","refresh":true}]))?;
  assert_eq!(empty["groups"], json!([]));
  Ok(())
}

#[test]
fn real_child_pipes_drive_all_external_handlers_without_node() -> Result<()> {
  let mut w = ProviderTest::new(fake_cli)?;
  let models = w.run("agent-runtime:catalog", json!([true]))?;
  for name in ["claude", "kimi", "antigravity"] {
    ensure!(models[name]["available"] == true, "{models}");
  }
  let gravity = w.run("antigravity-history:list", json!([]))?;
  ensure!(gravity["sessions"].to_string().contains("中文历史"), "{gravity}");
  for runtime in ["claude", "kimi"] {
    let list = w.run(&format!("{runtime}-history:list"), json!([]))?;
    ensure!(list["sessions"].as_array().is_some_and(|s| s.len() == 1), "{list}");
    let session = &list["sessions"][0]["sessionId"];
    let run_id = uuid::Uuid::new_v4().to_string();
    let mut req = json!({"runtime":runtime,"runId":run_id,"model":models[runtime]["models"][0]["model"],
      "sessionId":session,"cwd":w.home.join("repo"),"permission":"ask","prompt":"请验证本地协议"});
    let id = w.send("agent-runtime:send", json!([req]))?;
    if runtime == "claude" {
      let output = w.read_until(|m| m["id"] == id || m["data"]["activityItem"].is_object())?;
      ensure!(output["data"]["activityItem"]["text"] == "测试输出", "{output}");
      let steered =
        w.run("agent-runtime:steer", json!([{"runtime":runtime,"runId":run_id,"prompt":"follow up"}]))?;
      ensure!(steered == true, "Steering failed");
    } else {
      let permission = w.read_until(|m| m["id"] == id || m["data"]["permissionRequest"].is_object())?;
      let ticket = &permission["data"]["permissionRequest"]["id"];
      ensure!(ticket.is_string(), "{permission}");
      let confirm =
        w.send("agent-runtime:permission-response", json!([{"permissionId":ticket,"optionId":"yes"}]))?;
      let res = w.read_until(|m| m["id"] == confirm)?;
      ensure!(res["data"] == true, "{res}");
    }
    let result = w.reply(id)?;
    ensure!(result["turns"].as_array().is_some_and(|s| !s.is_empty()), "{result}");
    assert_eq!(result["steerCount"].as_u64().unwrap_or(0), u64::from(runtime == "claude"));
    let check = w.run(
      &format!("{runtime}-history:read"),
      json!([{"sessionId":session,"ifVersion":result["version"]}]),
    )?;
    assert_eq!(check["unchanged"], true);
    if runtime == "claude" {
      req["prompt"] = json!("wait-for-cancel");
      let active = w.send("agent-runtime:send", json!([req]))?;
      w.read_until(|m| m["data"]["activityItem"].is_object())?;
      let cancel = w.send("agent-runtime:cancel", json!([{"runId":run_id}]))?;
      assert_eq!(w.read_until(|m| m["id"] == cancel)?["data"], true);
      assert_eq!(w.read_until(|m| m["id"] == active)?["data"]["ok"], false);
    }
  }
  Ok(())
}

#[test]
fn kimi_handoff_verifies_replayed_chunks_before_sending_and_never_reseeds() -> Result<()> {
  const FRESH: &str = "session_22222222-2222-2222-2222-222222222222";
  for matches in [true, false] {
    let mut w = ProviderTest::new(|home, vars| {
      fake_cli(home, vars)?;
      let root = home.join(".kimi-code");
      let extra = json!({"sessionId":FRESH,"sessionDir":root.join("sessions/repo").join(FRESH),
        "workDir":home.join("repo")});
      fs::write(root.join("additional-index"), format!("\n{extra}\n"))?;
      vars.insert("KIMI_FIXTURE".into(), root.to_string_lossy().into_owned());
      Ok(())
    })?;
    let root = w.home.join(".kimi-code");
    let index = root.join("session_index.jsonl");
    let expected = fs::read_to_string(&index)? + &fs::read_to_string(root.join("additional-index"))?;
    let catalog = w.run("agent-runtime:catalog", json!([true]))?;
    let mut req = json!({"runtime":"kimi","runId":uuid::Uuid::new_v4().to_string(),
      "model":catalog["kimi"]["models"][0]["model"],"cwd":w.home.join("repo"),
      "prompt":"check-history","latestOnly":true,"handoff":true,
      "nativeHistory":[{"user":"用户消息","reply":if matches{"历史答复"}else{"不同内容"}}]});
    let id = w.send("agent-runtime:send", json!([req]))?;
    let result = w.read_until(|event| event["id"] == id)?;
    ensure!(result["data"]["ok"] == matches, "{result}");
    assert_eq!(root.join("sent").is_file(), matches);
    let wire = root.join("sessions/repo").join(FRESH).join("agents/main/wire.jsonl");
    let first = fs::read_to_string(&wire)?;
    assert!(first.starts_with(
      "{\"type\":\"metadata\",\"protocol_version\":\"1.0\"}\n{\"type\":\"profile.bind\"}\n"
    ));
    assert!(first.contains("用户消息") && first.contains("turn.ended"));
    req["runId"] = json!(uuid::Uuid::new_v4().to_string());
    let retry = w.send("agent-runtime:send", json!([req]))?;
    let second = w.read_until(|m| m["id"] == retry)?;
    assert_eq!(second["data"]["ok"], false);
    assert_eq!(fs::read_to_string(&wire)?, first);
    assert_eq!(fs::read_to_string(&index)?, expected);
  }
  Ok(())
}

fn history_cli(home: &Path, vars: &mut HashMap<String, String>) -> Result<()> {
  fake_cli(home, vars)?;
  let base = home.join(".gemini/antigravity-cli/conversations");
  fs::create_dir_all(&base)?;
  let db = rusqlite::Connection::open(base.join("template.db"))?;
  db.execute_batch("CREATE TABLE trajectory_meta(trajectory_id TEXT,cascade_id TEXT,trajectory_type INTEGER,source INTEGER);
      CREATE TABLE steps(idx INTEGER PRIMARY KEY,step_type INTEGER,status INTEGER,metadata BLOB,step_payload BLOB,step_format INTEGER);")?;
  db.execute(
    "INSERT INTO trajectory_meta VALUES (?1,?2,4,17)",
    [&uuid::Uuid::new_v4().to_string(), SESSION],
  )?;
  vars.insert("GRAVITY_FIXTURE".into(), base.to_string_lossy().into_owned());
  let root = home.join(".kimi-code");
  let id = "session_22222222-2222-2222-2222-222222222222";
  let extra = json!({"sessionId":id,"sessionDir":root.join("sessions/repo").join(id),
      "workDir":home.join("repo")});
  fs::write(root.join("additional-index"), format!("\n{extra}\n"))?;
  vars.insert("KIMI_FIXTURE".into(), root.to_string_lossy().into_owned());
  Ok(())
}

#[test]
fn local_history_sync_appends_once_without_prompting_any_provider() -> Result<()> {
  for runtime in ["claude", "kimi", "antigravity"] {
    let mut w = ProviderTest::new(|home, vars| {
      history_cli(home, vars)?;
      vars.remove(if runtime == "kimi" { "GRAVITY_FIXTURE" } else { "KIMI_FIXTURE" });
      Ok(())
    })?;
    let channel = "agent-runtime:sync-history";
    let fork = json!({"runtime":runtime,"cwd":w.home.join("repo"),"nativeCount":0,
      "nativeHistory":[{"user":"用户消息","reply":"历史答复","agent":"codex"}]});
    let first = w.run(channel, json!([fork]))?;
    assert_eq!(first["turnCount"], 1, "{runtime}: {first}");
    let id = first["sessionId"].as_str().context("No native ID")?;
    let pull = json!({"runtime":runtime,"cwd":w.home.join("repo"),"sessionId":id,
      "nativeCount":1,"nativeVersion":first["version"],
      "nativeHistory":[{"user":"补入问题","reply":"补入答复","agent":"codex"}]});
    let second = w.run(channel, json!([pull]))?;
    assert_eq!(second["sessionId"], id);
    assert_eq!(second["turnCount"], 2);
    let stale = w.send(channel, json!([pull]))?;
    let reply = w.read_until(|event| event["id"] == stale)?;
    ensure!(reply["data"]["ok"] == false, "{reply}");
    assert!(!w.home.join(".kimi-code/sent").exists());
    assert!(!w.home.join(".gemini/antigravity-cli/conversations/sent").exists());
  }
  Ok(())
}

#[test]
fn rollback_and_retry_never_duplicate_provider_history() -> Result<()> {
  for runtime in ["claude", "kimi", "antigravity"] {
    let worker = ProviderTest::new(|home, vars| {
      history_cli(home, vars)?;
      vars.remove(if runtime == "kimi" { "GRAVITY_FIXTURE" } else { "KIMI_FIXTURE" });
      Ok(())
    })?;
    verify_rollback(worker, runtime)?;
  }
  Ok(())
}

fn verify_rollback(mut worker: ProviderTest, runtime: &str) -> Result<()> {
  let begin = "agent-runtime:sync-history";
  let finish = "agent-runtime:finish-history";
  let mut request = json!({
    "runtime":runtime,"cwd":worker.home.join("repo"),"nativeCount":0,
    "nativeHistory":[{"user":"用户消息","reply":"历史答复","agent":"codex"}]
  });
  for stage in ["fork", "pull"] {
    request["operation"] = json!(stage);
    let prepared = worker.run(begin, json!([request]))?;
    assert_eq!(prepared["prepared"], stage);
    let wrong_window = worker.send_for(9, finish, json!([{"operation":stage,"commit":true}]))?;
    let rejected = worker.read_until(|event| event["id"] == wrong_window)?;
    assert_eq!(rejected["data"]["ok"], false);
    if stage == "pull" {
      let duplicate = worker.send_for(9, begin, json!([request]))?;
      let reply = worker.read_until(|event| event["id"] == duplicate)?;
      assert_eq!(reply["data"]["unchanged"], true);
      assert_eq!(reply["data"]["error"], "The receiving conversation is busy");
    }
    let cancel = worker.send(finish, json!([{"operation":stage,"commit":false}]))?;
    let reply = worker.read_until(|event| event["id"] == cancel)?;
    ensure!(reply["data"]["ok"] == false && reply["data"]["unchanged"] == true, "{reply}");
    let stale = worker.send(finish, json!([{"operation":stage,"commit":true}]))?;
    assert_eq!(worker.read_until(|event| event["id"] == stale)?["data"]["ok"], false);
    if runtime == "antigravity" {
      // Exclude the CLI fixture's schema template. Only count native UUIDs.
      let count = fs::read_dir(worker.home.join(".gemini/antigravity-cli/conversations"))?
        .filter_map(Result::ok)
        .filter(|entry| {
          let path = entry.path();
          path.extension().is_some_and(|ext| ext == "db")
            && path.file_stem().and_then(|s| s.to_str()).is_some_and(|s| uuid::Uuid::parse_str(s).is_ok())
        })
        .count();
      assert_eq!(count, usize::from(stage == "pull"));
    }
    request["operation"] = json!(format!("again-{stage}"));
    let retried = worker.run(begin, json!([request]))?;
    assert_eq!(retried["prepared"], request["operation"]);
    let saved = worker.run(finish, json!([{"operation":request["operation"],"commit":true}]))?;
    if stage == "fork" {
      assert_eq!(saved["turnCount"], 1);
      request["sessionId"] = saved["sessionId"].clone();
      request["nativeCount"] = json!(1);
      request["nativeVersion"] = saved["version"].clone();
      request["nativeHistory"] = json!([{"user":"补入问题","reply":"补入答复","agent":"kimi"}]);
    } else {
      assert_eq!(saved["sessionId"], request["sessionId"]);
      assert_eq!(saved["turnCount"], 2);
    }
  }
  assert!(!worker.home.join(".kimi-code/sent").exists());
  assert!(!worker.home.join(".gemini/antigravity-cli/conversations/sent").exists());
  Ok(())
}

#[test]
fn new_histories_preserve_unicode_and_refuse_preexisting_steps() -> Result<()> {
  let mut w = ProviderTest::new(|home, vars| {
    history_cli(home, vars)?;
    vars.remove("KIMI_FIXTURE");
    Ok(())
  })?;
  let models = w.run("agent-runtime:catalog", json!([true]))?;
  for runtime in ["claude", "antigravity"] {
    let req = json!({"runtime":runtime,"runId":uuid::Uuid::new_v4().to_string(),"model":models[runtime]["models"][0]["model"],
      "cwd":w.home.join("repo"),"prompt":"check-history","latestOnly":true,"handoff":true,
      "nativeHistory":[{"user":"用户消息","reply":"历史答复"}]});
    let result = w.run("agent-runtime:send", json!([req]))?;
    if runtime == "claude" {
      ensure!(result["turns"].to_string().contains("历史答复"), "{result}");
    } else {
      ensure!(result["turns"].to_string().contains("新的回复"), "{result}");
      let path = w.home.join(format!(".gemini/antigravity-cli/conversations/{SESSION}.db"));
      let db = rusqlite::Connection::open_with_flags(&path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?;
      let payload =
        db.query_row("SELECT step_payload FROM steps WHERE idx=1", [], |row| row.get::<_, Vec<u8>>(0))?;
      ensure!(String::from_utf8_lossy(&payload).contains("历史答复"));
      let mut second = req.clone();
      second["runId"] = json!(uuid::Uuid::new_v4().to_string());
      let id = w.send("agent-runtime:send", json!([second]))?;
      let reply = w.read_until(|msg| msg["id"] == id)?;
      ensure!(reply["data"]["ok"] == false, "{reply}");
      assert_eq!(db.query_row("SELECT COUNT(*) FROM steps", [], |row| row.get::<_, i64>(0))?, 2);
    }
  }
  Ok(())
}

fn endpoint(vars: &mut HashMap<String, String>, responses: Vec<Vec<u8>>) -> Result<()> {
  use std::{
    io::{BufRead, BufReader, Write},
    net::TcpListener,
  };
  let listener = TcpListener::bind(("127.0.0.1", 0))?;
  vars.insert("TEST_PORT".into(), listener.local_addr()?.port().to_string());
  listener.set_nonblocking(true)?;
  thread::spawn(move || {
    let deadline = Instant::now() + Duration::from_secs(20);
    for body in responses {
      let mut stream = loop {
        if let Ok((peer, _)) = listener.accept() {
          break peer;
        }
        if Instant::now() > deadline {
          return;
        }
        thread::sleep(Duration::from_millis(3));
      };
      stream.set_nonblocking(false).unwrap();
      stream.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
      stream.set_write_timeout(Some(Duration::from_secs(5))).unwrap();
      for line in BufReader::new(&stream).lines() {
        let line = line.unwrap_or_default();
        if line.is_empty() {
          break;
        }
      }
      let message =
        format!("HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: {}\r\n\r\n", body.len());
      stream.write_all(message.as_bytes()).and_then(|_| stream.write_all(&body)).unwrap();
    }
  });
  Ok(())
}

fn archive(unsafe_entry: bool) -> Result<Vec<u8>> {
  use std::io::{Cursor, Write};
  let mut zip = zip::ZipWriter::new(Cursor::new(vec![]));
  let options =
    zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
  zip.start_file(".kimi-plugin/plugin.json", options)?;
  zip.write_all(
    json!({"name":"demo","version":"1.0.0","description":"Demo","skills":["./skills/"]})
      .to_string()
      .as_bytes(),
  )?;
  let name = if unsafe_entry { "../outside.txt" } else { "skills/demo/SKILL.md" };
  zip.start_file(name, options)?;
  zip.write_all("示例说明".as_bytes())?;
  Ok(zip.finish()?.into_inner())
}

#[test]
fn plugin_marketplace_streams_zip_into_an_isolated_registry_and_rejects_escaping_paths() -> Result<()> {
  for reject in [false, true] {
    let mut w = ProviderTest::new(|home, vars| {
      let dir = home.join(".kimi-code/plugins");
      fs::create_dir_all(&dir)?;
      fs::write(
        dir.join("installed.json"),
        json!({"version":1,"plugins":[{"id":"other","enabled":false}]}).to_string(),
      )?;
      vars.insert("KIMI_CLI_PATH".into(), std::env::current_exe()?.to_string_lossy().into_owned());
      let catalog = json!({"plugins":[{"id":"demo","source":"./demo.zip"}]}).to_string();
      endpoint(vars, vec![catalog.into_bytes(), archive(reject)?])
    })?;
    let id = w.send(
      "agent-runtime:plugin-install",
      json!([{"runtime":"kimi","plugin":{"id":"demo@personal","name":"demo"}}]),
    )?;
    let msg = w.read_until(|m| m["id"] == id)?;
    ensure!(msg["data"]["ok"] == !reject, "{msg}");
    let dir = w.home.join(".kimi-code/plugins");
    let items: Value = serde_json::from_slice(&fs::read(dir.join("installed.json"))?)?;
    assert_eq!(items["plugins"][0]["id"], "other");
    assert_eq!(items["plugins"][0]["enabled"], false);
    let skill = dir.join("managed/demo/skills/demo/SKILL.md");
    if reject {
      assert!(!skill.exists());
      assert!(items["plugins"][1].is_null());
      assert!(msg["data"]["error"].as_str().unwrap().contains("escapes"), "{msg}");
    } else {
      assert_eq!(items["plugins"][1]["id"], "demo");
      assert_eq!(fs::read_to_string(skill)?, "示例说明");
    }
  }
  Ok(())
}

#[test]
fn verified_cli_download_rejects_corruption_before_installing() -> Result<()> {
  use sha2::{Digest, Sha256};
  let mut w = ProviderTest::new(|home, vars| {
    fake_cli(home, vars)?;
    let payload = fs::read(vars.remove("KIMI_CLI_PATH").unwrap())?;
    let digest = format!("{:x}", Sha256::digest(&payload));
    let entry = json!({"filename":format!("kimi-code-{}{}",crate::locator::KEY,std::env::consts::EXE_SUFFIX),
      "size":payload.len(),"checksum":digest});
    let manifest =
      json!({"version":"1.2.3","platforms":{(crate::locator::KEY):entry}}).to_string().into_bytes();
    let mut bad = payload.clone();
    bad[0] ^= 1;
    endpoint(vars, vec![b"1.2.3".to_vec(), manifest.clone(), bad, b"1.2.3".to_vec(), manifest, payload])
  })?;
  let status = |w: &mut ProviderTest| w.run("agent-runtime:cli-status", json!([]));
  assert_eq!(status(&mut w)?["kimi"]["source"], "missing");
  let id = w.send("agent-runtime:login", json!([{"runtime":"kimi"}]))?;
  let reply = w.read_until(|m| m["id"] == id)?;
  assert_eq!(reply["data"]["error"], "Install the CLI in Providers first.");
  let id = w.send("agent-runtime:prepare", json!(["kimi"]))?;
  let msg = w.read_until(|m| m["id"] == id)?;
  ensure!(msg["data"]["error"] == "DIGEST_MISMATCH", "{msg}");
  let installed =
    w.home.join(format!("profile/agent-runtimes/kimi/kimi{}", std::env::consts::EXE_SUFFIX));
  assert!(!installed.exists());
  let id = w.send("agent-runtime:prepare", json!(["kimi"]))?;
  for step in ["check", "download", "verify", "probe"] {
    w.read_until(|m| {
      m["channel"] == "agent-runtime:cli-progress"
        && m["data"]["runtime"] == "kimi"
        && m["data"]["detail"]["step"] == step
    })?;
  }
  assert_eq!(w.reply(id)?, true);
  assert!(installed.is_file());
  assert_eq!(status(&mut w)?["kimi"], json!({"source":"managed","managed":true}));
  let data = w.home.join(".kimi-code");
  fs::create_dir_all(&data)?;
  fs::write(data.join("session.jsonl"), "keep")?;
  assert_eq!(w.run("agent-runtime:uninstall", json!(["kimi"]))?, true);
  assert!(!installed.exists());
  assert_eq!(status(&mut w)?["kimi"]["source"], "missing");
  assert_eq!(fs::read_to_string(data.join("session.jsonl"))?, "keep");
  Ok(())
}

fn check_official_cli(agent: &str) -> Result<()> {
  let mut w = ProviderTest::with_network(true, |home, vars| {
    for name in ["TEMP", "TMP", "APPDATA", "LOCALAPPDATA"] {
      vars.insert(name.into(), home.to_string_lossy().into_owned());
    }
    Ok(())
  })?;
  let status = |w: &mut ProviderTest| w.run("agent-runtime:cli-status", json!([]));
  ensure!(status(&mut w)?[agent]["source"] == "missing", "Expected a clean profile");
  let id = w.send("agent-runtime:prepare", json!([agent]))?;
  let mut step = String::new();
  loop {
    let Event::Line(Service::Providers, 101, msg) = w.rx.recv_timeout(Duration::from_secs(100))? else {
      bail!("Worker stopped during {agent} installation")
    };
    if msg["id"] == id {
      ensure!(msg["data"]["ok"] == true, "{agent} failed at {step}: {}", msg["data"]["error"]);
      break;
    }
    if let Some(next) = msg["data"]["detail"]["step"].as_str().filter(|s| *s != step) {
      step = next.to_owned();
      eprintln!("{agent} {step}");
    }
  }
  assert_eq!(status(&mut w)?[agent]["source"], "managed");
  assert_eq!(w.run("agent-runtime:uninstall", json!([agent]))?, true);
  assert_eq!(status(&mut w)?[agent]["source"], "missing");
  eprintln!("{agent} removed");
  Ok(())
}

#[test]
#[ignore = "downloads and removes the official Kimi CLI in a disposable profile"]
fn official_cli_roundtrip_kimi() -> Result<()> {
  check_official_cli("kimi")
}

#[test]
#[ignore = "downloads and removes the official Claude CLI in a disposable profile"]
fn official_cli_roundtrip_claude() -> Result<()> {
  check_official_cli("claude")
}

#[test]
#[ignore = "downloads and removes the official Antigravity CLI in a disposable profile"]
fn official_cli_roundtrip_antigravity() -> Result<()> {
  check_official_cli("antigravity")
}
