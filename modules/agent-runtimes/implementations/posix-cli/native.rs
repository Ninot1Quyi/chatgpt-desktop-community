use std::{
  fs::{File, OpenOptions},
  os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt, PermissionsExt},
  path::Path,
  process::Command,
};
pub const SYSTEM: &str = "Darwin";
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
