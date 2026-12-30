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

// Restart Manager only enumerates handles here. The app never releases
// someone else's lock, terminates a process or reads its command line.
fn lock_process(lock: &Path) -> Option<(u32, String)> {
  use std::os::windows::{
    ffi::OsStrExt,
    io::{FromRawHandle, OwnedHandle},
  };
  use std::ptr::null;
  use windows_sys::Win32::{
    Foundation::FILETIME,
    System::{
      RestartManager::{
        CCH_RM_SESSION_KEY, RM_PROCESS_INFO, RmEndSession, RmGetList, RmRegisterResources, RmStartSession,
      },
      Threading::{
        GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW,
      },
    },
  };
  let path: Vec<u16> = lock.as_os_str().encode_wide().chain([0]).collect();
  let mut key = [0u16; CCH_RM_SESSION_KEY as usize + 1];
  let mut session = 0;
  let mut info = RM_PROCESS_INFO::default();
  let (mut need, mut count, mut reasons) = (0, 1, 0);
  // With more than one handle owner we cannot name a unique writer.
  let found = unsafe {
    if RmStartSession(&mut session, 0, key.as_mut_ptr()) != 0 {
      return None;
    }
    let ok = RmRegisterResources(session, 1, &path.as_ptr(), 0, null(), 0, null()) == 0
      && RmGetList(session, &mut need, &mut count, &mut info, &mut reasons) == 0
      && count == 1;
    RmEndSession(session);
    ok
  };
  if !found {
    return None;
  }
  let pid = info.Process.dwProcessId;
  let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
  if handle.is_null() {
    return None;
  }
  let process = unsafe { OwnedHandle::from_raw_handle(handle) };
  let mut time = FILETIME::default();
  let mut path = [0u16; 1024];
  let mut len = path.len() as u32;
  // A PID can be reused between the handle snapshot and opening the process.
  let start = info.Process.ProcessStartTime;
  let valid = unsafe {
    GetProcessTimes(
      process.as_raw_handle(),
      &mut time,
      &mut FILETIME::default(),
      &mut FILETIME::default(),
      &mut FILETIME::default(),
    ) != 0
      && time.dwLowDateTime == start.dwLowDateTime
      && time.dwHighDateTime == start.dwHighDateTime
      && QueryFullProcessImageNameW(process.as_raw_handle(), 0, path.as_mut_ptr(), &mut len) != 0
  };
  valid.then(|| (pid, String::from_utf16_lossy(&path[..len as usize]).to_ascii_lowercase()))
}

pub fn codex_writer(lock: &Path) -> Option<(u32, bool)> {
  let (pid, path) = lock_process(lock)?;
  let desktop = (path.contains(r"\windowsapps\openai.codex_")
    && path.ends_with(r"\app\resources\codex.exe"))
    || path.ends_with(r"\openai\codex\resources\codex.exe");
  path.ends_with(r"\codex.exe").then_some((pid, desktop))
}

#[test]
fn identify_only_a_live_owner_of_the_requested_lock() {
  let dir = tempfile::tempdir().unwrap();
  let path = dir.path().join("writer.lock");
  let file = File::create(&path).unwrap();
  file.lock().unwrap();
  assert_eq!(lock_process(&path).map(|x| x.0), Some(std::process::id()));
  assert!(codex_writer(&path).is_none());
  drop(file);
  assert!(lock_process(&path).is_none());
}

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
