use anyhow::{Context as _, Result, bail, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use std::{
  fs,
  io::Write,
  path::{Path, PathBuf},
};

/// The plus menu only needs display metadata. No model instructions, environment
/// values or arbitrary user-selected paths cross the host bridge boundary.
pub fn local_agents(home: &Path) -> Vec<Value> {
  #[derive(serde::Deserialize)]
  struct Agent {
    name: String,
    #[serde(default)]
    description: String,
  }
  let root = home.join(".codex/agents");
  if root.is_symlink() {
    return vec![];
  }
  let Ok(files) = fs::read_dir(root) else {
    return vec![];
  };
  let mut entries = Vec::new();
  for file in files.flatten() {
    let path = file.path();
    if path.extension().and_then(|e| e.to_str()) != Some("toml")
      || !file.file_type().is_ok_and(|t| t.is_file())
      || !file.metadata().is_ok_and(|m| m.len() <= 1024 * 1024)
    {
      continue;
    }
    let Ok(contents) = fs::read_to_string(&path) else {
      continue;
    };
    let Ok(agent) = toml::from_str::<Agent>(&contents) else {
      continue;
    };
    if agent.name.trim().is_empty() || agent.name.contains(char::is_control) {
      continue;
    }
    entries.push(json!({"name":agent.name,"desc":agent.description}));
  }
  entries.sort_by(|a, b| a["name"].as_str().cmp(&b["name"].as_str()));
  entries.truncate(5);
  entries
}

pub fn prompts(home: &Path, requested: Option<&str>) -> Result<Value> {
  let root = home.join(".codex/prompts");
  if !root.is_dir() {
    return if requested.is_none() {
      Ok(json!([]))
    } else {
      Err(anyhow::anyhow!("No prompts directory"))
    };
  }
  ensure!(!root.is_symlink(), "Linked prompts directories are not supported");
  let mut result = vec![];
  for entry in fs::read_dir(&root)?.flatten() {
    let path = entry.path();
    if !entry.file_type().is_ok_and(|t| t.is_file())
      || path.extension().and_then(|s| s.to_str()) != Some("md")
    {
      continue;
    }
    let Some(name) = path.file_stem().and_then(|s| s.to_str()) else {
      continue;
    };
    if requested.is_some_and(|q| q != name) || entry.metadata()?.len() > 1024 * 1024 {
      continue;
    }
    let Ok(text) = fs::read_to_string(path.as_path()) else {
      continue;
    };
    if requested.is_some() {
      return Ok(json!(text));
    }
    let description = text
      .lines()
      .find_map(|line| line.strip_prefix("description:"))
      .unwrap_or("")
      .trim()
      .trim_matches('"');
    result.push(json!({"kind":"prompt","name":name,"description":description}));
  }
  if requested.is_some() {
    bail!("Prompt file is no longer available");
  }
  result.sort_by(|a, b| a["name"].as_str().cmp(&b["name"].as_str()));
  Ok(json!(result))
}

// Accept only encoded image data. A pasted filename is never a path or an
// executable extension, even if a caller supplies one through the host bridge.
pub fn write_image(bytes: &[u8]) -> Result<PathBuf> {
  use image::ImageFormat;
  ensure!(bytes.len() <= 32 * 1024 * 1024, "Clipboard image is too large");
  let suffix = match image::guess_format(bytes)? {
    ImageFormat::Png => ".png",
    ImageFormat::Jpeg => ".jpg",
    ImageFormat::WebP => ".webp",
    ImageFormat::Gif => ".gif",
    ImageFormat::Bmp => ".bmp",
    ImageFormat::Avif => ".avif",
    _ => bail!("Unsupported image type"),
  };
  let mut file = tempfile::Builder::new().prefix("codex-paste-").suffix(suffix).tempfile()?;
  file.write_all(bytes)?;
  file.flush()?;
  Ok(file.keep()?.1)
}

pub fn save_image(value: &Value) -> Result<Value> {
  let input = value["dataUrl"].as_str().context("Missing clipboard image")?;
  ensure!(input.len() <= 45 * 1024 * 1024, "Clipboard image is too large");
  let (mime, body) = input.split_once(";base64,").context("Expected an encoded image")?;
  ensure!(mime.starts_with("data:image/"), "Expected an image");
  Ok(json!(write_image(&STANDARD.decode(body)?)?))
}

#[cfg(test)]
mod tests {
  use super::*;
  #[test]
  fn agent_menu_exposes_only_bounded_display_metadata() -> Result<()> {
    let home = tempfile::tempdir()?;
    let dir = home.path().join(".codex/agents");
    fs::create_dir_all(&dir)?;
    for i in 0..7 {
      fs::write(
        dir.join(format!("{i}.toml")),
        format!("name='agent-{i}'\ndescription='检查代码'\ndeveloper_instructions='private'\n"),
      )?;
    }
    fs::write(dir.join("skip.toml"), "name = [invalid syntax")?;
    fs::write(dir.join("other.md"), "name='0'")?;
    let rows = local_agents(home.path());
    assert_eq!(rows.len(), 5);
    assert_eq!(rows[0], json!({"name":"agent-0","desc":"检查代码"}));
    Ok(())
  }

  #[test]
  fn prompt_names_cannot_traverse_paths() -> Result<()> {
    let home = tempfile::tempdir()?;
    let dir = home.path().join(".codex/prompts");
    fs::create_dir_all(&dir)?;
    fs::write(dir.join("notes.md"), "---\ndescription: 测试说明\n---\n关于 $ARGUMENTS")?;
    fs::write(dir.join("../outside.md"), "not a prompt")?;
    ensure!(prompts(home.path(), None)?[0]["description"] == "测试说明");
    ensure!(prompts(home.path(), Some("../outside")).is_err());
    ensure!(prompts(home.path(), Some("notes"))?.as_str().unwrap().contains("$ARGUMENTS"));
    Ok(())
  }
  #[test]
  fn paste_uses_detected_type() -> Result<()> {
    let data = json!({"dataUrl":"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=","prefix":"../escape","ext":".exe"});
    let path: PathBuf = serde_json::from_value(save_image(&data)?)?;
    ensure!(
      path.extension().unwrap() == "png"
        && path.file_name().unwrap().to_string_lossy().starts_with("codex-paste-")
    );
    fs::remove_file(path)?;
    ensure!(save_image(&json!({"dataUrl":"data:image/png;base64,QUJD"})).is_err());
    Ok(())
  }
}
