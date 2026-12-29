use anyhow::Result;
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
  // Portable builds keep their paths. Opening the same per-user installer
  // interactively lets a portable user choose when to move to an installation.
  if installed() {
    crate::locator::command(path).args(["/S", "/UPDATE"]).spawn()?;
    Ok(true)
  } else {
    crate::locator::command(path).spawn()?;
    Ok(false)
  }
}

#[cfg(test)]
mod tests {
  use super::*;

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
