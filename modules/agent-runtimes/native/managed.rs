//! Install Codex off the application thread and reuse versioned runtime directories.
use crate::{locator, preferences};
use anyhow::{Context, Result, bail, ensure};
use flate2::read::GzDecoder;
use reqwest::blocking::Client;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
  fs::{self, File},
  io::{Read, Write},
  path::{Component, Path, PathBuf},
  process::Stdio,
  thread,
  time::{Duration, Instant},
};

const MAX_ARCHIVE: u64 = 1024 * 1024 * 1024;

#[derive(Debug)]
pub struct Release {
  pub version: String,
  url: String,
  digest: String,
  size: Option<u64>,
}

fn manifest(body: &str) -> Result<Release> {
  // This validator is the original, pure codex-release.cjs. Only plain JSON
  // is passed into the engine. The engine has no host APIs or file access.
  let rt = rquickjs::Runtime::new()?;
  let ctx = rquickjs::Context::full(&rt)?;
  let checked = ctx
    .with(|ctx| -> rquickjs::Result<String> {
      let validate: rquickjs::Function =
        ctx.eval(include_str!(concat!(env!("OUT_DIR"), "/codex-release.js")))?;
      validate.call((body,))
    })
    .context("Invalid Codex release")?;
  let result: Value = serde_json::from_str(&checked)?;
  let asset = &result["runtimes"][locator::KEY];
  ensure!(
    asset["target"] == locator::TRIPLE && asset["entrypoint"] == locator::ENTRY,
    "Unexpected Codex package target"
  );
  let size = asset["size"].as_u64();
  ensure!(size.is_none_or(|s| s <= MAX_ARCHIVE), "Codex package exceeds size limit");
  Ok(Release {
    version: result["version"].as_str().context("Invalid version")?.to_owned(),
    url: asset["downloadUrl"].as_str().context("Missing download URL")?.to_owned(),
    digest: asset["sha256"].as_str().context("Missing checksum")?.to_owned(),
    size,
  })
}

fn client(seconds: u64) -> Result<Client> {
  Ok(
    Client::builder()
      .user_agent(concat!("chatgpt-desktop-community/", env!("PRODUCT_VERSION")))
      .https_only(true)
      .connect_timeout(Duration::from_secs(10))
      .timeout(Duration::from_secs(seconds))
      .build()?,
  )
}

pub fn latest() -> Result<Release> {
  let response = client(15)?.get(env!("CODEX_RELEASE_API")).send()?.error_for_status()?;
  let mut body = String::new();
  response.take(4 * 1024 * 1024).read_to_string(&mut body)?;
  manifest(&body)
}

fn verified_file(
  source: impl Read,
  dest: &mut File,
  release: &Release,
  mut progress: impl FnMut(u64),
) -> Result<()> {
  let mut input = source.take(MAX_ARCHIVE + 1);
  let mut hash = Sha256::new();
  let mut received = 0;
  let mut buf = [0; 65536];
  let mut sent = Instant::now();
  loop {
    let n = input.read(&mut buf)?;
    if n == 0 {
      break;
    }
    received += n as u64;
    ensure!(received <= release.size.unwrap_or(MAX_ARCHIVE), "Invalid Codex package size");
    dest.write_all(&buf[..n])?;
    hash.update(&buf[..n]);
    if sent.elapsed() >= Duration::from_millis(150) {
      progress(received);
      sent = Instant::now();
    }
  }
  ensure!(
    release.size.is_none_or(|s| s == received) && format!("{:x}", hash.finalize()) == release.digest,
    "Codex package verification failed"
  );
  dest.sync_all()?;
  progress(received);
  Ok(())
}

fn extract(archive: impl Read, dir: &Path, version: &str) -> Result<PathBuf> {
  let mut packages = tar::Archive::new(GzDecoder::new(archive));
  let mut expanded = 0u64;
  for (index, entry) in packages.entries()?.enumerate() {
    let mut entry = entry?;
    let kind = entry.header().entry_type();
    ensure!(kind.is_dir() || kind.is_file(), "Unexpected file type in Codex package");
    ensure!(
      entry.path()?.components().all(|v| matches!(v, Component::Normal(_) | Component::CurDir)),
      "Invalid package path"
    );
    expanded = expanded.saturating_add(entry.size());
    ensure!(index < 10000 && expanded <= 3 * MAX_ARCHIVE, "Codex package exceeds extraction limit");
    ensure!(entry.unpack_in(dir)?, "Codex package path is outside its directory");
  }
  let info = preferences::read(&dir.join("codex-package.json"))?;
  let binary = dir.join(locator::ENTRY);
  ensure!(
    info["version"] == version
      && info["target"] == locator::TRIPLE
      && info["entrypoint"] == locator::ENTRY
      && fs::symlink_metadata(&binary)?.is_file(),
    "Unexpected Codex package contents"
  );
  Ok(binary)
}

