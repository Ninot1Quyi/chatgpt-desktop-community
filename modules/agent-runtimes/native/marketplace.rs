use crate::agent_host;
use serde_json::{Value, json};
use std::{
  env,
  path::{Path, PathBuf},
  time::{Duration, Instant},
};

fn find(explicit: Option<PathBuf>, resources: Vec<PathBuf>) -> Option<PathBuf> {
  explicit.into_iter().chain(resources.into_iter().map(|root| root.join("plugins/openai-bundled"))).find(
    |candidate| {
      candidate.is_absolute()
        && candidate.to_str().is_some()
        && candidate.join(".agents/plugins/marketplace.json").is_file()
    },
  )
}

pub fn source(home: &Path) -> Option<PathBuf> {
  let explicit = env::var_os("CODEX_BUNDLED_PLUGINS_PATH").map(PathBuf::from);
  find(explicit, agent_host::plugin_resources(home, &env::current_exe().unwrap_or_default()))
}

#[derive(Default)]
pub enum Marketplace {
  #[default]
  Unknown,
  Registering {
    id: String,
    lists: Vec<Value>,
    until: Instant,
  },
  Ready,
}

impl Marketplace {
  // All windows share a single app-server. Only plugin/list waits for registration.
  pub fn prepare(&mut self, request: Value, lookup: impl FnOnce() -> Option<PathBuf>) -> Option<Value> {
    if request["method"] != "plugin/list" {
      return Some(request);
    }
    match self {
      Self::Ready => Some(request),
      Self::Registering { lists, .. } => {
        lists.push(request);
        None
      }
      Self::Unknown => {
        let Some(source) = lookup() else { return Some(request) };
        let id = format!("bundled-marketplace-{}", request["id"]);
        let add = json!({"id":id,"method":"marketplace/add","params":{"source":source}});
        *self =
          Self::Registering { id, lists: vec![request], until: Instant::now() + Duration::from_secs(5) };
        Some(add)
      }
    }
  }

  pub fn deadline(&self) -> Option<Instant> {
    if let Self::Registering { until, .. } = self { Some(*until) } else { None }
  }

  pub fn matches(&self, reply: &Value) -> bool {
    matches!(self, Self::Registering { id, .. } if reply["id"].as_str() == Some(id))
  }

  // Release every list on success, error or timeout. A failed attempt is retried
  // on the next explicit request, without preventing normal plugin discovery.
  pub fn finish(&mut self, success: bool) -> Vec<Value> {
    let Self::Registering { lists, .. } = std::mem::take(self) else { return vec![] };
    if success {
      *self = Self::Ready;
    }
    lists
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn only_use_local_manifests_and_prefer_the_explicit_path() {
    let root = tempfile::tempdir().unwrap();
    let explicit = root.path().join("override");
    let resources = root.path().join("resources");
    let bundled = resources.join("plugins/openai-bundled");
    let resolve = || find(Some(explicit.clone()), vec![resources.clone()]);
    assert_eq!(resolve(), None);
    for dir in [&bundled, &explicit] {
      let plugins = dir.join(".agents/plugins");
      std::fs::create_dir_all(&plugins).unwrap();
      std::fs::write(plugins.join("marketplace.json"), "{}").unwrap();
      assert_eq!(resolve().as_ref(), Some(dir));
    }
    assert_eq!(find(Some("relative".into()), vec![]), None);
  }

  #[test]
  fn registration_is_shared_by_windows_and_does_not_delay_other_calls() {
    let mut state = Marketplace::default();
    let first = json!({"method":"plugin/list","id":8,"params":{}});
    let second = json!({"method":"plugin/list","id":9,"params":{"cwds":["sample"]}});
    let other = json!({"method":"model/list","id":10});
    let add = state.prepare(first.clone(), || Some("bundle".into())).unwrap();
    assert_eq!(add["method"], "marketplace/add");
    assert_eq!(add["params"], json!({"source":"bundle"}));
    assert!(state.prepare(second.clone(), || unreachable!()).is_none());
    assert_eq!(state.prepare(other.clone(), || unreachable!()), Some(other));
    assert!(!state.matches(&json!({"id":8})));
    assert!(state.matches(&json!({"id":add["id"],"result":{}})));
    assert_eq!(state.finish(true), vec![first.clone(), second]);
    assert!(state.deadline().is_none());
    assert_eq!(state.prepare(first.clone(), || unreachable!()), Some(first));
  }

  #[test]
  fn missing_bundles_errors_and_timeouts_allow_retry_and_ignore_late_replies() {
    let mut state = Marketplace::default();
    let list = json!({"method":"plugin/list","id":1});
    let lookup = || Some("bundle".into());
    assert_eq!(state.prepare(list.clone(), || None), Some(list.clone()));
    let first = state.prepare(list.clone(), lookup).unwrap();
    assert!(state.deadline().is_some());
    assert_eq!(state.finish(false), vec![list]);
    let next = state.prepare(json!({"method":"plugin/list","id":2}), lookup).unwrap();
    assert_eq!(next["method"], "marketplace/add");
    assert!(!state.matches(&json!({"id":first["id"]})));
    assert!(state.matches(&json!({"id":next["id"]})));
  }
}
