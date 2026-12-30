//! One native application per profile. The owner holds an OS file lock until
//! the last window closes. The signal file carries no command or user data.
use anyhow::{Result, ensure};
use notify::{EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use std::{
  fs::{self, File, TryLockError},
  path::Path,
  time::{Duration, Instant},
};

pub struct Instance {
  pub activate: async_channel::Receiver<()>,
  _watcher: Option<RecommendedWatcher>,
  _lock: File,
}

impl Instance {
  pub fn claim(profile: &Path) -> Result<Option<Self>> {
    // Old installers may start the new process before the previous owner
    // releases its profile lock. Normal second launches still activate immediately.
    let updating = std::env::args_os().skip(1).any(|arg| arg == "--after-update");
    Self::claim_with_grace(profile, if updating { Duration::from_secs(15) } else { Duration::ZERO })
  }

  fn claim_with_grace(profile: &Path, grace: Duration) -> Result<Option<Self>> {
    let dir = profile.join("native-session");
    fs::create_dir_all(&dir)?;
    let lock_path = dir.join("lock");
    let activate = dir.join("activate");
    ensure!(
      !dir.is_symlink() && !activate.is_symlink() && !lock_path.is_symlink(),
      "Invalid session directory"
    );
    let lock = File::options().read(true).write(true).create(true).truncate(false).open(lock_path)?;
    let start = Instant::now();
    loop {
      match lock.try_lock() {
        Err(TryLockError::WouldBlock) if start.elapsed() < grace => {
          std::thread::sleep(Duration::from_millis(50));
        }
        Err(TryLockError::WouldBlock) => {
          // Never send launch arguments or filesystem paths to the other process.
          let _ = fs::write(activate, b"1");
          return Ok(None);
        }
        Err(TryLockError::Error(e)) => return Err(e.into()),
        Ok(()) => break,
      }
    }
    let (tx, rx) = async_channel::bounded(1);
    let watcher = notify::recommended_watcher(move |change: notify::Result<notify::Event>| {
      if let Ok(event) = change
        && matches!(event.kind, EventKind::Create(_) | EventKind::Modify(_))
        && event.paths.iter().any(|p| p.file_name().is_some_and(|n| n == "activate"))
      {
        let _ = tx.try_send(());
      }
    })
    .and_then(|mut watcher| {
      watcher.watch(&dir, RecursiveMode::NonRecursive)?;
      Ok(watcher)
    })
    .ok();
    Ok(Some(Self { activate: rx, _watcher: watcher, _lock: lock }))
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn update_launch_can_wait_for_the_previous_owner_to_exit() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let first = Instance::claim(dir.path())?.unwrap();
    let exit = std::thread::spawn(move || {
      std::thread::sleep(Duration::from_millis(120));
      drop(first);
    });
    let next = Instance::claim_with_grace(dir.path(), Duration::from_secs(3))?;
    exit.join().unwrap();
    assert!(next.is_some());
    assert!(!dir.path().join("native-session/activate").exists());
    Ok(())
  }

  #[test]
  fn second_launch_activates_existing_profile_then_lock_is_reusable() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let first = Instance::claim(dir.path())?.unwrap();
    assert!(Instance::claim(dir.path())?.is_none());
    let start = Instant::now();
    while first.activate.try_recv().is_err() {
      ensure!(start.elapsed() < Duration::from_secs(5), "no activate signal");
      std::thread::sleep(Duration::from_millis(15));
    }
    let other = dir.path().join("dev");
    assert!(Instance::claim(&other)?.is_some());
    drop(first);
    assert!(Instance::claim(dir.path())?.is_some());
    Ok(())
  }
}
