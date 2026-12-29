use std::{
  env,
  path::{Path, PathBuf},
  process::Command,
};

#[cfg(target_arch = "aarch64")]
pub const KEY: &str = "darwin-arm64";
#[cfg(target_arch = "x86_64")]
pub const KEY: &str = "darwin-x64";
#[cfg(target_arch = "aarch64")]
pub const TRIPLE: &str = "aarch64-apple-darwin";
#[cfg(target_arch = "x86_64")]
pub const TRIPLE: &str = "x86_64-apple-darwin";
pub const ENTRY: &str = "bin/codex";

pub fn command(path: impl AsRef<std::ffi::OsStr>) -> Command {
  Command::new(path)
}

pub fn candidates(home: &Path, resources: &Path) -> Vec<PathBuf> {
  let mut paths = Vec::new();
  if let Some(path) = env::var_os("CODEX_CLI_PATH") {
    paths.push(path.into());
  }
  paths.push(resources.join("codex-runtime").join(KEY).join(ENTRY));
  let codex = env::var_os("CODEX_HOME").map(PathBuf::from).unwrap_or_else(|| home.join(".codex"));
  paths.extend([
    codex.join("packages/standalone/current").join(ENTRY),
    home.join(".local/bin/codex"),
    PathBuf::from("/Applications/ChatGPT.app/Contents/Resources/codex"),
    home.join("Applications/ChatGPT.app/Contents/Resources/codex"),
    PathBuf::from("/opt/homebrew/bin/codex"),
    PathBuf::from("/usr/local/bin/codex"),
    PathBuf::from("/Applications/Codex.app/Contents/Resources/codex"),
  ]);
  paths.extend(
    env::split_paths(&env::var_os("PATH").unwrap_or_default())
      .filter(|p| p.is_absolute())
      .map(|p| p.join("codex")),
  );
  paths
}

pub fn normalize(path: &str) -> &str {
  path
}
