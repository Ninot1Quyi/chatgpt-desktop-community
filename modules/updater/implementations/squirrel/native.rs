use anyhow::Result;
use std::path::Path;

pub const INTERVAL: u64 = 6 * 60 * 60;
pub const FOCUS_INTERVAL: Option<u64> = None;
pub const RESTART_AFTER_DOWNLOAD: bool = false;

pub fn installed() -> bool {
  std::env::current_exe()
    .is_ok_and(|path| path.ancestors().any(|p| p.extension().is_some_and(|e| e == "app")))
}

pub fn install(path: &Path) -> Result<bool> {
  crate::locator::command("/usr/bin/open").arg(path).spawn()?;
  Ok(false)
}
