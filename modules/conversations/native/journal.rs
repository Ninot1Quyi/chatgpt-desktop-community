use crate::preferences;
use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{collections::HashMap, fs, path::PathBuf};

pub fn digest(bytes: &[u8]) -> String {
  format!("{:x}", Sha256::digest(bytes))
}

pub struct Journal {
  dir: PathBuf,
  active: HashMap<String, u64>,
}

impl Journal {
  pub fn new(root: &std::path::Path) -> Self {
    Self { dir: root.join("conversation-links-v2"), active: Default::default() }
  }

  pub fn in_progress(&self) -> bool {
    !self.active.is_empty()
  }

  pub fn disconnect(&mut self, window: u64) {
    self.active.retain(|_, id| *id != window);
  }

  pub fn apply(&mut self, owner: u64, req: &Value) -> Result<Value> {
    let action = req["action"].as_str().context("Invalid conversation action")?;
    if action == "read" {
      let mut links = json!({});
      if self.dir.exists() {
        for entry in fs::read_dir(&self.dir)? {
          let path = entry?.path();
          let name = path.file_stem().and_then(|n| n.to_str()).unwrap_or_default();
          if !path.extension().is_some_and(|ext| ext == "json")
            || name.len() != 64
            || !name.bytes().all(|n| n.is_ascii_hexdigit())
          {
            continue;
          }
          let data = preferences::read(&path)?;
          let root = data["root"].as_str().context("Missing journal root")?;
          ensure!(digest(root.as_bytes()) == name, "Invalid conversation index");
          if data["link"].is_object() {
            links[root] = data["link"].clone();
          }
        }
      }
      return Ok(links);
    }
    let root = req["root"].as_str().context("Invalid conversation root")?;
    ensure!(
      !root.is_empty()
        && root.len() <= 1024
        && !matches!(root, "__proto__" | "constructor" | "prototype" | "toString" | "valueOf"),
      "Invalid conversation root"
    );
    let op =
      req["operation"].as_str().filter(|op| !op.is_empty()).context("Invalid conversation update")?;
    let path = self.dir.join(format!("{}.json", digest(root.as_bytes())));
    let mut data = preferences::read(&path)?;
    ensure!(data["root"].is_null() || data["root"] == root, "Invalid journal index");
    data["root"] = json!(root);
    if action == "commit"
      && data["pending"].is_null()
      && data["receipt"] == op
      && req["link"]["revision"].is_string()
      && data["link"]["revision"] == req["link"]["revision"]
    {
      return Ok(json!({"saved":true}));
    }
    if matches!(action, "begin" | "branch") {
      ensure!(
        data["link"]["revision"] == req["revision"],
        "Conversation changed in another window. Reload before sending."
      );
      ensure!(!self.active.contains_key(root), "A send is already in progress in another window");
      // A crashed window cannot commit a prepared worker. Older receipts
      // and anything past the write barrier remain protected from replay.
      if data["pending"]["preparing"] == true && data["pending"]["kind"].is_string() {
        data.as_object_mut().unwrap().remove("pending");
      }
      if !data["pending"].is_null() {
        let mut result = json!({"unresolved":data["pending"]["operation"]});
        if data["pending"]["kind"].is_string() {
          result["kind"] = data["pending"]["kind"].clone();
        }
        return Ok(result);
      }
      if action == "begin" {
        let mut pending = json!({"operation":op});
        if matches!(req["pending"]["kind"].as_str(), Some("fork" | "pull")) {
          pending["kind"] = req["pending"]["kind"].clone();
          if req["pending"]["preparing"] == true {
            pending["preparing"] = json!(true);
          }
        }
        for key in ["runtime", "target", "boundary", "inputDigest"] {
          if let Some(value) = req["pending"].get(key) {
            pending[key] = value.clone();
          }
        }
        data["pending"] = pending;
      } else {
        ensure!(
          data["link"].is_null() && req["link"]["parent"].is_string(),
          "Invalid conversation branch"
        );
        data["link"] = req["link"].clone();
      }
    } else {
      ensure!(
        data["pending"]["operation"] == op && self.active.get(root).is_none_or(|v| *v == owner),
        "Outdated conversation receipt"
      );
      match action {
        "unknown" => {
          self.active.remove(root);
          return Ok(Value::Null);
        }
        "writing" if self.active.get(root) == Some(&owner) && data["pending"]["preparing"] == true => {
          data["pending"].as_object_mut().unwrap().remove("preparing");
          if req["boundary"].is_string() {
            data["pending"]["boundary"] = req["boundary"].clone();
          }
        }
        "accept" | "commit" => {
          ensure!(data["pending"]["preparing"] != true, "Uncommitted history operation");
          ensure!(
            req["link"]["revision"].as_str().is_some_and(|r| !r.is_empty()),
            "Missing conversation revision"
          );
          data["link"] = req["link"].clone();
          if action == "commit" {
            data["receipt"] = json!(op);
          }
        }
        "cancel" if data["pending"]["kind"].is_string() && self.active.get(root) == Some(&owner) => {}
        // A declined turn/start never created a user turn. Keep the already
        // committed sync cursor and discard only this delivery reservation.
        "reject"
          if self.active.get(root) == Some(&owner)
            && data["pending"]["runtime"] == "codex"
            && data["pending"]["kind"].is_null()
            && data["pending"]["target"].is_string()
            && data["pending"]["inputDigest"].is_number() => {}
        "release" if !self.active.contains_key(root) => {}
        _ => bail!("Invalid conversation action"),
      }
      if !matches!(action, "accept" | "writing") {
        data.as_object_mut().unwrap().remove("pending");
      }
    }
    preferences::write(&path, &data)?;
    if data["pending"].is_null() {
      self.active.remove(root);
    } else {
      self.active.insert(root.to_owned(), owner);
    }
    Ok(json!({"saved":true}))
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  #[test]
  fn existing_links_resume_with_the_same_root_and_no_message_body() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let root = "codex:original";
    let path =
      temp.path().join("conversation-links-v2").join(format!("{}.json", digest(root.as_bytes())));
    let old = json!({"revision":"r1","sessions":{"codex":"original","kimi":"existing"}});
    preferences::write(&path, &json!({"root":root, "link":old}))?;
    let mut journal = Journal::new(temp.path());
    assert_eq!(journal.apply(1, &json!({"action":"read"}))?[root], old);
    let begin = json!({"root":root,"action":"begin","operation":"update","revision":"r1",
      "pending":{"kind":"pull","runtime":"codex","target":"original","input":"private message"}});
    journal.apply(1, &begin)?;
    assert!(!std::fs::read_to_string(&path)?.contains("private message"));
    drop(journal);
    let mut recovered = Journal::new(temp.path());
    assert_eq!(recovered.apply(2, &begin)?, json!({"unresolved":"update","kind":"pull"}));
    assert_eq!(recovered.apply(2, &json!({"action":"read"}))?[root], old);
    Ok(())
  }

