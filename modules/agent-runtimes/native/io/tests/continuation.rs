//! Optional end-to-end checks with installed CLIs. Only fixture exchanges
//! cross the loopback socket and every session belongs to a temporary home.
use super::*;
use std::{
  io::{BufRead, BufReader, Read, Write},
  net::{TcpListener, TcpStream},
};

fn reply(model: &Value, number: usize, claude: bool) -> String {
  let text = format!("本地回复 {number}");
  let id = format!("msg_{number}");
  if claude {
    [
      json!({"type":"message_start","message":{"id":id,"type":"message","role":"assistant",
        "content":[],"model":model,"stop_reason":null,"stop_sequence":null,"usage":{"input_tokens":120,"output_tokens":0}}}),
      json!({"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}),
      json!({"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":text}}),
      json!({"type":"content_block_stop","index":0}),
      json!({"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"output_tokens":9}}),
      json!({"type":"message_stop"}),
    ].iter().map(|row| format!("event: {}\ndata: {row}\n\n",row["type"].as_str().unwrap())).collect()
  } else {
    let mut stream = String::new();
    for (delta, finish) in [
      (json!({"role":"assistant","content":""}), None),
      (json!({"content":text}), None),
      (json!({}), Some("stop")),
    ] {
      let chunk = json!({"id":id,"object":"chat.completion.chunk","created":chrono::Utc::now().timestamp(),
        "model":model,"choices":[{"index":0,"delta":delta,"finish_reason":finish}]});
      stream.push_str(&format!("data: {chunk}\n\n"));
    }
    stream + "data: [DONE]\n\n"
  }
}

fn respond(mut socket: TcpStream, sent: &mpsc::Sender<Value>, number: &mut usize) -> Result<()> {
  socket.set_nonblocking(false)?;
  socket.set_read_timeout(Some(Duration::from_secs(4)))?;
  socket.set_write_timeout(Some(Duration::from_secs(4)))?;
  let mut reader = BufReader::new(&socket);
  let mut request = String::new();
  reader.read_line(&mut request)?;
  let mut length = 0;
  for line in reader.by_ref().lines() {
    let line = line?;
    if line.is_empty() {
      break;
    }
    if let Some((key, value)) = line.split_once(':')
      && key.eq_ignore_ascii_case("content-length")
    {
      length = value.trim().parse::<usize>()?;
    }
  }
  ensure!(length <= 8 * 1024 * 1024);
  let mut bytes = vec![0; length];
  reader.read_exact(&mut bytes)?;
  let (kind, body) = if request.contains("/count_tokens") {
    ("application/json", json!({"input_tokens":120}).to_string())
  } else if request.starts_with("POST /v1/messages") || request.starts_with("POST /v1/chat/completions") {
    let value: Value = serde_json::from_slice(&bytes)?;
    sent.send(value["messages"].clone())?;
    *number += 1;
    ("text/event-stream", reply(&value["model"], *number, request.contains("/v1/messages")))
  } else {
    // Auxiliary CLI endpoints are outside this conversation test.
    socket.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")?;
    return Ok(());
  };
  write!(
    socket,
    "HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Type: {kind}\r\nContent-Length: {}\r\n\r\n{body}",
    body.len()
  )?;
  Ok(())
}

fn run(runtime: &str, var: &str) -> Result<()> {
  let cli = PathBuf::from(std::env::var_os(var).with_context(|| format!("Set {var}"))?);
  ensure!(cli.is_absolute() && cli.is_file(), "Invalid {var}");
  let listener = TcpListener::bind(("127.0.0.1", 0))?;
  listener.set_nonblocking(true)?;
  let base = format!("http://{}", listener.local_addr()?);
  let (sent, traffic) = mpsc::channel();
  let (stop, stopped) = mpsc::channel::<()>();
  let server = thread::spawn(move || -> Result<()> {
    let mut number = 0;
    while let Err(mpsc::TryRecvError::Empty) = stopped.try_recv() {
      if let Ok((socket, _)) = listener.accept() {
        respond(socket, &sent, &mut number)?;
      } else {
        thread::sleep(Duration::from_millis(5));
      }
    }
    Ok(())
  });
  let mut w = ProviderTest::new(|home, vars| {
    for key in [
      "PATH",
      "PATHEXT",
      "ComSpec",
      "windir",
      "ProgramFiles",
      "ProgramData",
      "OS",
      "PROCESSOR_ARCHITECTURE",
    ] {
      if let Ok(s) = std::env::var(key) {
        vars.insert(key.to_string(), s);
      }
    }
    for key in ["APPDATA", "LOCALAPPDATA", "TEMP", "TMP", "TMPDIR"] {
      vars.insert(key.to_string(), home.to_string_lossy().into_owned());
    }
    for (key, value) in [
      ("GIT_TERMINAL_PROMPT", "0"),
      ("HTTP_PROXY", "http://127.0.0.1:2"),
      ("HTTPS_PROXY", "http://127.0.0.1:2"),
      ("NO_PROXY", "localhost,127.0.0.1"),
      ("KIMI_CODE_BASE_URL", &base),
      ("ANTHROPIC_BASE_URL", &base),
      ("ANTHROPIC_API_KEY", "local-fixture"),
      ("KIMI_CODE_API_KEY", "local-fixture"),
      ("DISABLE_TELEMETRY", "1"),
      ("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1"),
      ("CLAUDE_CODE_DISABLE_AUTO_MEMORY", "1"),
      ("DISABLE_AUTOUPDATER", "1"),
    ] {
      vars.insert(key.to_owned(), value.to_owned());
    }
    vars.insert(var.to_owned(), cli.to_string_lossy().into_owned());
    for (key, dir) in [("CLAUDE_CONFIG_DIR", ".claude"), ("KIMI_CODE_HOME", ".kimi-code")] {
      let root = home.join(dir);
      fs::create_dir_all(&root)?;
      vars.insert(key.into(), root.to_string_lossy().into_owned());
    }
    if runtime == "kimi" {
      fs::write(
        home.join(".kimi-code/config.toml"),
        format!(
          r#"default_model = "local-test"
[providers.local]
type = "kimi"
base_url = "{base}/v1"
api_key = "local-fixture"
[models.local-test]
provider = "local"
model = "local-test"
max_context_size = 32000
"#
        ),
      )?;
    }
    Ok(())
  })?;
  let cwd = w.home.join("repo");
  let mut version = Value::Null;
  let mut session_id = Value::Null;
  let mut expected = Vec::new();
  let model = if runtime == "kimi" { "local-test" } else { "sonnet" };
  for turn in 1..=2 {
    let user = format!("原问题 {turn}");
    let answer = format!("原答复 {turn}");
    let prompt = format!("继续检查 {turn}");
    let mut transfer = json!({
      "runtime":runtime,"cwd":cwd,"sessionId":session_id,"nativeVersion":version,
      "nativeCount": (turn - 1)*2, "nativeHistory":[{"user":user,"reply":answer,"agent":"codex"}]
    });
    // Cancel one Fork and one Pull at the final reversible step. Retry
    // with the original cursor, then let the real CLI reload its own files.
    let mut receipt = Value::Null;
    for commit in [false, true] {
      let operation = uuid::Uuid::new_v4().to_string();
      transfer["operation"] = json!(operation);
      let ready = w.run("agent-runtime:sync-history", json!([transfer]))?;
      assert_eq!(ready["prepared"], operation);
      let request = json!([{"operation":operation,"commit":commit}]);
      if commit {
        receipt = w.run("agent-runtime:finish-history", request)?;
      } else {
        let id = w.send("agent-runtime:finish-history", request)?;
        let response = w.read_until(|event| event["id"] == id)?;
        assert_eq!(response["data"]["unchanged"], true);
        ensure!(traffic.try_recv().is_err(), "Cancellation unexpectedly contacted a model");
      }
    }
    if turn == 1 {
      ensure!(receipt["sessionId"].is_string());
      session_id = receipt["sessionId"].clone();
    }
    assert_eq!(receipt["sessionId"], session_id);
    assert_eq!(receipt["turnCount"], turn * 2 - 1);
    ensure!(
      matches!(traffic.try_recv(), Err(mpsc::TryRecvError::Empty)),
      "Unexpected traffic or service failure while switching"
    );
    let result = w.run("agent-runtime:send",json!([{
      "runtime":runtime,"model":model,"cwd":cwd,"sessionId":session_id,
      "runId":uuid::Uuid::new_v4().to_string(),"prompt":prompt,"latestOnly":true,"handoff":true,"permission":"ask"
    }]))?;
    assert_eq!(result["thread"]["id"], format!("{runtime}:{}", session_id.as_str().unwrap()));
    version = result["version"].clone();
    let messages = traffic.recv_timeout(Duration::from_secs(4))?;
    expected.extend([("user", user), ("assistant", answer), ("user", prompt)]);
    let mut actual = Vec::new();
    for message in messages.as_array().context("No messages")? {
      let role = message["role"].as_str().unwrap_or_default();
      if !matches!(role, "user" | "assistant") {
        continue;
      }
      let mut collect = |text: &str| {
        if !text.starts_with("<system-reminder>") && !text.is_empty() {
          actual.push((role, text.to_owned()));
        }
      };
      if let Some(chunk) = message["content"].as_str() {
        collect(chunk);
      }
      if let Some(chunks) = message["content"].as_array() {
        for chunk in chunks {
          if let Some(body) = chunk["text"].as_str() {
            collect(body);
          }
        }
      }
    }
    ensure!(actual == expected, "Unexpected native history for {runtime} on turn {turn}");
    expected.push(("assistant", format!("本地回复 {turn}")));
  }
  drop(w);
  drop(stop);
  server.join().unwrap()?;
  assert!(traffic.try_recv().is_err(), "Unexpected model call");
  Ok(())
}

#[test]
#[ignore = "requires an installed Antigravity CLI and a disposable home"]
fn antigravity_cli_reopens_after_rollback_without_a_prompt() -> Result<()> {
  let cli = PathBuf::from(std::env::var_os("ANTIGRAVITY_CLI_PATH").context("Set ANTIGRAVITY_CLI_PATH")?);
  ensure!(cli.is_absolute() && cli.is_file(), "Invalid Antigravity CLI path");
  let worker = ProviderTest::new(|home, vars| {
    for key in [
      "APPDATA",
      "LOCALAPPDATA",
      "TEMP",
      "TMP",
      "TMPDIR",
      "XDG_CONFIG_HOME",
      "XDG_DATA_HOME",
      "XDG_CACHE_HOME",
    ] {
      vars.insert(key.into(), home.to_string_lossy().into_owned());
    }
    vars.insert("ANTIGRAVITY_CLI_PATH".into(), cli.to_string_lossy().into_owned());
    for key in ["HTTP_PROXY", "HTTPS_PROXY"] {
      vars.insert(key.into(), "http://127.0.0.1:2".into());
    }
    vars.insert("DISABLE_TELEMETRY".into(), "1".into());
    vars.insert("DISABLE_AUTOUPDATER".into(), "1".into());
    fs::create_dir_all(home.join(".gemini/antigravity-cli/conversations"))?;
    Ok(())
  })?;
  verify_rollback(worker, "antigravity")
}

#[test]
#[ignore = "requires an installed Claude Code CLI and local loopback sockets"]
fn claude_cli_reopens_and_appends_without_replaying_prompts() -> Result<()> {
  run("claude", "CLAUDE_CLI_PATH")
}
#[test]
#[ignore = "requires an installed Kimi Code CLI and local loopback sockets"]
fn kimi_cli_reopens_and_appends_without_replaying_prompts() -> Result<()> {
  run("kimi", "KIMI_CLI_PATH")
}
