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
  let root = root.join("codex-runtime").join(locator::KEY);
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

pub fn install_missing(root: &Path) -> Result<PathBuf> {
  ensure!(std::env::var_os("CODEX_CLI_PATH").is_none(), "Check CODEX_CLI_PATH or install Codex locally");
  let release = latest().map_err(|_| anyhow::anyhow!("Codex release unavailable"))?;
  stage(root, &release, true, |_| {}).map_err(|_| {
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