pub fn probe(binary: &Path) -> Result<String> {
  let mut child = locator::command(binary)
    .arg("--version")
    .stdin(Stdio::null())
    .stderr(Stdio::null())
    .stdout(Stdio::piped())
    .spawn()?;
  let before = Instant::now();
  let mut output = child.stdout.take().context("No CLI version stream")?;
  let status = loop {
    if let Some(status) = child.try_wait()? {
      break status;
    }
    if before.elapsed() > Duration::from_secs(30) {
      let _ = child.kill();
      let _ = child.wait();
      bail!("Codex version check timed out");
    }
    thread::sleep(Duration::from_millis(20));
  };
  ensure!(status.success(), "Codex version check failed");
  let mut result = String::new();
  output.by_ref().take(16384).read_to_string(&mut result)?;
  let result = result.trim();
  let version = result
    .strip_prefix("codex-cli ")
    .unwrap_or(result)
    .split_whitespace()
    .next()
    .context("Missing Codex version")?;
  let parsed = semver::Version::parse(version)?;
  ensure!(parsed.pre.is_empty() && parsed.build.is_empty(), "Expected stable version");
  Ok(version.to_owned())
}

// A system CLI (including a binary found via PATH) is never a deletion
// target. Derive every path from the application root and the build target.
fn runtime_dir(root: &Path) -> Result<PathBuf> {
  let base = root.join("codex-runtime");
  let dir = base.join(locator::KEY);
  for path in [&base, &dir] {
    match fs::symlink_metadata(path) {
      Ok(meta) => ensure!(meta.is_dir(), "Invalid CLI directory"),
      Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
      Err(e) => return Err(e.into()),
    }
  }
  Ok(dir)
}

fn package_binary(base: &Path, version: &str) -> Option<PathBuf> {
  let parsed = semver::Version::parse(version).ok()?;
  if !parsed.pre.is_empty() || !parsed.build.is_empty() {
    return None;
  }
  let dir = base.join(version);
  let info = dir.join("codex-package.json");
  let binary = dir.join(locator::ENTRY);
  if !dir.symlink_metadata().ok()?.is_dir()
    || !info.symlink_metadata().ok()?.is_file()
    || !binary.parent()?.symlink_metadata().ok()?.is_dir()
    || !binary.symlink_metadata().ok()?.is_file()
  {
    return None;
  }
  let manifest = preferences::read(&info).ok()?;
  (manifest["target"] == locator::TRIPLE
    && manifest["version"] == version
    && manifest["entrypoint"] == locator::ENTRY)
    .then_some(binary)
}

fn active(base: &Path) -> Option<(PathBuf, bool)> {
  let path = base.join("active.json");
  if !path.symlink_metadata().ok()?.is_file() {
    return None;
  }
  let pointer = preferences::read(&path).ok()?;
  Some((package_binary(base, pointer["version"].as_str()?)?, pointer["automatic"] == true))
}

pub fn selected(root: &Path, original: &Path) -> Option<PathBuf> {
  if std::env::var_os("CODEX_CLI_PATH").is_some() {
    return None;
  }
  let (binary, automatic) = active(&runtime_dir(root).ok()?)?;
  (!automatic || !original.is_file()).then_some(binary)
}

pub fn status(root: &Path, binary: &Path) -> Value {
  let configured = std::env::var_os("CODEX_CLI_PATH").is_some();
  let base = runtime_dir(root);
  let managed = !configured && base.as_ref().is_ok_and(|dir| active(dir).is_some());
  let source = if binary.is_absolute() && binary.is_file() {
    if managed && base.as_ref().is_ok_and(|dir| binary.starts_with(dir)) { "managed" } else { "external" }
  } else if configured {
    "configured"
  } else if managed {
    "managed"
  } else if base.is_err() {
    "invalid"
  } else {
    "missing"
  };
  json!({"source":source, "managed":managed})
}

