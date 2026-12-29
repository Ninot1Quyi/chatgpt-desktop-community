use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};
pub mod avatar;
use std::{
  fs,
  io::Write,
  path::{Path, PathBuf},
  time::{Duration, Instant},
};

pub fn read(path: &Path) -> Result<Value> {
  match fs::read(path) {
    Ok(data) => {
      let value: Value = serde_json::from_slice(&data).context("Invalid application data")?;
      ensure!(value.is_object(), "Expected a JSON object in {}", path.display());
      Ok(value)
    }
    Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(json!({})),
    Err(error) => Err(error.into()),
  }
}

pub fn write(path: &Path, data: &Value) -> Result<()> {
  let parent = path.parent().context("Invalid application data path")?;
  fs::create_dir_all(parent)?;
  let mut temp = tempfile::NamedTempFile::new_in(parent)?;
  serde_json::to_writer(&mut temp, data)?;
  temp.flush()?;
  temp.as_file().sync_data()?;
  temp.persist(path)?;
  Ok(())
}

pub struct Preferences {
  pub root: PathBuf,
  pub home: PathBuf,
  pub values: Value,
  dirty: serde_json::Map<String, Value>,
  drafts: serde_json::Map<String, Value>,
  flush_at: Option<Instant>,
  pub revision: u64,
}

impl Preferences {
  pub fn open(root: PathBuf, home: PathBuf) -> Result<Self> {
    fs::create_dir_all(&root)?;
    let path = root.join("renderer-prefs.json");
    if !path.exists() {
      let mut candidates = ["Noma", "codex-desktop-rebuilt"]
        .into_iter()
        .filter_map(|old| {
          let legacy = root.parent()?.join(old).join("renderer-prefs.json");
          Some((fs::metadata(&legacy).ok()?.modified().ok()?, read(&legacy).ok()?))
        })
        .collect::<Vec<_>>();
      candidates.sort_by_key(|(time, _)| *time);
      if let Some((_, prefs)) = candidates.pop() {
        write(&path, &prefs)?;
      }
    }
    let mut values = read(&path)?;
    let drafts = read(&root.join("native-drafts.json"))?;
    for (key, draft) in drafts.as_object().unwrap() {
      if key.starts_with("composer.draft.") {
        values[key] = draft.clone();
      }
    }
    Ok(Self {
      root,
      home,
      values,
      dirty: Default::default(),
      drafts: Default::default(),
      flush_at: None,
      revision: 0,
    })
  }

  pub fn set(&mut self, key: &str, value: Value) -> Result<()> {
    ensure!(
      !key.is_empty() && key.len() <= 4096 && !matches!(key, "__proto__" | "prototype" | "constructor"),
      "Invalid preference key"
    );
    if key.starts_with("composer.draft.") {
      ensure!(value.is_object() || value.is_null(), "Invalid composer draft");
      if value.is_null() {
        self.values.as_object_mut().unwrap().remove(key);
      } else {
        self.values[key] = value.clone();
      }
      self.drafts.insert(key.into(), value);
      self.flush_at.get_or_insert_with(|| Instant::now() + Duration::from_millis(350));
      return Ok(());
    }
    self.values[key] = value.clone();
    self.dirty.insert(key.into(), value);
    self.flush_at = Some(Instant::now() + Duration::from_millis(150));
    Ok(())
  }

  pub fn deadline(&self) -> Option<Instant> {
    self.flush_at
  }

  pub fn flush(&mut self) -> Result<()> {
    self.flush_at = None;
    if !self.drafts.is_empty() {
      let path = self.root.join("native-drafts.json");
      let mut current = read(&path)?;
      for (key, draft) in &self.drafts {
        if draft.is_null() {
          current.as_object_mut().unwrap().remove(key);
        } else {
          current[key] = draft.clone();
        }
      }
      write(&path, &current)?;
      self.drafts.clear();
    }
    if self.dirty.is_empty() {
      return Ok(());
    }
    let path = self.root.join("renderer-prefs.json");
    let mut current = read(&path)?;
    current.as_object_mut().unwrap().extend(self.dirty.clone());
    write(&path, &current)?;
    self.dirty.clear();
    Ok(())
  }

  pub fn global_file(&self) -> PathBuf {
    self.home.join(".codex/.codex-global-state.json")
  }

