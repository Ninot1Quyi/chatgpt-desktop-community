use anyhow::{Context, Result, ensure};
use std::path::Path;

pub const INTERVAL: u64 = 300;
pub const FOCUS_INTERVAL: Option<u64> = Some(60);
pub const RESTART_AFTER_DOWNLOAD: bool = true;

pub fn installed() -> bool {
  let Ok(exe) = std::env::current_exe() else { return false };
  let key =
    concat!(r"Software\Microsoft\Windows\CurrentVersion\Uninstall\", env!("PRODUCT_ID"), ".native");
  let Ok(dir) =
    windows_registry::CURRENT_USER.open(key).and_then(|entry| entry.get_string("InstallLocation"))
  else {
    return false;
  };
  matches_installation(&exe, Path::new(&dir))
}

fn matches_installation(exe: &Path, root: &Path) -> bool {
  let registered = root.join(concat!(env!("CARGO_PKG_NAME"), ".exe"));
  root.is_absolute()
    && root.join("Uninstall.exe").is_file()
    && registered.is_file()
    && !registered.is_symlink()
    && matches!((registered.canonicalize(), exe.canonicalize()), (Ok(a), Ok(b)) if a == b)
}

pub fn install(path: &Path) -> Result<bool> {
  let exe = std::env::current_exe()?;
  let mut command = crate::locator::command(path);
  command.args(["/S", "/UPDATE"]).arg(format!("/WAITPID={}", std::process::id()));
  if !installed() {
    // A portable update must replace the copy the user actually started.
    // Never pass a directory supplied by a renderer or a release manifest.
    command.arg("/PORTABLE").env("COMMUNITY_PORTABLE_ROOT", portable_root(&exe)?);
  }
  command.spawn()?;
  Ok(true)
}

fn portable_root(exe: &Path) -> Result<&Path> {
  let dir = exe.parent().context("Missing portable directory")?;
  let name = concat!(env!("CARGO_PKG_NAME"), ".exe");
  ensure!(
    dir.is_absolute()
      && exe.file_name().is_some_and(|s| s.eq_ignore_ascii_case(name))
      && exe.symlink_metadata()?.is_file()
      && dir.symlink_metadata()?.is_dir()
      && exe.as_os_str().len() < 950,
    "Unexpected portable application path"
  );
  // Check writability while the old window is still open.
  tempfile::NamedTempFile::new_in(dir)?.close()?;
  Ok(dir)
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn portable_updates_use_only_the_running_application_directory() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let exe = dir.path().join(concat!(env!("CARGO_PKG_NAME"), ".exe"));
    assert!(portable_root(&exe).is_err());
    std::fs::write(&exe, b"sample")?;
    assert_eq!(portable_root(&exe)?, dir.path());
    let other = dir.path().join("unrelated.exe");
    std::fs::write(&other, b"other")?;
    assert!(portable_root(&other).is_err());
    assert_eq!(std::fs::read(&other)?, b"other");
    Ok(())
  }

  #[test]
  fn a_portable_copy_beside_an_unrelated_uninstaller_stays_manual() -> Result<()> {
    let installed = tempfile::tempdir()?;
    let portable = tempfile::tempdir()?;
    let exe = |base: &Path| base.join(concat!(env!("CARGO_PKG_NAME"), ".exe"));
    for base in [portable.path(), installed.path()] {
      std::fs::write(exe(base), b"sample")?;
    }
    std::fs::write(portable.path().join("Uninstall.exe"), b"unrelated")?;
    assert!(!matches_installation(&exe(installed.path()), installed.path()));
    std::fs::write(installed.path().join("Uninstall.exe"), b"uninstall")?;
    assert!(!matches_installation(&exe(portable.path()), installed.path()));
    assert!(matches_installation(&exe(installed.path()), installed.path()));
    Ok(())
  }
}