pub fn uninstall(root: &Path) -> Result<()> {
  let base = runtime_dir(root)?;
  let (binary, _) = active(&base).context("No app-managed CLI")?;
  // A manual upgrade can leave earlier versions alongside the active one.
  // Validate each package separately. Leave unrecognized entries untouched.
  for entry in fs::read_dir(&base)? {
    let entry = entry?;
    if let Some(name) = entry.file_name().to_str()
      && let Some(previous) = package_binary(&base, name)
      && previous != binary
    {
      fs::remove_dir_all(entry.path())?;
    }
  }
  let dir = binary.parent().and_then(Path::parent).context("Invalid CLI directory")?;
  ensure!(dir.parent() == Some(&base), "Invalid CLI directory");
  fs::remove_dir_all(dir)?;
  fs::remove_file(base.join("active.json"))?;
  Ok(())
}

fn publish(root: &Path, staged: &Path, version: &str, automatic: bool) -> Result<PathBuf> {
  let dest = root.join(version);
  let pointer = root.join("active.json");
  if dest.exists() {
    let active = preferences::read(&pointer)?;
    ensure!(active["version"] != version, "Version is already active");
    fs::rename(&dest, staged.with_file_name("previous"))?;
  }
  fs::rename(staged, &dest)?;
  preferences::write(&pointer, &json!({"version":version,"automatic":automatic}))?;
  Ok(dest.join(locator::ENTRY))
}

pub fn stage(
  root: &Path,
  release: &Release,
  automatic: bool,
  mut notify: impl FnMut(Value),
) -> Result<PathBuf> {
  ensure!(std::env::var_os("CODEX_CLI_PATH").is_none(), "Check CODEX_CLI_PATH or install Codex locally");
  let root = runtime_dir(root)?;
  fs::create_dir_all(&root)?;
  let temp = tempfile::Builder::new().prefix(".stage-").tempdir_in(&root)?;
  let package = temp.path().join("package");
  let archive = temp.path().join("download.tar.gz");
  fs::create_dir(&package)?;
  let response = client(900)?.get(&release.url).send()?.error_for_status()?;
  verified_file(response, &mut File::create(&archive)?, release, |received| {
    notify(json!({"step":"download","received":received,"total":release.size}));
  })?;
  notify(json!({"step":"extract"}));
  let binary = extract(File::open(archive)?, &package, &release.version)?;
  notify(json!({"step":"probe"}));
  ensure!(probe(&binary)? == release.version, "Unexpected Codex version");
  publish(&root, &package, &release.version, automatic)
}

pub fn install_missing(root: &Path, notify: impl FnMut(Value)) -> Result<PathBuf> {
  ensure!(std::env::var_os("CODEX_CLI_PATH").is_none(), "Check CODEX_CLI_PATH or install Codex locally");
  let release = latest().map_err(|_| anyhow::anyhow!("Codex release unavailable"))?;
  stage(root, &release, true, notify).map_err(|_| {
    anyhow::anyhow!("Could not prepare Codex. Check your connection or install Codex locally.")
  })
}

#[cfg(test)]
mod tests {
  use super::*;
  use flate2::{Compression, write::GzEncoder};

  fn mock_release(package: &[u8]) -> Value {
    let mut assets = vec![];
    for target in ["aarch64-apple-darwin", "x86_64-apple-darwin", "x86_64-pc-windows-msvc"] {
      let name = format!("codex-package-{target}.tar.gz");
      assets.push(json!({"name":name,"size":package.len(),"digest":format!("sha256:{:x}",Sha256::digest(package)),
        "browser_download_url":format!("https://github.com/openai/codex/releases/download/rust-v1.2.3/{name}")}));
    }
    json!({"tag_name":"rust-v1.2.3","assets":assets})
  }

  fn package(with_link: bool) -> Result<Vec<u8>> {
    let mut archive = tar::Builder::new(GzEncoder::new(Vec::new(), Compression::fast()));
    let manifest =
      json!({"version":"1.2.3","target":locator::TRIPLE,"entrypoint":locator::ENTRY}).to_string();
    for (path, data) in
      [("codex-package.json", manifest.as_bytes()), (locator::ENTRY, &b"inert test file"[..])]
    {
      let mut header = tar::Header::new_gnu();
      header.set_size(data.len() as u64);
      header.set_mode(0o644);
      header.set_cksum();
      archive.append_data(&mut header, path, data)?;
    }
    if with_link {
      let mut header = tar::Header::new_gnu();
      header.set_entry_type(tar::EntryType::Symlink);
      header.set_size(0);
      archive.append_link(&mut header, "link", "../other")?;
    }
    Ok(archive.into_inner()?.finish()?)
  }

