use chrono::{Local, NaiveDate};
use serde_json::{Value, json};
use std::{
  fs,
  io::Write,
  path::{Path, PathBuf},
};
mod inspector;

const LIMIT: u64 = 2 * 1024 * 1024;

pub struct Logs(pub PathBuf);

impl Logs {
  pub fn new(profile: &Path) -> Self {
    Self(profile.join("logs/native"))
  }

  fn path(&self, day: NaiveDate) -> PathBuf {
    self.0.join(format!("desktop-{day}.log"))
  }

  pub fn info(&self) -> Value {
    json!({"directory":self.0,"logPath":self.path(Local::now().date_naive()),"version":env!("PRODUCT_VERSION")})
  }

  // No diagnostic context is serialized. Only short event names leave the
  // in-process store, never transcript fragments, paths or URL parameters.
  pub fn record(&self, key: &str) {
    let now = Local::now();
    let _ = self.append(key, now.date_naive(), &now.to_rfc3339());
  }

  fn append(&self, key: &str, day: NaiveDate, timestamp: &str) -> std::io::Result<()> {
    if key.is_empty() || key.len() > 96 || !key.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_') {
      return Ok(());
    }
    fs::create_dir_all(&self.0)?;
    let path = self.path(day);
    if !path.exists() || key == "app_start" {
      for entry in fs::read_dir(&self.0)?.flatten() {
        let name = entry.file_name();
        let Some(date) = name
          .to_str()
          .and_then(|s| s.strip_prefix("desktop-"))
          .and_then(|s| s.strip_suffix(".previous.log").or_else(|| s.strip_suffix(".log")))
          .filter(|s| s.len() == 10)
          .and_then(|s| s.parse::<NaiveDate>().ok())
        else {
          continue;
        };
        if (day - date).num_days() >= 7 && entry.file_type().is_ok_and(|ty| ty.is_file()) {
          let _ = fs::remove_file(entry.path());
        }
      }
    }
    if fs::metadata(&path).is_ok_and(|m| m.len() >= LIMIT) {
      fs::rename(&path, path.with_extension("previous.log"))?;
    }
    let mut file = fs::OpenOptions::new().create(true).append(true).open(path)?;
    writeln!(file, "{timestamp} {key}")
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn diagnostics_never_include_free_text_or_sign_in_urls() -> std::io::Result<()> {
    let dir = tempfile::tempdir()?;
    let log = Logs::new(dir.path());
    let day = Local::now().date_naive();
    log.append("account_refresh_started", day, "t")?;
    for rejected in
      ["https://example.invalid/?code=test", "Bearer sample", "file/path", "payload\nerror", ""]
    {
      log.append(rejected, day, "t")?;
    }
    assert_eq!(fs::read_to_string(log.path(day))?, "t account_refresh_started\n");
    Ok(())
  }

  #[test]
  fn diagnostics_rotate_and_keep_seven_local_calendar_days_only() -> std::io::Result<()> {
    let dir = tempfile::tempdir()?;
    let log = Logs::new(dir.path());
    let first = NaiveDate::from_ymd_opt(2024, 2, 27).unwrap();
    log.append("app_start", first, "t")?;
    fs::OpenOptions::new().write(true).open(log.path(first))?.set_len(LIMIT)?;
    log.append("provider_ready", first, "t")?;
    assert_eq!(fs::read_to_string(log.path(first))?, "t provider_ready\n");
    let previous = log.path(first).with_extension("previous.log");
    assert!(previous.exists());
    let other = log.0.join("unrelated.log");
    fs::write(&other, "preserved")?;
    for i in 1..=7 {
      log.append("event", first + chrono::Days::new(i), "t")?;
    }
    assert!(!log.path(first).exists() && !previous.exists());
    assert!(other.exists() && log.path(first + chrono::Days::new(1)).exists());
    Ok(())
  }
}
