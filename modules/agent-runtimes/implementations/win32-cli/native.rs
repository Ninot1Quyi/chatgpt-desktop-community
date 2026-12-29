use crate::agent_runtimes::FileIdentity;
use std::os::windows::fs::OpenOptionsExt;
use std::{
  fs::{File, OpenOptions},
  os::windows::{io::AsRawHandle, process::CommandExt},
  path::{Path, PathBuf},
  process::Command,
};
use windows_sys::Win32::Storage::FileSystem::{
  BY_HANDLE_FILE_INFORMATION, FILE_BASIC_INFO, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
  FileBasicInfo, GetFileInformationByHandle, GetFileInformationByHandleEx,
};

pub const SYSTEM: &str = "Windows_NT";

pub fn plugin_resources(home: &Path, exe: &Path) -> Vec<PathBuf> {
  let mut paths = Vec::new();
  if let Some(dir) = exe.parent() {
    paths.push(dir.join("resources"));
  }
  if let Some(local) = std::env::var_os("LOCALAPPDATA") {
    paths.push(PathBuf::from(local).join("Programs/OpenAI/Codex/resources"));
  }
  if let Some(programs) = std::env::var_os("ProgramFiles") {
    paths.push(PathBuf::from(programs).join("OpenAI/Codex/resources"));
  }
  paths.push(home.join("AppData/Local/Programs/OpenAI/Codex/resources"));
  paths
}

#[test]
fn plugin_resources_prefer_own_directory_to_installed_apps() {
  let home = Path::new("C:/Users/test");
  let resources = plugin_resources(home, Path::new("C:/Community/app.exe"));
  assert_eq!(resources[0], Path::new("C:/Community/resources"));
  assert!(resources.last().unwrap().ends_with("AppData/Local/Programs/OpenAI/Codex/resources"));
}

pub fn hostname() -> String {
  std::env::var("COMPUTERNAME").unwrap_or_default()
}
pub fn release() -> String {
  let version = windows_registry::LOCAL_MACHINE.open(r"SOFTWARE\Microsoft\Windows NT\CurrentVersion");
  version
    .and_then(|v| v.get_string("CurrentBuildNumber"))
    .map(|n| format!("10.0.{n}"))
    .unwrap_or_else(|_| "10.0".into())
}
pub fn same(a: &std::ffi::OsStr, b: &std::ffi::OsStr) -> bool {
  a.eq_ignore_ascii_case(b)
}
pub fn file_identity(file: &File) -> std::io::Result<FileIdentity> {
  let mut info: BY_HANDLE_FILE_INFORMATION = unsafe { std::mem::zeroed() };
  // Read the link count from the same open handle checked by the writer.
  if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
    return Err(std::io::Error::last_os_error());
  }
  let mut basic = FILE_BASIC_INFO::default();
  let ok = unsafe {
    GetFileInformationByHandleEx(
      file.as_raw_handle(),
      FileBasicInfo,
      std::ptr::from_mut(&mut basic).cast(),
      std::mem::size_of_val(&basic) as u32,
    )
  };
  Ok(FileIdentity {
    dev: info.dwVolumeSerialNumber.into(),
    ino: (u64::from(info.nFileIndexHigh) << 32) | u64::from(info.nFileIndexLow),
    links: info.nNumberOfLinks.into(),
    ctime_ms: (ok != 0 && basic.ChangeTime > 0)
      .then(|| (basic.ChangeTime - 116_444_736_000_000_000) as f64 / 10_000.),
  })
}
pub fn path_identity(path: &Path, follow: bool, _: &std::fs::Metadata) -> std::io::Result<FileIdentity> {
  let mut options = OpenOptions::new();
  let flags = if follow { 0 } else { FILE_FLAG_OPEN_REPARSE_POINT };
  let file = options.access_mode(0).custom_flags(flags | FILE_FLAG_BACKUP_SEMANTICS).open(path)?;
  file_identity(&file)
}
pub fn open(path: &Path, options: &mut OpenOptions, _: Option<u32>) -> std::io::Result<File> {
  options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT).open(path)
}
pub fn make_dir(path: &Path, recursive: bool, _: Option<u32>) -> std::io::Result<()> {
  std::fs::DirBuilder::new().recursive(recursive).create(path)
}
pub fn chmod(path: &Path, mode: u32) -> std::io::Result<()> {
  let mut perms = path.metadata()?.permissions();
  perms.set_readonly(mode & 0o200 == 0);
  std::fs::set_permissions(path, perms)
}
pub fn arguments(cmd: &mut Command, args: &[String], verbatim: bool) -> anyhow::Result<()> {
  if verbatim {
    // Only the two fixed launcher commands in this host use raw cmd syntax.
    anyhow::ensure!(
      cmd.get_program().to_string_lossy().to_ascii_lowercase().ends_with("cmd.exe")
        && args.iter().all(|s| !s.contains(['\r', '\n', '\0'])),
      "Invalid launcher"
    );
    for arg in args {
      cmd.raw_arg(arg);
    }
  } else {
    cmd.args(args);
  }
  Ok(())
}