  #[test]
  fn two_windows_cannot_commit_each_others_receipts() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let mut j = Journal::new(dir.path());
    let begin = json!({"action":"begin","root":"abc","operation":"op","pending":{"runtime":"codex","input":"sensitive"}});
    let commit = json!({"action":"commit","root":"abc","operation":"op","link":{"revision":"1"}});
    j.apply(1, &begin)?;
    assert!(j.apply(2, &begin).is_err());
    assert!(j.apply(2, &commit).is_err());
    assert!(j.in_progress());
    j.disconnect(1);
    assert!(!j.in_progress());
    assert_eq!(j.apply(2, &begin)?["unresolved"], "op");
    j.apply(2, &commit)?;
    assert_eq!(j.apply(2, &commit)?["saved"], true);
    let mut stale = commit.clone();
    stale["operation"] = json!("stale");
    assert!(j.apply(2, &stale).is_err());
    assert!(j.apply(1, &begin).is_err());
    assert_eq!(Journal::new(dir.path()).apply(1, &json!({"action":"read"}))?["abc"]["revision"], "1");
    Ok(())
  }

  #[test]
  fn rejected_codex_delivery_keeps_the_prior_cursor_and_unlocks_only_its_own_receipt() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let mut journal = Journal::new(dir.path());
    let sync = json!({"root":"chat","action":"begin","operation":"sync","pending":{"kind":"pull","runtime":"codex"}});
    let cursor = json!({"revision":"r1","cursors":{"codex":{"through":4}}});
    journal.apply(1, &sync)?;
    journal.apply(1, &json!({"root":"chat","action":"commit","operation":"sync","link":cursor}))?;
    let deliver = json!({"root":"chat","action":"begin","operation":"send","revision":"r1",
      "pending":{"runtime":"codex","target":"thread","inputDigest":12}});
    journal.apply(1, &deliver)?;
    let reject = json!({"root":"chat","action":"reject","operation":"send"});
    assert!(journal.apply(2, &reject).is_err());
    journal.apply(1, &reject)?;
    assert!(!journal.in_progress());
    assert_eq!(journal.apply(1, &json!({"action":"read"}))?["chat"], cursor);
    assert_eq!(journal.apply(2, &deliver)?["saved"], true);
    Ok(())
  }

  #[test]
  fn restart_skips_only_uncommitted_preparation_and_never_replays_a_possible_write() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let mut journal = Journal::new(dir.path());
    let begin = json!({"action":"begin","root":"abc","operation":"op",
      "pending":{"runtime":"antigravity","kind":"fork","preparing":true}});
    let write = json!({"action":"writing","root":"abc","operation":"op"});
    let commit = json!({"action":"commit","root":"abc","operation":"op","link":{"revision":"r1"}});
    journal.apply(1, &begin)?;
    assert!(journal.apply(2, &begin).is_err());
    assert!(journal.apply(2, &write).is_err());
    assert!(journal.apply(1, &commit).is_err());
    drop(journal);
    let mut next = Journal::new(dir.path());
    assert_eq!(next.apply(2, &begin)?["saved"], true);
    next.apply(2, &write)?;
    assert!(next.in_progress());
    next.disconnect(2);
    assert_eq!(next.apply(3, &begin)?, json!({"unresolved":"op","kind":"fork"}));
    Ok(())
  }

  #[test]
  fn only_the_local_sync_owner_can_cancel_before_writing() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let mut j = Journal::new(dir.path());
    let begin =
      json!({"action":"begin","root":"abc","operation":"op","pending":{"runtime":"kimi","kind":"fork"}});
    let cancel = json!({"action":"cancel","root":"abc","operation":"op"});
    j.apply(1, &begin)?;
    assert!(j.apply(2, &cancel).is_err());
    j.apply(1, &cancel)?;
    j.apply(1, &begin)?;
    assert!(j.in_progress());
    j.disconnect(1);
    assert!(!j.in_progress());
    assert_eq!(j.apply(2, &begin)?, json!({"unresolved":"op","kind":"fork"}));
    assert!(j.apply(2, &cancel).is_err());
    Ok(())
  }
}
