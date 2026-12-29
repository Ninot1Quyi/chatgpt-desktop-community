mod io;
pub mod managed;
pub mod marketplace;
mod profile;
pub mod versions;
use crate::{
  host::{Bus, Event},
  locator, preferences,
};
use anyhow::{Context, Result, ensure};
pub use profile::ProfileWindow;
use serde_json::{Value, json};
use std::{
  fs,
  io::{BufRead, BufReader, BufWriter, Write},
  path::{Path, PathBuf},
  process::{Child, ChildStdin, Command, Stdio},
  sync::mpsc,
  thread,
  time::{Duration, Instant},
};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Service {
  Codex,
  Providers,
}

pub(crate) struct FileIdentity {
  pub dev: u64,
  pub ino: u64,
  pub links: u64,
  pub ctime_ms: Option<f64>,
}

enum Worker {
  Codex { child: Child, input: mpsc::Sender<Value> },
  Providers(io::Providers),
}
pub struct Process {
  worker: Worker,
  pub generation: u64,
  pub deadline: Option<Instant>,
}

impl Process {
  fn launch(mut cmd: Command, service: Service, generation: u64, bus: &Bus) -> Result<Self> {
    let mut child = cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn()?;
    let reader = BufReader::new(child.stdout.take().unwrap());
    let stdin = child.stdin.take().unwrap();
    let (input, requests) = mpsc::channel::<Value>();
    let tx = bus.clone();
    thread::spawn(move || {
      for line in reader.lines() {
        let Ok(line) = line else {
          break;
        };
        if line.trim().is_empty() {
          continue;
        }
        if let Ok(value) = serde_json::from_str::<Value>(&line)
          && tx.send(Event::Line(service, generation, value)).is_err()
        {
          return;
        }
      }
      let _ = tx.send(Event::Eof(service, generation));
    });
    let tx = bus.clone();
    thread::spawn(move || {
      let mut writer = BufWriter::new(stdin);
      for value in requests {
        if write_line(&mut writer, &value).is_err() {
          let _ = tx.send(Event::Eof(service, generation));
          break;
        }
      }
    });
    Ok(Self { worker: Worker::Codex { child, input }, generation, deadline: None })
  }

  pub fn codex(path: &Path, generation: u64, bus: &Bus, isolated_home: Option<&Path>) -> Result<Self> {
    let mut cmd = locator::command(path);
    cmd
      .args([
        "-c",
        "features.code_mode_host=true",
        "-c",
        "features.realtime_conversation=true",
        "-c",
        "features.respect_system_proxy=true",
        "app-server",
        "--analytics-default-enabled",
      ])
      .env("LOG_FORMAT", "json")
      .env("RUST_LOG", "warn");
    if let Some(home) = isolated_home {
      cmd.env("CODEX_HOME", home);
    }
    let mut process = Self::launch(cmd, Service::Codex, generation, bus)
      .with_context(|| format!("Could not start {}", path.display()))?;
    process.deadline = Some(Instant::now() + Duration::from_secs(90));
    process.send(json!({"id":"initialize","method":"initialize","params":{
      "clientInfo":{"name":"chatgpt_desktop_community","title":env!("PRODUCT_NAME"),"version":env!("PRODUCT_VERSION")},
      "capabilities":{"experimentalApi":true}
    }}))?;
    Ok(process)
  }

  pub fn providers(generation: u64, bus: &Bus) -> Result<Self> {
    let worker = Worker::Providers(io::Providers::start(bus, generation)?);
    Ok(Self { worker, generation, deadline: None })
  }

  pub fn send(&self, value: Value) -> Result<()> {
    match &self.worker {
      Worker::Codex { input, .. } => {
        input.send(value).map_err(|_| anyhow::anyhow!("Runtime input was closed"))
      }
      Worker::Providers(bridge) => bridge.send(value),
    }
  }
}

fn write_line(writer: &mut BufWriter<ChildStdin>, value: &Value) -> Result<()> {
  serde_json::to_writer(&mut *writer, value)?;
  writer.write_all(b"\n")?;
  writer.flush()?;
  Ok(())
}

