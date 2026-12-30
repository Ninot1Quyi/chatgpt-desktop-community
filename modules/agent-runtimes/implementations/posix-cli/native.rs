use std::{
  fs::{File, OpenOptions},
  os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt, PermissionsExt},
  path::{Path, PathBuf},
  process::Command,
};
pub const SYSTEM: &str = "Darwin";

// Query only the target writer lock and require an exclusive lock report.
// PID and a desktop/CLI flag are the only information returned to the UI.
pub fn codex_writer(lock: &Path) -> Option<(u32, bool)> {
  let output = Command::new("/usr/sbin/lsof")
    .args(["-nP", "-Fpl", "-a", "-c", "codex", "--"])
    .arg(lock)
    .output()
    .ok()?;
  if !output.status.success() {
    return None;
  }
  let lines = std::str::from_utf8(&output.stdout).ok()?;
  let mut pids = lines.lines().filter_map(|line| line.strip_prefix('p'));
  let pid = pids.next()?.parse::<i32>().ok()?;
  if pid <= 0 || pids.next().is_some() || !lines.lines().any(|line| matches!(line, "lw" | "lW")) {
    return None;
  }
  let mut path = [0u8; libc::PROC_PIDPATHINFO_MAXSIZE as usize];
  let len = unsafe { libc::proc_pidpath(pid, path.as_mut_ptr().cast(), path.len() as u32) };
  if len <= 0 {
    return None;
  }
  let path = std::str::from_utf8(&path[..len as usize]).ok()?.trim_end_matches('\0');
  path.ends_with("/codex").then_some((pid as u32, path.ends_with("/Codex.app/Contents/Resources/codex")))
}

pub fn plugin_resources(home: &Path, exe: &Path) -> Vec<PathBuf> {
  let mut paths = Vec::new();
  if let Some(dir) = exe.parent().filter(|dir| dir.ends_with("MacOS")).and_then(Path::parent) {
    paths.push(dir.join("Resources"));
  }
  for directory in [PathBuf::from("/Applications"), home.join("Applications")] {
    for app in ["ChatGPT.app", "Codex.app"] {
      paths.push(directory.join(app).join("Contents/Resources"));
    }
  }
  paths
}

#[test]
fn plugin_resources_prefer_own_bundle_to_installed_apps() {
  let resources =
    plugin_resources(Path::new("/Users/test"), Path::new("/Example.app/Contents/MacOS/example"));
  assert_eq!(resources[0], Path::new("/Example.app/Contents/Resources"));
  assert_eq!(resources[1], Path::new("/Applications/ChatGPT.app/Contents/Resources"));
  assert_eq!(resources[4], Path::new("/Users/test/Applications/Codex.app/Contents/Resources"));
}

fn info() -> libc::utsname {
  let mut value: libc::utsname = unsafe { std::mem::zeroed() };
  unsafe {
    libc::uname(&mut value);
  }
  value
}
pub fn hostname() -> String {
  unsafe { std::ffi::CStr::from_ptr(info().nodename.as_ptr()) }.to_string_lossy().into_owned()
}
pub fn release() -> String {
  unsafe { std::ffi::CStr::from_ptr(info().release.as_ptr()) }.to_string_lossy().into_owned()
}
pub fn same(a: &std::ffi::OsStr, b: &std::ffi::OsStr) -> bool {
  a == b
}
use crate::agent_runtimes::FileIdentity;
pub fn file_identity(file: &File) -> std::io::Result<FileIdentity> {
  identity(&file.metadata()?)
}
pub fn path_identity(_: &Path, _: bool, stat: &std::fs::Metadata) -> std::io::Result<FileIdentity> {
  identity(stat)
}
fn identity(stat: &std::fs::Metadata) -> std::io::Result<FileIdentity> {
  Ok(FileIdentity {
    dev: stat.dev(),
    ino: stat.ino(),
    links: stat.nlink(),
    ctime_ms: Some(stat.ctime() as f64 * 1000. + stat.ctime_nsec() as f64 / 1_000_000.),
  })
}
pub fn open(path: &Path, options: &mut OpenOptions, mode: Option<u32>) -> std::io::Result<File> {
  options.mode(mode.unwrap_or(0o666)).custom_flags(libc::O_NOFOLLOW).open(path)
}
pub fn make_dir(path: &Path, recursive: bool, mode: Option<u32>) -> std::io::Result<()> {
  std::fs::DirBuilder::new().recursive(recursive).mode(mode.unwrap_or(0o777)).create(path)
}
pub fn chmod(path: &Path, mode: u32) -> std::io::Result<()> {
  std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode))
}
pub fn arguments(cmd: &mut Command, args: &[String], _: bool) -> anyhow::Result<()> {
  cmd.args(args);
  Ok(())
}
