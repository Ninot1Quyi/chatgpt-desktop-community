use crate::{
  logic::Logic,
  preferences::{Preferences, read},
};
use anyhow::{Result, bail, ensure};
use serde_json::{Value, json};
use std::path::{Component, Path};

pub fn watch_global(path: &Path, tx: crate::host::Bus) -> Option<notify::RecommendedWatcher> {
  use notify::{Event, EventKind, RecursiveMode, Watcher};
  let name = path.file_name()?.to_owned();
  let mut watcher = notify::recommended_watcher(move |event: notify::Result<Event>| {
    let Ok(event) = event else {
      return;
    };
    if !matches!(event.kind, EventKind::Access(_))
      && event.paths.iter().any(|p| p.file_name() == Some(name.as_os_str()))
    {
      let _ = tx.send(crate::host::Event::ProjectsChanged);
    }
  })
  .ok()?;
  watcher.watch(path.parent()?, RecursiveMode::NonRecursive).ok()?;
  Some(watcher)
}

fn valid_dir(value: &str) -> bool {
  let path = Path::new(value);
  path.is_absolute()
    && !value.contains('\0')
    && !path.components().any(|part| part == Component::ParentDir)
}

pub fn additional(logic: &Logic, prefs: &Preferences, request: &Value) -> Result<Vec<String>> {
  let id = request.get("communityProjectId");
  if id.is_some_and(|v| v.is_null() || v.as_str().is_some_and(|s| s.starts_with("single:"))) {
    return Ok(vec![]);
  }
  let cwd = request["cwd"].as_str().unwrap_or_default();
  if !valid_dir(cwd) {
    ensure!(id.is_none(), "The project directory is no longer available");
    return Ok(vec![]);
  }
  let gs = read(&prefs.global_file())?;
  let mut args = json!({"gs":{"local-projects": gs["local-projects"]},"layout":prefs.values["community.projectLayout"], "cwd":cwd});
  if let Some(id) = id {
    args["projectId"] = id.clone();
  }
  let mut roots = Vec::new();
  for path in logic.workspace(&args)? {
    if valid_dir(&path) && Path::new(&path).is_dir() {
      roots.push(path);
    } else if id.is_some() {
      bail!("A repository in this workspace is unavailable. Check the project folders before sending.");
    }
  }
  Ok(roots)
}

pub fn attach(params: &mut Value, roots: &[String]) {
  if let Some(object) = params.as_object_mut() {
    object.remove("communityProjectId");
  }
  if !params["cwd"].is_string() || (roots.is_empty() && params["threadId"].is_null()) {
    return;
  }
  let mut workspace = vec![params["cwd"].clone()];
  workspace.extend(roots.iter().map(|dir| json!(dir)));
  params["runtimeWorkspaceRoots"] = Value::Array(workspace);
  if !roots.is_empty() && params["sandboxPolicy"]["type"] == "workspaceWrite" {
    let mut paths = params["sandboxPolicy"]["writableRoots"].as_array().cloned().unwrap_or_default();
    for extra in roots {
      if !paths.iter().any(|path| path == extra) {
        paths.push(json!(extra));
      }
    }
    params["sandboxPolicy"]["writableRoots"] = Value::Array(paths);
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  #[test]
  fn grants_are_reread_and_missing_linked_folders_stop_an_explicit_send() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let front = temp.path().join("front");
    let other = temp.path().join("back end");
    std::fs::create_dir_all(&front)?;
    std::fs::create_dir_all(&other)?;
    let prefs = Preferences::open(temp.path().join("profile"), temp.path().to_owned())?;
    let logic = Logic::new(&prefs.values)?;
    let state = json!({"local-projects":{"project":{"rootPaths":[front,other]}}});
    crate::preferences::write(&prefs.global_file(), &state)?;
    let mut args =
      json!({"cwd":front,"communityProjectId":"project","additionalDirectories":["untrusted"]});
    assert_eq!(additional(&logic, &prefs, &args)?, vec![other.to_string_lossy()]);
    std::fs::remove_dir(&other)?;
    assert!(additional(&logic, &prefs, &args).unwrap_err().to_string().contains("unavailable"));
    assert!(additional(&logic, &prefs, &json!({"cwd":front}))?.is_empty());
    crate::preferences::write(&prefs.global_file(), &json!({}))?;
    assert!(additional(&logic, &prefs, &args).is_err());
    args["communityProjectId"] = Value::Null;
    assert!(additional(&logic, &prefs, &args)?.is_empty());
    Ok(())
  }

  #[test]
  fn linked_roots_keep_existing_approvals_and_deduplicate_writable_paths() {
    let mut params = json!({"threadId":"thread","cwd":"a","approvalPolicy":"on-request",
      "sandboxPolicy":{"type":"workspaceWrite","networkAccess":false,"writableRoots":["b"]}});
    attach(&mut params, &["b".into(), "c".into()]);
    assert_eq!(params["sandboxPolicy"]["writableRoots"], json!(["b", "c"]));
    assert_eq!(params["sandboxPolicy"]["networkAccess"], false);
    assert_eq!(params["approvalPolicy"], "on-request");
    attach(&mut params, &[]);
    assert_eq!(params["runtimeWorkspaceRoots"], json!(["a"]));
  }

  #[test]
  fn only_widens_workspace_write_and_resets_unlinked_sessions() {
    let mut params =
      json!({"cwd":"a","communityProjectId":"p","threadId":"t","sandboxPolicy":{"type":"readOnly"}});
    attach(&mut params, &["b".into()]);
    assert!(params["sandboxPolicy"].get("writableRoots").is_none());
    assert!(params.get("communityProjectId").is_none());
    assert_eq!(params["runtimeWorkspaceRoots"], json!(["a", "b"]));
    attach(&mut params, &[]);
    assert_eq!(params["runtimeWorkspaceRoots"], json!(["a"]));
  }
}