impl Drop for Process {
  fn drop(&mut self) {
    if let Worker::Codex { child, .. } = &mut self.worker {
      let _ = child.kill();
      let _ = child.wait();
    }
  }
}

pub fn managed_binary(root: &Path, original: &Path) -> Option<PathBuf> {
  if std::env::var_os("CODEX_CLI_PATH").is_some() {
    return None;
  }
  let base = root.join("codex-runtime").join(locator::KEY);
  let pointer = preferences::read(&base.join("active.json")).ok()?;
  if pointer["automatic"] == true && original != Path::new("codex") {
    return None;
  }
  let version = pointer["version"].as_str()?;
  let parts = version.split('.').collect::<Vec<_>>();
  if parts.len() != 3
    || !parts.iter().all(|part| !part.is_empty() && part.bytes().all(|b| b.is_ascii_digit()))
  {
    return None;
  }
  let dir = base.join(version);
  let manifest = preferences::read(&dir.join("codex-package.json")).ok()?;
  let binary = dir.join(locator::ENTRY);
  if manifest["target"] != locator::TRIPLE
    || manifest["version"] != version
    || manifest["entrypoint"] != locator::ENTRY
    || !fs::symlink_metadata(&binary).ok()?.is_file()
  {
    return None;
  }
  Some(binary)
}

pub fn filter_page(page: &mut Value, home: &Path, archived: bool) {
  if let Some(rows) = page["data"].as_array_mut() {
    rows.retain(|row| {
      if !row["id"].is_string()
        || row["deleted"] == true
        || !row["deletedAt"].is_null()
        || row["status"]["type"] == "deleted"
      {
        return false;
      }
      if !archived
        && (row["archived"] == true
          || !row["archivedAt"].is_null()
          || row["status"]["type"] == "archived")
      {
        return false;
      }
      let Some(path) = row["path"].as_str() else {
        return true;
      };
      let file = Path::new(locator::normalize(path));
      let in_archive = file.starts_with(home.join("archived_sessions"));
      if in_archive && !archived {
        return false;
      }
      if !file.starts_with(home.join("sessions")) && !in_archive {
        return true;
      }
      match file.metadata() {
        Ok(meta) => meta.is_file(),
        Err(e) => !matches!(e.kind(), std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory),
      }
    });
  }
}

pub fn check_models(params: &Value, models: &std::collections::HashSet<String>) -> Result<()> {
  for field in [&params["model"], &params["collaborationMode"]["settings"]["model"]] {
    if let Some(name) = field.as_str().filter(|m| !m.is_empty()) {
      ensure!(models.contains(name), "Model \"{name}\" does not belong to the Codex runtime");
    }
  }
  Ok(())
}

#[cfg(test)]
mod tests {
  use super::*;
  #[test]
  fn rejects_foreign_models_in_both_locations() {
    let set = ["gpt".to_string()].into_iter().collect();
    assert!(check_models(&json!({"model":"gpt"}), &set).is_ok());
    assert!(check_models(&json!({"model":"claude"}), &set).is_err());
    assert!(check_models(&json!({"collaborationMode":{"settings":{"model":"kimi"}}}), &set).is_err());
  }

  #[test]
  fn filters_only_local_missing_rollouts() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let home = temp.path();
    std::fs::create_dir_all(home.join("sessions"))?;
    std::fs::write(home.join("sessions/existing.jsonl"), b"{}")?;
    let mut page = json!({"nextCursor":"cursor","data":[
      {"id":"a","path":home.join("sessions/missing.jsonl")},
      {"id":"b","path":home.join("other/b.jsonl")},
      {"id":"c","archived":true},{"id":"d"},{"id":"e","deleted":true},
      {"id":"f","path":home.join("sessions/existing.jsonl")}
    ]});
    filter_page(&mut page, home, false);
    let ids: Vec<_> =
      page["data"].as_array().unwrap().iter().map(|v| v["id"].as_str().unwrap()).collect();
    assert_eq!(ids, ["b", "d", "f"]);
    assert_eq!(page["nextCursor"], "cursor");
    Ok(())
  }
}
