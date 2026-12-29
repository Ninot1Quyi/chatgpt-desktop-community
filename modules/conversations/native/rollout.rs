//! Follow only the active Codex session. An external CLI can start work
//! without sending command events to this window's app-server.
use crate::host::{Bus, Event};
use notify::{EventKind, RecursiveMode, Watcher};
use regex::Regex;
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
  fs::{self, File},
  io::{Read, Seek, SeekFrom},
  path::{Component, Path, PathBuf},
  sync::{LazyLock, mpsc},
  thread,
  time::Duration,
};

const LIMIT: u64 = 1024 * 1024;
const COALESCE: Duration = Duration::from_millis(400);

#[derive(Deserialize)]
struct Record {
  #[serde(rename = "type")]
  kind: String,
  payload: Call,
}
#[derive(Deserialize)]
struct Call {
  #[serde(rename = "type")]
  kind: String,
  call_id: String,
  name: Option<String>,
  input: Option<String>,
  arguments: Option<String>,
}

fn command(raw: &str) -> Option<String> {
  if let Ok(args) = serde_json::from_str::<Value>(raw)
    && let Some(cmd) = args["cmd"].as_str().filter(|s| !s.is_empty())
  {
    return Some(cmd.to_string());
  }
  // Some custom tools carry a JS object literal. Recognize a quoted
  // command string without evaluating the object's code.
  static CMD: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"(?:["']cmd["']|\bcmd)\s*:\s*"#).unwrap());
  let rest = raw.get(CMD.find(raw)?.end()..)?;
  let quote = rest.chars().next()?;
  if !matches!(quote, '"' | '\'' | '\x60') {
    return None;
  }
  let mut escaped = false;
  for (pos, ch) in rest.char_indices().skip(1) {
    if escaped {
      escaped = false;
      continue;
    }
    if ch == '\\' {
      escaped = true;
      continue;
    }
    if ch == quote {
      if pos == 1 {
        return None;
      }
      return if quote == '"' {
        serde_json::from_str::<String>(&rest[..=pos]).ok()
      } else {
        Some(rest[1..pos].replace(&format!("\\{quote}"), &quote.to_string()).replace("\\\\", "\\"))
      };
    }
  }
  None
}

fn activity(bytes: &[u8]) -> Value {
  let mut pending = std::collections::HashMap::new();
  for (index, line) in bytes.split(|n| *n == b'\n').enumerate() {
    let Ok(Record { kind, payload: call }) = serde_json::from_slice::<Record>(line) else {
      continue;
    };
    if kind != "response_item" {
      continue;
    }
    match call.kind.as_str() {
      "custom_tool_call" | "function_call" => {
        pending.entry(call.call_id.clone()).or_insert((index, call));
      }
      "custom_tool_call_output" | "function_call_output" => {
        pending.remove(&call.call_id);
      }
      _ => {}
    }
  }
  let Some((_, call)) = pending.into_values().max_by_key(|(index, _)| *index) else {
    return Value::Null;
  };
  let id = format!("rollout-{}", call.call_id);
  if let Some(cmd) = call.input.or(call.arguments).as_deref().and_then(command) {
    json!({"id":id,"type":"commandExecution","command":cmd,"status":"inProgress"})
  } else {
    json!({"id":id,"type":"dynamicToolCall","tool":call.name.as_deref().unwrap_or("tool"),"status":"inProgress"})
  }
}

fn resolve(root: &Path, file: &Path) -> Option<PathBuf> {
  if !file.is_absolute()
    || !file.starts_with(root)
    || file.extension()? != "jsonl"
    || file.components().any(|c| matches!(c, Component::ParentDir))
    || file.file_name()?.to_str()?.contains([':', '\0'])
  {
    return None;
  }
  let base = fs::canonicalize(root).ok()?;
  let parent = fs::canonicalize(file.parent()?).ok()?;
  if !parent.starts_with(base) {
    return None;
  }
  Some(parent.join(file.file_name()?))
}

