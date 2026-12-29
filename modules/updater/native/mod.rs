use crate::{
  host::{Bus, Event},
  update_host,
};
use anyhow::{Context, Result, ensure};
use semver::Version;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
  io::{Read, Write},
  path::{Path, PathBuf},
  thread,
  time::{Duration, Instant},
};

const REPO: &str = "Ninot1Quyi/chatgpt-desktop-community";
const MAX_DOWNLOAD: u64 = 512 * 1024 * 1024;

#[derive(Clone, Debug)]
pub struct Release {
  version: String,
  url: String,
  bytes: u64,
  digest: String,
}
pub enum Update {
  Checked(Result<Option<Release>>),
  Progress(u64),
  Downloaded(Result<PathBuf>),
}

pub struct Updater {
  pub state: Value,
  pub next: Option<Instant>,
  release: Option<Release>,
  staged: Option<PathBuf>,
  enabled: bool,
  last_check: Instant,
}

fn asset_name(version: &str) -> String {
  env!("UPDATE_INSTALLER").replace("__VERSION__", version)
}

fn checksum_name(version: &str) -> String {
  env!("UPDATE_CHECKSUM").replace("__VERSION__", version)
}

// Only the target-specific native installer from the repository's Latest
// release is eligible. Never accept a source URL or digest from a renderer.
fn select(release: &Value, current: &str) -> Result<Option<Release>> {
  if release["draft"] == true || release["prerelease"] == true {
    return Ok(None);
  }
  let tag = release["tag_name"].as_str().context("Missing tag")?;
  let version = tag.strip_prefix('v').unwrap_or(tag);
  if Version::parse(version)? <= Version::parse(current)? {
    return Ok(None);
  }
  let name = asset_name(version);
  // The previous client published the same installer names. Require the
  // matching Rust release marker before offering an in-place upgrade.
  let Some(assets) = release["assets"].as_array() else { return Ok(None) };
  let checksum = checksum_name(version);
  if !assets.iter().any(|a| a["name"] == checksum) {
    return Ok(None);
  }
  let Some(asset) = assets.iter().find(|a| a["name"] == name) else {
    return Ok(None);
  };
  let bytes = asset["size"].as_u64().context("Invalid size")?;
  ensure!((1..=MAX_DOWNLOAD).contains(&bytes), "Invalid update size");
  let url = format!("https://github.com/{REPO}/releases/download/{tag}/{name}");
  ensure!(asset["browser_download_url"] == url, "Invalid release URL");
  let digest =
    asset["digest"].as_str().and_then(|s| s.strip_prefix("sha256:")).context("Missing digest")?;
  ensure!(digest.len() == 64 && digest.bytes().all(|c| c.is_ascii_hexdigit()), "Invalid digest");
  Ok(Some(Release { version: version.to_owned(), url, bytes, digest: digest.to_ascii_lowercase() }))
}

fn client(timeout: u64) -> Result<reqwest::blocking::Client> {
  Ok(
    reqwest::blocking::Client::builder()
      .https_only(true)
      .connect_timeout(Duration::from_secs(10))
      .timeout(Duration::from_secs(timeout))
      .user_agent(concat!("chatgpt-desktop-community/", env!("PRODUCT_VERSION")))
      .build()?,
  )
}

fn latest() -> Result<Option<Release>> {
  let release = client(18)?
    .get(format!("https://api.github.com/repos/{REPO}/releases/latest"))
    .send()?
    .error_for_status()?
    .json::<Value>()?;
  select(&release, env!("PRODUCT_VERSION"))
}

fn verify(
  reader: &mut impl Read,
  release: &Release,
  mut sink: impl Write,
  mut progress: impl FnMut(u64),
) -> Result<()> {
  let mut hash = Sha256::new();
  let mut buf = [0; 65536];
  let (mut count, mut last) = (0, 0);
  loop {
    let n = reader.read(&mut buf)?;
    if n == 0 {
      break;
    }
    count += n as u64;
    ensure!(count <= release.bytes, "Unexpected installer size");
    hash.update(&buf[..n]);
    sink.write_all(&buf[..n])?;
    let percent = count * 100 / release.bytes;
    if percent != last {
      last = percent;
      progress(percent);
    }
  }
  ensure!(
    count == release.bytes && format!("{:x}", hash.finalize()) == release.digest,
    "Update verification failed"
  );
  Ok(())
}

fn download(root: PathBuf, release: &Release, bus: &Bus) -> Result<PathBuf> {
  let dir = root.join("native-updates");
  std::fs::create_dir_all(&dir)?;
  let path = dir.join(asset_name(&release.version));
  let mut file = tempfile::NamedTempFile::new_in(dir)?;
  let mut response = client(300)?.get(&release.url).send()?.error_for_status()?;
  verify(&mut response, release, &mut file, |percent| {
    let _ = bus.send(Event::Update(Update::Progress(percent)));
  })?;
  file.as_file().sync_all()?;
  file.persist(&path)?;
  Ok(path)
}