  #[test]
  fn first_install_validates_manifest_bytes_and_target_before_publish() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let root = dir.path();
    let raw = package(false)?;
    let release = manifest(&mock_release(&raw).to_string())?;
    let mut received = 0;
    let mut file = tempfile::tempfile()?;
    verified_file(&raw[..], &mut file, &release, |n| received = n)?;
    assert_eq!(received, raw.len() as u64);
    assert!(verified_file(&raw[1..], &mut file, &release, |_| {}).is_err());
    let mut mutated = raw.clone();
    mutated[1] ^= 1;
    assert!(verified_file(&mutated[..], &mut file, &release, |_| {}).is_err());
    let staged = root.join("staged");
    fs::create_dir(&staged)?;
    assert!(extract(&package(true)?[..], &staged, &release.version).is_err());
    assert!(extract(&raw[..], &staged, "9.9.9").is_err());
    assert!(!root.join("active.json").exists());
    let path = extract(&raw[..], &staged, &release.version)?;
    assert_eq!(path, staged.join(locator::ENTRY));
    let binary = publish(root, &staged, &release.version, true)?;
    assert!(binary.is_file());
    assert_eq!(
      preferences::read(&root.join("active.json"))?,
      json!({"version":"1.2.3","automatic":true})
    );
    Ok(())
  }

  #[test]
  fn remove_only_verified_packages_for_this_target() -> Result<()> {
    let root = tempfile::tempdir()?;
    let base = runtime_dir(root.path())?;
    let unrelated = base.join("7.8.9");
    fs::create_dir_all(&unrelated)?;
    fs::write(unrelated.join("notes"), "keep")?;
    let history = root.path().join("sessions.jsonl");
    fs::write(&history, "keep")?;
    let external = root.path().join("codex-local");
    fs::write(&external, "system")?;
    for version in ["1.2.2", "1.2.3"] {
      let dir = base.join(version);
      fs::create_dir_all(dir.join("bin"))?;
      fs::write(dir.join(locator::ENTRY), "inert")?;
      preferences::write(
        &dir.join("codex-package.json"),
        &json!({"version":version,"target":locator::TRIPLE,"entrypoint":locator::ENTRY}),
      )?;
    }
    let pointer = base.join("active.json");
    for invalid in ["..", "../1.2.3", "7.8.9", "1.2.3-rc.1"] {
      preferences::write(&pointer, &json!({"version":invalid}))?;
      assert!(uninstall(root.path()).is_err());
      assert!(base.join("1.2.3").join(locator::ENTRY).is_file());
    }
    preferences::write(&pointer, &json!({"version":"1.2.3","automatic":true}))?;
    assert!(selected(root.path(), &external).is_none());
    uninstall(root.path())?;
    assert!(!pointer.exists());
    assert!(!base.join("1.2.2").exists());
    assert!(!base.join("1.2.3").exists());
    assert_eq!(fs::read_to_string(&history)?, "keep");
    assert_eq!(fs::read_to_string(&external)?, "system");
    assert_eq!(fs::read_to_string(unrelated.join("notes"))?, "keep");
    assert!(uninstall(root.path()).is_err());
    Ok(())
  }

  #[test]
  #[ignore = "downloads, verifies and removes the official Codex package in a disposable profile"]
  fn official_cli_roundtrip_codex() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut step = String::new();
    let binary = install_missing(root.path(), |detail| {
      if let Some(next) = detail["step"].as_str().filter(|s| *s != step) {
        step = next.to_owned();
        eprintln!("codex {step}");
      }
    })?;
    assert_eq!(status(root.path(), &binary)["source"], "managed");
    assert_eq!(selected(root.path(), Path::new("codex")).as_ref(), Some(&binary));
    uninstall(root.path())?;
    assert!(!binary.exists());
    assert_eq!(status(root.path(), &binary)["source"], "missing");
    Ok(())
  }

  #[test]
  fn shared_manifest_policy_rejects_replaced_urls_and_unstable_builds() {
    for key in ["draft", "prerelease"] {
      let mut data = mock_release(b"sample");
      data[key] = json!(true);
      assert!(manifest(&data.to_string()).is_err());
    }
    let mut data = mock_release(b"sample");
    data["assets"][0]["browser_download_url"] = json!("https://example.invalid/test");
    assert!(manifest(&data.to_string()).is_err());
  }
}