fn read(path: &Path) -> Option<Value> {
  if !fs::symlink_metadata(path).ok()?.is_file() || fs::canonicalize(path).ok()? != path {
    return None;
  }
  let mut file = File::open(path).ok()?;
  let offset = file.metadata().ok()?.len().saturating_sub(LIMIT);
  file.seek(SeekFrom::Start(offset)).ok()?;
  let mut data = Vec::new();
  file.take(LIMIT).read_to_end(&mut data).ok()?;
  let start = if offset == 0 { 0 } else { data.iter().position(|c| *c == b'\n')? + 1 };
  Some(activity(&data[start..]))
}

pub struct Subscription {
  pub id: u64,
  stop: mpsc::Sender<Signal>,
}

enum Signal {
  Changed,
  Fallback,
  Stop,
}

fn watch(file: &Path, tx: mpsc::Sender<Signal>) -> Option<notify::RecommendedWatcher> {
  let name = file.file_name()?.to_owned();
  let directory = file.parent()?.to_owned();
  let mut watcher =
    notify::recommended_watcher(move |event: notify::Result<notify::Event>| match event {
      Ok(e)
        if !matches!(e.kind, EventKind::Access(_))
          && (e.need_rescan()
            || e.paths.iter().any(|p| p == &directory || p.file_name() == Some(&name))) =>
      {
        let _ = tx.send(Signal::Changed);
      }
      Err(_) => {
        let _ = tx.send(Signal::Fallback);
      }
      _ => {}
    })
    .ok()?;
  watcher.watch(file.parent()?, RecursiveMode::NonRecursive).ok()?;
  Some(watcher)
}

fn stamp(path: &Path) -> Option<(u64, Option<std::time::SystemTime>)> {
  let stat = path.symlink_metadata().ok()?;
  stat.is_file().then(|| (stat.len(), stat.modified().ok()))
}

impl Subscription {
  pub fn start(id: u64, owner: u64, home: &str, file: &str, bus: Bus) -> Option<Self> {
    let path = resolve(&Path::new(home).join("sessions"), Path::new(file))?;
    Self::subscribe(id, owner, path, bus, watch)
  }

  fn subscribe(
    id: u64,
    owner: u64,
    path: PathBuf,
    bus: Bus,
    monitor: fn(&Path, mpsc::Sender<Signal>) -> Option<notify::RecommendedWatcher>,
  ) -> Option<Self> {
    let (tx, rx) = mpsc::channel();
    let mut watcher = monitor(&path, tx.clone());
    thread::Builder::new()
      .name("session-activity".to_owned())
      .spawn(move || {
        let mut last = Value::Null;
        loop {
          // Take the stamp before reading so an append racing the read cannot
          // be mistaken for data that was already delivered.
          let seen = stamp(&path);
          let item = read(&path).unwrap_or_default();
          if item != last {
            let message = json!({"channel":"rollout:activity","data":{"id":id,"item":item}});
            if bus.send(Event::Action(owner, message)).is_err() {
              return;
            }
            last = item;
          }
          let mut due = None;
          loop {
            let event = if let Some(instant) = due {
              let now = std::time::Instant::now();
              if now >= instant {
                break;
              }
              rx.recv_timeout(instant - now)
            } else {
              // FSEvents can coalesce writes made with an open file handle.
              // Recheck only this file's metadata and leave idle windows quiet.
              let idle = watcher.is_some() && last.is_null();
              rx.recv_timeout(Duration::from_secs(if idle { 15 } else { 1 }))
            };
            match event {
              Ok(Signal::Stop) | Err(mpsc::RecvTimeoutError::Disconnected) => return,
              Ok(Signal::Changed) => {
                due.get_or_insert_with(|| std::time::Instant::now() + COALESCE);
              }
              Ok(Signal::Fallback) => {
                watcher = None;
                break;
              }
              Err(mpsc::RecvTimeoutError::Timeout) if due.is_some() => break,
              Err(mpsc::RecvTimeoutError::Timeout) => {
                if seen != stamp(&path) {
                  break;
                }
              }
            }
          }
        }
      })
      .ok()?;
    Some(Self { id, stop: tx })
  }
}