  pub fn visibility(&mut self, change: Option<&Value>) -> Result<Value> {
    let path = self.root.join("chat-visibility.json");
    let mut entries = read(&path)?;
    if let Some(change) = change {
      let id = change["threadId"].as_str().unwrap_or_default();
      ensure!(!id.is_empty() && !id.starts_with("local-thread:"), "Invalid conversation");
      match change["status"].as_str() {
        Some("visible") => {
          entries.as_object_mut().unwrap().remove(id);
        }
        Some("archived" | "removed") => entries[id] = change["status"].clone(),
        _ => bail!("Invalid chat visibility change"),
      }
      write(&path, &entries)?;
      self.revision += 1;
    }
    Ok(json!({"revision":self.revision,"entries":entries}))
  }
}

impl Drop for Preferences {
  fn drop(&mut self) {
    let _ = self.flush();
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  #[test]
  fn preserves_current_preferences_and_ignores_invalid_legacy_data() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let root = dir.path().join("ChatGPT Desktop Community");
    let legacy = dir.path().join("Noma/renderer-prefs.json");
    let other = dir.path().join("codex-desktop-rebuilt/renderer-prefs.json");
    write(&legacy, &json!({"ui.theme":"dark"}))?;
    write(&other, &json!({"ui.theme":"light"}))?;
    fs::OpenOptions::new().write(true).open(&legacy)?.set_modified(std::time::SystemTime::UNIX_EPOCH)?;
    assert_eq!(Preferences::open(root.clone(), dir.path().into())?.values["ui.theme"], "light");
    write(&root.join("renderer-prefs.json"), &json!({"ui.theme":"system"}))?;
    write(&other, &json!({"ui.theme":"dark"}))?;
    assert_eq!(Preferences::open(root, dir.path().into())?.values["ui.theme"], "system");
    fs::write(other, b"[invalid")?;
    let dev = dir.path().join("ChatGPT Desktop Community Dev");
    assert_eq!(Preferences::open(dev, dir.path().into())?.values["ui.theme"], "dark");
    Ok(())
  }

  #[test]
  fn previous_profile_keeps_visibility_and_separates_drafts_after_reopening() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let root = dir.path().join("profile");
    let pref = json!({"community.providers":{"kimi":"enabled"},"ui.language":"zh-CN"});
    write(&root.join("renderer-prefs.json"), &pref)?;
    write(&root.join("chat-visibility.json"), &json!({"claude:old":"archived"}))?;
    {
      let mut profile = Preferences::open(root.clone(), dir.path().into())?;
      profile.set("composer.draft.codex", json!({"text":"draft"}))?;
      profile.visibility(Some(&json!({"threadId":"kimi:new","status":"removed","message":"private"})))?;
    }
    let mut profile = Preferences::open(root.clone(), dir.path().into())?;
    assert_eq!(read(&root.join("renderer-prefs.json"))?, pref);
    assert_eq!(profile.values["composer.draft.codex"]["text"], "draft");
    assert_eq!(
      profile.visibility(None)?["entries"],
      json!({"claude:old":"archived","kimi:new":"removed"})
    );
    profile.set("composer.draft.codex", Value::Null)?;
    profile.flush()?;
    assert_eq!(read(&root.join("native-drafts.json"))?, json!({}));
    Ok(())
  }

  #[test]
  fn preserves_unrelated_data_and_never_copies_legacy_files() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let root = temp.path().join("ChatGPT Desktop Community Dev");
    let legacy = temp.path().join("Noma");
    write(&legacy.join("renderer-prefs.json"), &json!({"ui.theme":"system"}))?;
    write(&legacy.join("Cache/ignored.json"), &json!({"ignored":true}))?;
    let mut prefs = Preferences::open(root.clone(), temp.path().into())?;
    assert_eq!(prefs.values["ui.theme"], "system");
    prefs.set("ui.theme", json!("dark"))?;
    write(&root.join("renderer-prefs.json"), &json!({"another": 1}))?;
    prefs.flush()?;
    assert_eq!(read(&root.join("renderer-prefs.json"))?, json!({"another":1,"ui.theme":"dark"}));
    assert!(!root.join("Cache").exists());
    assert!(prefs.visibility(Some(&json!({"threadId":"local-thread:x","status":"archived"}))).is_err());
    let updated = prefs.visibility(Some(&json!({"threadId":"kimi:a","status":"archived"})))?;
    assert_eq!(updated["revision"], 1);
    assert_eq!(updated["entries"]["kimi:a"], "archived");
    assert_eq!(
      prefs.visibility(Some(&json!({"threadId":"kimi:a","status":"visible"})))?["entries"],
      json!({})
    );
    Ok(())
  }
}
