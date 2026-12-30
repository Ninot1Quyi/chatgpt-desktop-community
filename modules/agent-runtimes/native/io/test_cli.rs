//! Standalone protocol peer compiled only by the provider integration test.
//! It has no dependencies and runs with an empty search path and an isolated home.
use std::io::{self, BufRead, Write};
fn main() {
  let mode = std::env::args().nth(1).unwrap();
  match mode.as_str() {
    "provider" => println!(
      "{}",
      r#"{"providers":{"local":{"type":"kimi"}},"models":{"kimi-lite":{"provider":"local","displayName":"Kimi Lite"}}}"#
    ),
    "models" => println!("sample-high\tSample (High)"),
    "usage" if std::env::args().skip(2).eq(["--json"]) => {
      let response = std::env::current_exe().unwrap().with_file_name("usage.json");
      println!("{}", std::fs::read_to_string(response).unwrap());
    }
    "--version" => println!("1.2.3"),
    "-p" => claude(),
    "acp" => acp(),
    _ => std::process::exit(2),
  }
}
fn claude() {
  let mut input = io::stdin().lock().lines();
  let line = input.next().unwrap().unwrap();
  let mut out = io::stdout().lock();
  let frame = r#"{"type":"assistant","message":{"content":[{"type":"text","text":"测试输出"}]}}"#;
  let first = frame.find('测').unwrap() + 1;
  out.write_all(&frame.as_bytes()[..first]).unwrap();
  out.flush().unwrap();
  std::thread::sleep(std::time::Duration::from_millis(24));
  out.write_all(&frame.as_bytes()[first..]).unwrap();
  writeln!(out).unwrap();
  out.flush().unwrap();
  if line.contains("wait-for-cancel") {
    std::thread::sleep(std::time::Duration::from_secs(8));
    return;
  }
  if !line.contains("check-history") {
    let next = input.next().unwrap().unwrap();
    assert!(next.contains("follow up"));
  }
  writeln!(out, "{}", r#"{"type":"result","is_error":false}"#).unwrap();
}
fn respond(id: &str, result: &str) {
  println!("{{\"jsonrpc\":\"2.0\",\"id\":{id},\"result\":{result}}}");
}
fn acp() {
  let mut pending = String::new();
  let gravity = std::env::var("GRAVITY_FIXTURE").ok();
  let quota = std::env::var_os("QUOTA_FIXTURE").map(std::path::PathBuf::from);
  let kimi = std::env::var_os("KIMI_FIXTURE").map(std::path::PathBuf::from);
  const FRESH: &str = "session_22222222-2222-2222-2222-222222222222";
  let update = |kind: &str, text: &str| {
    println!(
      r#"{{"jsonrpc":"2.0","method":"session/update","params":{{"sessionId":"{FRESH}","update":{{"sessionUpdate":"{kind}","content":{{"type":"text","text":"{text}"}}}}}}}}"#
    );
  };
  for message in io::stdin().lock().lines() {
    let line = message.unwrap();
    let Some(raw) = line.split_once("\"id\":").map(|s| s.1) else {
      continue;
    };
    let id = raw.split([',', '}']).next().unwrap();
    if let Some(home) = &quota {
      if line.contains("initialize") {
        // A second connection in this test would fail this exclusive create.
        std::fs::File::create_new(home.join("connection")).unwrap();
        respond(id, r#"{"agentCapabilities":{"_meta":{"antigravity":{"tier":true}}}}"#);
      } else if line.contains("session/new") {
        respond(id, &format!(r#"{{"sessionId":"{FRESH}"}}"#));
        println!(
          r#"{{"method":"session/update","params":{{"sessionId":"{FRESH}","update":{{"sessionUpdate":"available_commands_update","availableCommands":[{{"name":"usage","description":"Show session token usage and account quota"}}]}}}}}}"#
        );
      } else {
        assert!(line.contains("session/prompt") && line.contains(FRESH) && line.contains("\"/usage\""));
        let percent = std::fs::read_to_string(home.join("percent")).unwrap();
        update("agent_message_chunk", r"### Session\n- Context: 1 / 2 tokens (50%)\n\n### Quota\n");
        update("agent_message_chunk", &format!(r"- **Gemini**\n  - Weekly: {percent}%\n"));
        respond(id, r#"{"stopReason":"end_turn"}"#);
      }
    } else if line.contains("initialize") {
      respond(id, r#"{"agentCapabilities":{"loadSession":true}}"#);
    } else if line.contains("session/new")
      && let Some(root) = &kimi
    {
      let dir = root.join("sessions/repo").join(FRESH).join("agents/main");
      std::fs::create_dir_all(&dir).unwrap();
      if let Ok(mut file) = std::fs::File::create_new(dir.join("wire.jsonl")) {
        file
          .write_all(b"{\"type\":\"metadata\",\"protocol_version\":\"1.0\"}\n{\"type\":\"profile.bind\"}")
          .unwrap();
        let mut index =
          std::fs::OpenOptions::new().append(true).open(root.join("session_index.jsonl")).unwrap();
        index.write_all(&std::fs::read(root.join("additional-index")).unwrap()).unwrap();
      }
      respond(id, &format!(r#"{{"sessionId":"{FRESH}"}}"#));
    } else if line.contains("session/load")
      && let Some(root) = &kimi
    {
      assert!(line.contains(FRESH));
      update("user_message_chunk", "用户");
      update("user_message_chunk", "消息");
      update("agent_message_chunk", "历史答复");
      let wire = root.join("sessions/repo").join(FRESH).join("agents/main/wire.jsonl");
      if std::fs::read_to_string(wire).unwrap().contains("补入问题") {
        update("user_message_chunk", "补入问题");
        update("agent_message_chunk", "补入答复");
      }
      respond(id, "{}");
    } else if line.contains("session/prompt")
      && let Some(root) = &kimi
    {
      assert!(line.contains(FRESH));
      std::fs::write(root.join("sent"), b"ok").unwrap();
      update("agent_message_chunk", "新的回复");
      respond(id, r#"{"stopReason":"end_turn"}"#);
    } else if line.contains("session/new") && gravity.is_some() {
      let dir = std::path::PathBuf::from(gravity.as_ref().unwrap());
      let path = dir.join("11111111-1111-1111-1111-111111111111.db");
      if let Ok(mut db) = std::fs::File::create_new(path) {
        db.write_all(&std::fs::read(dir.join("template.db")).unwrap()).unwrap();
      }
      respond(id, r#"{"sessionId":"11111111-1111-1111-1111-111111111111"}"#);
    } else if line.contains("session/load")
      && let Some(dir) = &gravity
    {
      println!(
        "{}",
        r#"{"method":"session/update","params":{"sessionId":"11111111-1111-1111-1111-111111111111","update":{"sessionUpdate":"user_message_chunk","content":{"type":"text","text":"用户消息"}}}}"#
      );
      println!(
        "{}",
        r#"{"method":"session/update","params":{"sessionId":"11111111-1111-1111-1111-111111111111","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"历史答复"}}}}"#
      );
      let db = std::path::Path::new(dir).join("11111111-1111-1111-1111-111111111111.db");
      let suffix = "补入问题".as_bytes();
      if std::fs::read(db).unwrap().windows(suffix.len()).any(|w| w == suffix) {
        for (kind, text) in [("user_message_chunk", "补入问题"), ("agent_message_chunk", "补入答复")]
        {
          println!(
            r#"{{"method":"session/update","params":{{"sessionId":"11111111-1111-1111-1111-111111111111","update":{{"sessionUpdate":"{kind}","content":{{"type":"text","text":"{text}"}}}}}}}}"#
          );
        }
      }
      respond(id, r#"{"models":{"availableModels":[{"modelId":"sample-high"}]}}"#);
    } else if line.contains("session/prompt") && gravity.is_some() {
      std::fs::write(std::path::Path::new(gravity.as_ref().unwrap()).join("sent"), b"ok").unwrap();
      println!(
        "{}",
        r#"{"method":"session/update","params":{"sessionId":"11111111-1111-1111-1111-111111111111","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"新的回复"}}}}"#
      );
      respond(id, r#"{"stopReason":"end_turn"}"#);
    } else if line.contains("session/prompt") {
      pending = id.to_owned();
      println!(
        "{}",
        r#"{"jsonrpc":"2.0","id":801,"method":"session/request_permission","params":{"sessionId":"session_11111111-1111-1111-1111-111111111111","toolCall":{"title":"Test permission"},"options":[{"optionId":"yes","kind":"allow_once","name":"Allow"},{"optionId":"no","kind":"reject_once","name":"No"}]}}"#
      );
    } else if id == "801" {
      assert!(line.contains("\"optionId\":\"yes\""));
      println!(
        "{}",
        r#"{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"session_11111111-1111-1111-1111-111111111111","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"Kimi 回答"}}}}"#
      );
      respond(&pending, r#"{"stopReason":"end_turn"}"#);
    } else if line.contains("session/list") {
      respond(
        id,
        r#"{"sessions":[{"sessionId":"11111111-1111-1111-1111-111111111111","title":"中文历史","updatedAt":"2026-01-01T00:00:00Z"}]}"#,
      );
    } else if line.contains("session/new") {
      respond(id, r#"{"sessionId":"session_11111111-1111-1111-1111-111111111111"}"#);
    } else {
      respond(id, "{}");
    }
  }
}