impl Drop for Subscription {
  fn drop(&mut self) {
    let _ = self.stop.send(Signal::Stop);
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use std::io::Write;
  #[test]
  fn pending_calls_only() {
    let mut lines = vec![
      json!({"type":"response_item","payload":{"type":"function_call","call_id":"1","arguments":"{\"cmd\":\"git status\"}"}}),
      json!({"type":"response_item","payload":{"type":"custom_tool_call","call_id":"2","name":"list","input":"nothing"}}),
    ];
    let parse = |rows: &[Value]| {
      activity(rows.iter().map(Value::to_string).collect::<Vec<_>>().join("\n").as_bytes())
    };
    assert_eq!(parse(&lines)["tool"], "list");
    lines.push(json!({"type":"response_item","payload":{"type":"custom_tool_call_output","call_id":"2","output":"private"}}));
    assert_eq!(parse(&lines)["command"], "git status");
    assert!(!parse(&lines).to_string().contains("private"));
    lines.push(json!({"type":"response_item","payload":{"type":"function_call_output","call_id":"1"}}));
    assert!(parse(&lines).is_null());
    assert_eq!(command(r"run({cmd:'echo \'hello\''})").as_deref(), Some("echo 'hello'"));
    assert!(command(r"{cmd:danger()}").is_none());
  }
  #[test]
  fn watches_one_jsonl_and_clears_completed_work() -> anyhow::Result<()> {
    let tmp = tempfile::tempdir()?;
    let root = tmp.path().join("sessions");
    fs::create_dir(&root)?;
    let path = root.join("sample.jsonl");
    assert!(resolve(&root, &root.join("../outside.jsonl")).is_none());
    assert!(resolve(&root, &tmp.path().join("outside.jsonl")).is_none());
    assert!(resolve(&root, &root.join("sample.json")).is_none());
    let mut file = File::create(&path)?;
    writeln!(
      file,
      "{}",
      json!({"type":"response_item","payload":{"type":"function_call","call_id":"x","name":"example"}})
    )?;
    let (bus, rx) = mpsc::channel();
    let subscription =
      Subscription::start(7, 2, tmp.path().to_str().unwrap(), path.to_str().unwrap(), bus).unwrap();
    let take = || match rx.recv_timeout(Duration::from_secs(6)).expect("rollout activity update") {
      Event::Action(2, data) if data["data"]["id"] == 7 => data["data"]["item"].clone(),
      _ => panic!("unexpected subscription"),
    };
    assert_eq!(take()["tool"], "example");
    writeln!(
      file,
      "{}",
      json!({"type":"response_item","payload":{"type":"function_call_output","call_id":"x"}})
    )?;
    file.sync_all()?;
    assert_eq!(take(), Value::Null);
    drop(subscription);
    assert!(matches!(rx.recv_timeout(Duration::from_secs(3)), Err(mpsc::RecvTimeoutError::Disconnected)));
    Ok(())
  }

  #[test]
  fn a_missed_notification_does_not_leave_a_completed_call_running() -> anyhow::Result<()> {
    let root = tempfile::tempdir()?;
    let path = root.path().canonicalize()?.join("silent.jsonl");
    let mut file = File::create(&path)?;
    writeln!(
      file,
      "{}",
      json!({"type":"response_item","payload":{"type":"function_call","call_id":"x","name":"example"}})
    )?;
    let (bus, rx) = mpsc::channel();
    let _subscription =
      Subscription::subscribe(9, 3, path, bus, |_, _| notify::recommended_watcher(|_| {}).ok()).unwrap();
    for pending in [true, false] {
      let Event::Action(3, data) = rx.recv_timeout(Duration::from_secs(5))? else {
        panic!("unexpected session update");
      };
      assert_eq!(data["data"]["item"].is_object(), pending);
      if pending {
        writeln!(
          file,
          "{}",
          json!({"type":"response_item","payload":{"type":"function_call_output","call_id":"x"}})
        )?;
        file.sync_all()?;
      }
    }
    Ok(())
  }
}
