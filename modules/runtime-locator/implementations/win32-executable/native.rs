use std::{
  env,
  os::windows::process::CommandExt,
  path::{Path, PathBuf},
  process::Command,
};

pub const KEY: &str = "win32-x64";
pub const TRIPLE: &str = "x86_64-pc-windows-msvc";
pub const ENTRY: &str = "bin/codex.exe";

pub fn command(path: impl AsRef<std::ffi::OsStr>) -> Command {
  let mut cmd = Command::new(path);
  cmd.creation_flags(0x08000000);
  cmd
}

pub fn candidates(home: &Path, resources: &Path) -> Vec<PathBuf> {
  let mut paths = Vec::new();
  if let Some(path) = env::var_os("CODEX_CLI_PATH") {
    paths.push(path.into());
  }
  paths.push(resources.join("codex-runtime").join(KEY).join(ENTRY));
  let codex = env::var_os("CODEX_HOME").map(PathBuf::from).unwrap_or_else(|| home.join(".codex"));
  paths.push(codex.join("packages/standalone/current").join(ENTRY));
  for (var, file) in [
    ("CODEX_INSTALL_DIR", "codex.exe"),
    ("LOCALAPPDATA", "Programs/OpenAI/Codex/bin/codex.exe"),
    (
      "APPDATA",
      "npm/node_modules/@openai/codex/node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe",
    ),
  ] {
    if let Some(root) = env::var_os(var) {
      paths.push(PathBuf::from(root).join(file));
    }
  }
  paths.extend(
    env::split_paths(&env::var_os("PATH").unwrap_or_default())
      .filter(|p| p.is_absolute())
      .map(|p| p.join("codex.exe")),
  );
  paths
}

pub fn normalize(path: &str) -> &str {
  path.strip_prefix(r"\\?\").unwrap_or(path)
}
