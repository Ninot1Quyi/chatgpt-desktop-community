//! Codex does not require the external providers worker. Its updates are
//! selected and installed by the process that owns the app-server.
use super::managed;
use crate::{
  host::{Bus, Event},
  preferences,
};
use anyhow::{Result, ensure};
use semver::Version;
use serde_json::{Value, json};
use std::{
  path::{Path, PathBuf},
  thread,
};

const DAY: i64 = 86_400_000;

pub enum Change {
  Checked(Value),
  Progress(Value),
  Finished { owner: u64, id: Value, success: bool },
}

fn remaining(snapshot: &Value, now: i64) -> Option<i64> {
  let stamp = snapshot["checkedAt"].as_i64()?;
  let elapsed = now.checked_sub(stamp)?;
  (0..DAY).contains(&elapsed).then_some(DAY.saturating_sub(elapsed))
}

pub fn due_in(row: &Value) -> u64 {
  remaining(row, chrono::Utc::now().timestamp_millis()).unwrap_or(DAY) as u64
}

fn inspect(root: &Path, binary: &Path, force: bool) -> Result<Value> {
  if !binary.is_file() {
    return Ok(json!({"phase":"missing"}));
  }
  let current = managed::probe(binary)?;
  let custom = std::env::var_os("CODEX_CLI_PATH").is_some();
  let cache = root.join("native-session").join("codex-version.json");
  let now = chrono::Utc::now().timestamp_millis();
  let mut previous = preferences::read(&cache).unwrap_or_default();
  if !force && previous["current"] == current && remaining(&previous, now).is_some() {
    previous["custom"] = json!(custom);
    return Ok(previous);
  }
  let row = match managed::latest() {
    Ok(found) => {
      let phase =
        if Version::parse(&found.version)? > Version::parse(&current)? { "available" } else { "current" };
      json!({"current":current,"latest":found.version,"custom":custom,"phase":phase,"checkedAt":now})
    }
    Err(_) => json!({"current":current,"custom":custom,"phase":"error","checkedAt":now}),
  };
  let _ = preferences::write(&cache, &row);
  Ok(row)
}

pub fn check(root: PathBuf, binary: PathBuf, force: bool, bus: Bus) {
  thread::spawn(move || {
    let result = inspect(&root, &binary, force).unwrap_or_else(|_| json!({"phase":"error"}));
    let _ = bus.send(Event::CodexVersion(Change::Checked(result)));
  });
}

pub fn eligible(row: &Value, requested: &str) -> bool {
  if row["custom"] == true
    || row["checking"] == true
    || !matches!(row["phase"].as_str(), Some("available" | "failed"))
    || row["latest"] != requested
  {
    return false;
  }
  let (Ok(version), Some(current)) =
    (Version::parse(requested), row["current"].as_str().and_then(|s| Version::parse(s).ok()))
  else {
    return false;
  };
  version.pre.is_empty() && version.build.is_empty() && version > current
}

pub fn install(root: PathBuf, binary: PathBuf, row: Value, owner: u64, id: Value, bus: Bus) {
  thread::spawn(move || {
    let progress = |detail| {
      let _ = bus.send(Event::CodexVersion(Change::Progress(detail)));
    };
    let result = (|| -> Result<()> {
      ensure!(managed::probe(&binary)? == row["current"], "Installation changed");
      progress(json!({"step":"release"}));
      // Ignore URLs, checksums and archive names from the UI or disk cache.
      let release = managed::latest()?;
      ensure!(eligible(&row, &release.version), "Release changed");
      managed::stage(&root, &release, false, progress)?;
      Ok(())
    })();
    let _ = bus.send(Event::CodexVersion(Change::Finished { owner, id, success: result.is_ok() }));
  });
}

#[cfg(test)]
mod tests {
  use super::*;
  #[test]
  fn no_stale_downgrade_preview_or_custom_binary_can_be_installed() {
    let mut row = json!({"current":"1.0.2","latest":"1.1.0","phase":"available","checkedAt":10});
    assert!(eligible(&row, "1.1.0"));
    assert!(!eligible(&row, "1.2.0"));
    assert_eq!(remaining(&row, 50), Some(DAY - 40));
    assert_eq!(remaining(&row, 9), None);
    assert_eq!(remaining(&row, DAY + 10), None);
    for value in ["0.9.0", "1.0.2", "2.0.0-beta.1", "dev"] {
      row["latest"] = json!(value);
      assert!(!eligible(&row, value));
    }
    row["latest"] = json!("1.1.0");
    row["custom"] = json!(true);
    assert!(!eligible(&row, "1.1.0"));
    row["custom"] = json!(false);
    row["checking"] = json!(true);
    assert!(!eligible(&row, "1.1.0"));
  }
}