impl Updater {
  pub fn new(fixture: bool) -> Self {
    let enabled = !cfg!(debug_assertions) && !fixture;
    let next = (enabled && update_host::installed()).then(|| Instant::now() + Duration::from_secs(5));
    Self {
      enabled,
      last_check: Instant::now(),
      release: None,
      staged: None,
      next,
      state: json!({"status":if enabled{"idle"}else{"dev"},
      "manualDownload":enabled,"checking":false,"currentVersion":env!("PRODUCT_VERSION")}),
    }
  }
  pub fn focus_due(&self, now: Instant) -> bool {
    self.next.is_some()
      && update_host::FOCUS_INTERVAL
        .is_some_and(|interval| now.duration_since(self.last_check) >= Duration::from_secs(interval))
  }

  pub fn check(&mut self, bus: Bus) -> bool {
    if self.next.is_some() {
      self.next = Some(Instant::now() + Duration::from_secs(update_host::INTERVAL));
    }
    if !self.enabled
      || self.state["checking"] == true
      || matches!(self.state["status"].as_str(), Some("downloading" | "installing" | "downloaded"))
    {
      return false;
    }
    self.last_check = Instant::now();
    self.state["checking"] = json!(true);
    thread::spawn(move || {
      let _ = bus.send(Event::Update(Update::Checked(latest())));
    });
    true
  }
  pub fn install(&mut self, version: &str, busy: bool, root: &Path, bus: Bus) -> Result<&'static str> {
    let Some(release) = self.release.clone().filter(|v| v.version == version) else {
      return Ok("retry");
    };
    if self.state["checking"] == true
      || !matches!(self.state["status"].as_str(), Some("available" | "failed" | "downloaded"))
    {
      return Ok("retry");
    }
    if busy {
      return Ok("busy");
    }
    if self.staged.is_some() {
      return Ok(self.launch(update_host::install));
    }
    self.state["checkFailed"] = json!(false);
    self.state["status"] = json!("downloading");
    self.state["percent"] = json!(0);
    let root = root.to_path_buf();
    thread::spawn(move || {
      let done = download(root, &release, &bus);
      let _ = bus.send(Event::Update(Update::Downloaded(done)));
    });
    Ok("ok")
  }
  fn launch(&mut self, install: impl FnOnce(&Path) -> Result<bool>) -> &'static str {
    let (Some(path), Some(release)) = (self.staged.as_deref(), self.release.as_ref()) else {
      return "retry";
    };
    // The file can have changed while the user finished a task.
    let result = (|| -> Result<bool> {
      let mut file = std::fs::File::open(path)?;
      verify(&mut file, release, std::io::sink(), |_| {})?;
      install(path)
    })();
    match result {
      Ok(true) => {
        self.state["status"] = json!("installing");
        "quit"
      }
      Ok(false) => "ok",
      Err(_) => {
        self.staged = None;
        self.state["status"] = json!("failed");
        "failed"
      }
    }
  }

  pub fn handle(&mut self, event: Update, busy: bool) -> bool {
    let automatic = update_host::RESTART_AFTER_DOWNLOAD && self.next.is_some();
    self.handle_with(event, busy, automatic, update_host::install)
  }

  fn handle_with(
    &mut self,
    event: Update,
    busy: bool,
    automatic: bool,
    install: impl FnOnce(&Path) -> Result<bool>,
  ) -> bool {
    // A completed download follows an explicit click. If work started in
    // the meantime, the user decides when to restart via the updates row.
    let ready = matches!(&event, Update::Downloaded(Ok(_))) && self.state["status"] == "downloading";
    self.receive(event);
    ready && automatic && !busy && self.launch(install) == "quit"
  }

  fn receive(&mut self, event: Update) {
    match event {
      Update::Checked(result) => {
        self.state["checking"] = json!(false);
        self.state["checkFailed"] = json!(result.is_err());
        match result {
          Ok(release) => {
            self.release = release;
            self.staged = None;
            self.state["version"] = json!(self.release.as_ref().map(|v| v.version.as_str()));
            self.state["status"] = json!(if self.release.is_some() { "available" } else { "none" });
          }
          Err(_) if self.release.is_none() => self.state["status"] = json!("error"),
          Err(_) => {}
        }
      }
      Update::Progress(percent) => self.state["percent"] = json!(percent),
      Update::Downloaded(result) => {
        self.staged = result.ok();
        self.state["status"] = json!(if self.staged.is_some() { "downloaded" } else { "failed" });
      }
    }
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  #[test]
  fn disabled_update_checks_are_idle_and_an_offline_check_preserves_the_offer() {
    let (tx, rx) = std::sync::mpsc::channel();
    let mut updater = Updater::new(true);
    assert!(!updater.check(tx));
    assert!(updater.next.is_none() && rx.try_recv().is_err());
    let release =
      Release { version: "1.2.3-beta.1".into(), url: String::new(), bytes: 123, digest: String::new() };
    updater.receive(Update::Checked(Ok(Some(release))));
    updater.receive(Update::Checked(Err(anyhow::anyhow!("offline"))));
    assert_eq!(updater.state["status"], "available");
    assert_eq!(updater.state["version"], "1.2.3-beta.1");
    assert_eq!(updater.state["checkFailed"], true);
    updater.receive(Update::Checked(Ok(None)));
    assert_eq!(updater.state["status"], "none");
    assert!(updater.release.is_none() && updater.state["version"].is_null());
  }

  #[test]
  fn focus_checks_only_run_on_eligible_installations_after_the_interval() {
    let mut updater = Updater::new(true);
    let now = updater.last_check;
    assert!(!updater.focus_due(now + Duration::from_secs(90)));
    updater.next = Some(now + Duration::from_secs(300));
    assert!(!updater.focus_due(now + Duration::from_secs(59)));
    assert_eq!(updater.focus_due(now + Duration::from_secs(60)), update_host::FOCUS_INTERVAL == Some(60));
  }

  #[test]
  fn only_an_explicit_download_can_restart_an_idle_installed_app() -> Result<()> {
    let root = tempfile::tempdir()?;
    let file = root.path().join("installer");
    std::fs::write(&file, b"payload")?;
    let complete = || Update::Downloaded(Ok(file.clone()));
    let release = Release {
      version: "1.2.3".into(),
      url: String::new(),
      bytes: 7,
      digest: format!("{:x}", Sha256::digest(b"payload")),
    };
    for (busy, installed, clicked) in [(true, true, true), (false, false, true), (false, true, false)] {
      let mut updater = Updater::new(true);
      updater.receive(Update::Checked(Ok(Some(release.clone()))));
      if clicked {
        updater.state["status"] = json!("downloading");
      }
      assert!(!updater.handle_with(complete(), busy, installed, |_| panic!("unexpected restart")));
      assert_eq!(updater.state["status"], "downloaded");
    }
    let mut updater = Updater::new(true);
    updater.receive(Update::Checked(Ok(Some(release))));
    updater.state["status"] = json!("downloading");
    assert!(updater.handle_with(complete(), false, true, |path| {
      assert_eq!(path, file);
      Ok(true)
    }));
    assert_eq!(updater.state["status"], "installing");
    Ok(())
  }

  #[test]
  fn release_is_bound_to_repository_target_version_and_expected_bytes() -> Result<()> {
    let name = asset_name("1.2.3");
    let sample = b"test";
    let mut data = json!({"tag_name":"v1.2.3","assets":[{"name":name,"size":sample.len(),
      "digest":format!("sha256:{:x}",Sha256::digest(sample)),
      "browser_download_url":format!("https://github.com/{REPO}/releases/download/v1.2.3/{name}")}]});
    assert!(select(&data, "1.0.0")?.is_none());
    data["assets"].as_array_mut().unwrap().push(json!({"name":checksum_name("1.2.3")}));
    let release = select(&data, "1.0.0")?.unwrap();
    let root = tempfile::tempdir()?;
    let (tx, rx) = std::sync::mpsc::channel();
    let mut updater = Updater::new(true);
    updater.receive(Update::Checked(Ok(Some(release.clone()))));
    assert_eq!(updater.install("2.0.0", false, root.path(), tx.clone())?, "retry");
    assert_eq!(updater.install("1.2.3", true, root.path(), tx.clone())?, "busy");
    assert_eq!(updater.state["status"], "available");
    let stage = root.path().join("sample");
    std::fs::write(&stage, b"abcd")?;
    updater.receive(Update::Downloaded(Ok(stage)));
    assert_eq!(updater.install("1.2.3", true, root.path(), tx.clone())?, "busy");
    assert_eq!(updater.state["status"], "downloaded");
    assert_eq!(updater.install("1.2.3", false, root.path(), tx)?, "failed");
    assert!(updater.staged.is_none());
    assert!(rx.try_recv().is_err());
    verify(&mut &sample[..], &release, Vec::new(), |_| {})?;
    assert!(verify(&mut &b"abcd"[..], &release, Vec::new(), |_| {}).is_err());
    assert!(select(&data, "1.2.3")?.is_none());
    data["prerelease"] = json!(true);
    assert!(select(&data, "1.0.0")?.is_none());
    data["prerelease"] = json!(false);
    data["assets"][0]["browser_download_url"] = json!("https://example.invalid/download/installer");
    assert!(select(&data, "1.0.0").is_err());
    data["assets"][0]["name"] = json!("installer.exe");
    assert!(select(&data, "1.0.0")?.is_none());
    Ok(())
  }
}
