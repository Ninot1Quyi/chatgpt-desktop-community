use crate::{
  agent_runtimes::{self as runtimes, Process, Service},
  conversations::journal::{Journal, digest},
  diagnostics::Logs,
  locator,
  logic::Logic,
  preferences::{self, Preferences},
  projects_navigation::workspace,
  updater,
};
use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};
use std::{
  collections::{HashMap, HashSet, VecDeque},
  env,
  path::{Path, PathBuf},
  sync::{
    Arc,
    atomic::{AtomicU64, Ordering},
    mpsc,
  },
  thread,
  time::{Duration, Instant},
};

pub type Bus = mpsc::Sender<Event>;

// Build the URI from a local directory. Links in a chat continue to use the HTTP-only handler.
fn vscode_folder(path: &Path) -> Result<String> {
  ensure!(path.is_absolute() && path.is_dir(), "Project directory is not available");
  let url =
    url::Url::from_directory_path(path).map_err(|_| anyhow::anyhow!("Invalid project directory"))?;
  let file_path = url.as_str().strip_prefix("file://").context("Invalid project directory")?;
  let prefix = if url.host_str().is_some() { "//" } else { "" };
  Ok(format!("vscode://file{prefix}{file_path}"))
}

#[cfg(test)]
#[test]
fn editor_url_keeps_project_path_separate_from_query_and_fragment() -> Result<()> {
  let temp = tempfile::tempdir()?;
  let root = temp.path().join("仓库 with # and %23");
  std::fs::create_dir(&root)?;
  let url = url::Url::parse(&vscode_folder(&root)?)?;
  assert_eq!(url.host_str(), Some("file"));
  assert!(url.path().ends_with("%20with%20%23%20and%20%2523/"));
  assert!(url.fragment().is_none() && url.query().is_none());
  assert!(vscode_folder(Path::new("relative")).is_err());
  Ok(())
}

#[cfg(test)]
#[test]
fn cli_removal_and_updates_respect_activity_in_other_windows() -> Result<()> {
  let dir = tempfile::tempdir()?;
  let prefs = Preferences::open(dir.path().join("profile"), dir.path().join("home"))?;
  let mut host = Host::new(mpsc::channel().0, prefs, "light", false);
  host.busy.insert(2);
  for runtime in ["codex", "claude", "kimi", "antigravity"] {
    let msg = json!({"channel":"agent-runtime:uninstall","args":[runtime]});
    let err = host.provider(1, &msg).unwrap_err();
    assert_eq!(err.to_string(), "Wait for running tasks to finish");
  }
  host.busy.clear();
  host.cli_progress("kimi", json!({"step":"download"}));
  assert!(host.update_blocked());
  let install = json!({"channel":"agent-runtime:prepare","args":["codex"]});
  assert_eq!(host.provider(1, &install).unwrap_err().to_string(), "CLI installation in progress");
  host.cli_finished(false);
  assert!(!host.update_blocked());
  assert!(host.processes.is_empty());
  Ok(())
}

type Updates = async_channel::Sender<Value>;
pub enum Event {
  Connect(u64, Updates, &'static str),
  Disconnect(u64),
  ProjectsChanged,
  Activated,
  Preparing(Value),
  Prepared(Result<PathBuf>),
  CodexVersion(runtimes::versions::Change),
  Update(updater::Update),
  Busy(u64, bool),
  Profile(u64, Value),
  Action(u64, Value),
  #[cfg(all(feature = "visual-tests", debug_assertions))]
  SampleQuota(u64, Option<u8>),
  #[cfg(all(feature = "visual-tests", debug_assertions))]
  FinishSampleSync(u64),
  Line(Service, u64, Value),
  Eof(Service, u64),
  Stop,
}

pub struct Backend {
  #[cfg(debug_assertions)]
  pub sample_data: bool,
  pub browser_path: PathBuf,
  bus: Bus,
  next: AtomicU64,
  worker: std::sync::Mutex<Option<thread::JoinHandle<()>>>,
}

impl Backend {
  pub fn start(profile: PathBuf, home: PathBuf, theme: &str, fixture: bool) -> Result<Arc<Self>> {
    let (bus, rx) = mpsc::channel();
    let tx = bus.clone();
    let browser_path = profile.join("native-web");
    let prefs = Preferences::open(profile, home)?;
    let theme = theme.to_owned();
    let worker = thread::Builder::new().name("community-host".into()).stack_size(8 * 1024 * 1024).spawn(
      move || {
        let mut host = Host::new(tx, prefs, &theme, fixture);
        if !host.fixture {
          if host.codex_enabled() {
            host.start_codex();
          } else {
            host.offline("Codex is disabled");
          }
        }
        host.run(rx);
      },
    )?;
    Ok(Arc::new(Self {
      bus,
      #[cfg(debug_assertions)]
      sample_data: fixture,
      browser_path,
      next: AtomicU64::new(1),
      worker: std::sync::Mutex::new(Some(worker)),
    }))
  }

  pub fn shutdown(&self) {
    if let Some(handle) = self.worker.lock().unwrap_or_else(|e| e.into_inner()).take() {
      let _ = self.bus.send(Event::Stop);
      let _ = handle.join();
    }
  }

  pub fn connect(self: &Arc<Self>, mode: &'static str) -> (Client, async_channel::Receiver<Value>) {
    let (tx, rx) = async_channel::unbounded();
    let id = self.next.fetch_add(1, Ordering::Relaxed);
    let _ = self.bus.send(Event::Connect(id, tx, mode));
    (Client { id, backend: self.clone(), busy: std::cell::Cell::new(false) }, rx)
  }
}

impl Drop for Backend {
  fn drop(&mut self) {
    self.shutdown();
  }
}

pub struct Client {
  pub backend: Arc<Backend>,
  id: u64,
  busy: std::cell::Cell<bool>,
}
impl Client {
  pub fn connect_profile(&self, profile: Value) {
    let _ = self.backend.bus.send(Event::Profile(self.id, profile));
    self.action("connectExternalProfile", json!(["kimi"]));
  }
  pub fn activated(&self) {
    let _ = self.backend.bus.send(Event::Activated);
  }
  pub fn busy(&self, busy: bool) {
    if self.busy.replace(busy) != busy {
      let _ = self.backend.bus.send(Event::Busy(self.id, busy));
    }
  }
  pub fn link_opener(&self) -> impl Fn(&str, String) + Send + Sync + 'static {
    let bus = self.backend.bus.clone();
    let id = self.id;
    move |kind, target| {
      let _ = bus.send(Event::Action(id, json!({"action":"api","args":[kind,target]})));
    }
  }
  pub fn action(&self, action: &str, args: Value) {
    self.call(action, args, "");
  }
  #[cfg(all(feature = "visual-tests", debug_assertions))]
  pub fn sample_quota(&self, remaining: Option<u8>) {
    assert!(self.backend.sample_data);
    let _ = self.backend.bus.send(Event::SampleQuota(self.id, remaining));
  }
  #[cfg(all(feature = "visual-tests", debug_assertions))]
  pub fn finish_sample_sync(&self) {
    assert!(self.backend.sample_data);
    let _ = self.backend.bus.send(Event::FinishSampleSync(self.id));
  }
  pub fn call(&self, action: &str, args: Value, reply: &str) {
    let _ =
      self.backend.bus.send(Event::Action(self.id, json!({"action":action,"args":args,"reply":reply})));
  }
}
impl Drop for Client {
  fn drop(&mut self) {
    let _ = self.backend.bus.send(Event::Disconnect(self.id));
  }
}

struct Session {
  view: Updates,
  logic: Logic,
  dirty: bool,
  rollout: Option<crate::conversations::rollout::Subscription>,
}
struct Pending {
  owner: u64,
  id: Value,
  method: String,
  archived: bool,
  service: Service,
}

struct Host {
  bus: Bus,
  prefs: Preferences,
  logs: Logs,
  journal: Journal,
  sessions: HashMap<u64, Session>,
  outgoing: VecDeque<(u64, Value)>,
  next: u64,
  requests: HashMap<u64, Pending>,
  marketplace: runtimes::marketplace::Marketplace,
  approvals: HashSet<String>,
  running: HashSet<String>,
  awake: HashSet<u64>,
  inhibitor: crate::shell::SleepInhibitor,
  busy: HashSet<u64>,
  updater: updater::Updater,
  profile: Value,
  kimi_profile: Value,
  profile_login: HashMap<u64, Value>,
  provider_status: Value,
  cli_activity: Value,
  processes: HashMap<Service, Process>,
  status: Value,
  info: Value,
  original: PathBuf,
  preparing: bool,
  awaiting_codex: Vec<(u64, Value)>,
  models: HashSet<String>,
  retry: Option<Instant>,
  fixture: bool,
  #[cfg(debug_assertions)]
  sample: crate::fixture::Sample,
}

impl Host {
  fn new(bus: Bus, prefs: Preferences, theme: &str, fixture: bool) -> Self {
    let resources =
      env::current_exe().unwrap_or_default().parent().unwrap_or(Path::new(".")).join("resources");
    let paths = locator::candidates(&prefs.home, &resources);
    let original =
      paths.iter().find(|path| path.is_file()).cloned().unwrap_or_else(|| PathBuf::from("codex"));
    let selected =
      runtimes::managed::selected(&prefs.root, &original).unwrap_or_else(|| original.clone());
    let codex_home =
      env::var_os("CODEX_HOME").map(PathBuf::from).unwrap_or_else(|| prefs.home.join(".codex"));
    #[cfg(debug_assertions)]
    let codex_home = if env::var("COMMUNITY_FIXTURE").as_deref() == Ok("local") {
      prefs.home.join(".codex")
    } else {
      codex_home
    };
    let status = json!({"status":if fixture {"ready"} else {"starting"}, "binary":selected,"binaryCandidates":paths,"codexHome":codex_home});
    let info = json!({"version":env!("PRODUCT_VERSION"),"buildTarget":env!("CHATGPT_DESKTOP_TARGET"),
      "home":prefs.home,"theme":theme,"temp":env::temp_dir(),
      "username":env::var("USERNAME").or_else(|_|env::var("USER")).unwrap_or_default(),
      "hostname":env::var("COMPUTERNAME").or_else(|_|env::var("HOSTNAME")).unwrap_or_default()});
    let journal = Journal::new(&prefs.root);
    let logs = Logs::new(&prefs.root);
    logs.record("app_start");
    Self {
      bus,
      prefs,
      logs,
      journal,
      original,
      status,
      info,
      fixture,
      sessions: HashMap::new(),
      outgoing: VecDeque::new(),
      next: 0,
      requests: HashMap::new(),
      marketplace: Default::default(),
      approvals: HashSet::new(),
      running: HashSet::new(),
      awake: HashSet::new(),
      inhibitor: Default::default(),
      profile: Value::Null,
      kimi_profile: Value::Null,
      profile_login: HashMap::new(),
      provider_status: json!({}),
      cli_activity: Value::Null,
      busy: HashSet::new(),
      updater: updater::Updater::new(fixture),
      processes: HashMap::new(),
      models: HashSet::new(),
      retry: None,
      preparing: false,
      awaiting_codex: vec![],
      #[cfg(debug_assertions)]
      sample: Default::default(),
    }
  }

  fn sequence(&mut self) -> u64 {
    self.next += 1;
    self.next
  }

  fn codex_enabled(&self) -> bool {
    !matches!(self.prefs.values["community.providers"]["codex"].as_str(), Some("removed" | "disabled"))
  }

  fn start_codex(&mut self) {
    self.retry = None;
    if !self.codex_enabled() {
      self.offline("Codex is disabled");
      return;
    }
    self.processes.remove(&Service::Codex);
    self.marketplace = Default::default();
    self.models.clear();
    self.status["status"] = json!("starting");
    self.status["error"] = Value::Null;
    let generation = self.sequence();
    let path = PathBuf::from(self.status["binary"].as_str().unwrap_or("codex"));
    if !path.is_absolute() || !path.is_file() {
      self.offline("Codex not installed");
      return;
    }
    let home = (cfg!(debug_assertions) && env::var("COMMUNITY_FIXTURE").as_deref() == Ok("local"))
      .then(|| Path::new(self.status["codexHome"].as_str().unwrap()));
    match Process::codex(&path, generation, &self.bus, home) {
      Ok(child) => {
        self.processes.insert(Service::Codex, child);
      }
      Err(_) if path != self.original => {
        self.status["binary"] = json!(self.original);
        self.start_codex();
      }
      Err(e) => self.offline(&format!("{e:#}")),
    }
  }

  fn offline(&mut self, error: &str) {
    self.status["status"] = json!("offline");
    self.status["error"] = json!(error);
    self.broadcast("appserver:status", &self.status.clone());
    self.resolve_prepares(Some(error));
  }

  fn resolve_codex(&mut self) {
    self.original = self.status["binaryCandidates"]
      .as_array()
      .and_then(|paths| {
        paths.iter().filter_map(Value::as_str).map(PathBuf::from).find(|p| p.is_absolute() && p.is_file())
      })
      .unwrap_or_else(|| PathBuf::from("codex"));
    self.status["binary"] = json!(
      runtimes::managed::selected(&self.prefs.root, &self.original)
        .unwrap_or_else(|| self.original.clone())
    );
  }

  fn prepare_codex(&mut self, owner: u64, msg: &Value) -> Result<Option<Value>> {
    ensure!(self.codex_enabled(), "Codex is disabled");
    if self.preparing || self.processes.contains_key(&Service::Codex) {
      self.awaiting_codex.push((owner, msg.clone()));
      return Ok(None);
    }
    self.resolve_codex();
    let installed = self.status["binary"]
      .as_str()
      .is_some_and(|p| Path::new(p).is_absolute() && Path::new(p).is_file());
    if !installed {
      ensure!(msg["channel"] != "rpc:request", "Install the CLI in Providers first.");
      if msg["args"][1] == true {
        // Re-enabling a provider is discovery only, even after an uninstall.
        return Ok(Some(json!({"ok":true,"result":false})));
      }
    }
    self.awaiting_codex.push((owner, msg.clone()));
    if installed {
      self.start_codex();
    } else {
      self.preparing = true;
      self.cli_progress("codex", json!({"step":"check"}));
      let root = self.prefs.root.clone();
      let bus = self.bus.clone();
      thread::spawn(move || {
        let result = runtimes::managed::install_missing(&root, |detail| {
          let _ = bus.send(Event::Preparing(detail));
        });
        let _ = bus.send(Event::Prepared(result));
      });
    }
    Ok(None)
  }

  fn resolve_prepares(&mut self, error: Option<&str>) {
    if self.cli_activity["runtime"] == "codex" && !self.preparing {
      self.cli_finished(error.is_none());
    }
    for (owner, msg) in std::mem::take(&mut self.awaiting_codex) {
      if !self.sessions.contains_key(&owner) {
        continue;
      }
      let id = &msg["id"];
      let reply = if let Some(error) = error {
        json!({"id":id,"error":error})
      } else if msg["channel"] == "rpc:request" {
        match self.rpc(owner, &msg) {
          Ok(None) => continue,
          Ok(Some(data)) => json!({"id":id,"data":data}),
          Err(e) => json!({"id":id,"error":e.to_string()}),
        }
      } else {
        json!({"id":id,"data":{"ok":true,"result":true}})
      };
      self.outgoing.push_back((owner, reply));
    }
  }

  fn run(&mut self, rx: mpsc::Receiver<Event>) {
    let _watch = if self.fixture {
      None
    } else {
      workspace::watch_global(&self.prefs.global_file(), self.bus.clone())
    };
    let mut projects_at = None;
    loop {
      let wake = self
        .sessions
        .values()
        .filter_map(|s| s.logic.deadline)
        .chain(self.processes.values().filter_map(|p| p.deadline))
        .chain(self.prefs.deadline())
        .chain(self.marketplace.deadline())
        .chain(self.retry)
        .chain(projects_at)
        .chain(self.updater.next)
        .min();
      let incoming = if let Some(time) = wake {
        match rx.recv_timeout(time.saturating_duration_since(Instant::now())) {
          Ok(event) => Some(event),
          Err(mpsc::RecvTimeoutError::Timeout) => None,
          Err(_) => break,
        }
      } else {
        rx.recv().ok()
      };
      for event in incoming.into_iter().chain(rx.try_iter().take(64)) {
        match event {
          Event::Stop => {
            self.flush();
            return;
          }
          Event::Preparing(detail) => self.cli_progress("codex", detail),
          Event::Prepared(result) => {
            self.preparing = false;
            match result {
              Ok(path) => {
                self.status["binary"] = json!(path);
                self.start_codex();
              }
              Err(e) => self.offline(&e.to_string()),
            }
          }
          Event::CodexVersion(change) => self.codex_version(change),
          Event::Profile(id, raw) => {
            self.profile_login.insert(id, raw);
          }
          Event::Busy(owner, busy) => {
            if busy {
              self.busy.insert(owner);
            } else {
              self.busy.remove(&owner);
            }
          }
          Event::Activated => {
            if self.updater.focus_due(Instant::now()) && self.updater.check(self.bus.clone()) {
              self.broadcast("update:status", &self.updater.state.clone());
            }
          }
          Event::Update(event) => {
            let quit = self.updater.handle(event, self.update_blocked());
            self.broadcast("update:status", &self.updater.state.clone());
            if quit {
              self.broadcast_ui(&json!({"quitAfterUpdate":true}));
            }
          }
          Event::ProjectsChanged => {
            projects_at = Some(Instant::now() + Duration::from_millis(160));
          }
          Event::Connect(id, view, mode) => match Logic::new(&self.prefs.values) {
            Ok(logic) => {
              self.sessions.insert(id, Session { view, logic, dirty: true, rollout: None });
              self.dispatch(id, &json!({"action":"init","args":[mode]}));
            }
            Err(e) => {
              let _ = view.try_send(json!({"fatal":e.to_string()}));
            }
          },
          Event::Disconnect(id) => {
            // Collect pending writes before dropping the JS context. A final
            // keystroke and close can arrive in the same receive batch.
            self.flush();
            self.profile_login.remove(&id);
            self.awaiting_codex.retain(|(owner, _)| *owner != id);
            self.busy.remove(&id);
            self.sessions.remove(&id);
            self.journal.disconnect(id);
            if self.awake.remove(&id) {
              let _ = self.inhibitor.set(!self.awake.is_empty());
            }
            if let Some(worker) = self.processes.get(&Service::Providers) {
              let _ = worker.send(json!({"channel":"disconnect","owner":id}));
            }
          }
          Event::Action(id, message) => self.dispatch(id, &message),
          #[cfg(all(feature = "visual-tests", debug_assertions))]
          Event::SampleQuota(owner, remaining) => {
            if self.fixture {
              self.sample.quota_step(owner, remaining, &mut self.outgoing);
            }
          }
          #[cfg(all(feature = "visual-tests", debug_assertions))]
          Event::FinishSampleSync(owner) => {
            let (window, response) =
              self.sample.pending_sync.take().expect("Missing sample history reply");
            assert_eq!(window, owner);
            self.outgoing.push_back((window, response));
          }
          Event::Line(service, generation, value) => {
            if self.processes.get(&service).is_some_and(|p| p.generation == generation) {
              self.line(service, value);
            }
          }
          Event::Eof(service, generation) => {
            if self.processes.get(&service).is_some_and(|p| p.generation == generation) {
              self.exited(service);
            }
          }
        }
      }
      let now = Instant::now();
      if self.updater.next.is_some_and(|t| t <= now) && self.updater.check(self.bus.clone()) {
        self.broadcast("update:status", &self.updater.state.clone());
      }
      if projects_at.is_some_and(|t| t <= now) {
        projects_at = None;
        self.broadcast("gs:changed", &json!({}));
      }
      if self.prefs.deadline().is_some_and(|at| at <= now) && self.prefs.flush().is_err() {
        self.logs.record("prefs_write_failed");
        self.broadcast_ui(&json!({"warning":"Unable to save preferences"}));
      }
      if self.retry.is_some_and(|at| at <= now) {
        self.start_codex();
      }
      if self.marketplace.deadline().is_some_and(|at| at <= now) {
        self.finish_marketplace(false);
      }
      for service in [Service::Codex, Service::Providers] {
        if self.processes.get(&service).and_then(|p| p.deadline).is_some_and(|at| at <= now) {
          self.exited(service);
        }
      }
      for (id, session) in &self.sessions {
        if session.logic.deadline.is_some_and(|at| at <= now) {
          self.outgoing.push_back((*id, json!({"tick":true})));
        }
      }
      self.flush();
    }
  }

  fn flush(&mut self) {
    loop {
      while let Some((id, msg)) = self.outgoing.pop_front() {
        self.dispatch(id, &msg);
      }
      let mut calls = vec![];
      for (&owner, session) in &mut self.sessions {
        if !session.dirty {
          continue;
        }
        session.dirty = false;
        match session.logic.collect() {
          Ok(messages) => {
            for msg in messages {
              if msg["channel"].is_string() {
                calls.push((owner, msg));
              } else {
                let _ = session.view.try_send(msg);
              }
            }
          }
          Err(e) => {
            session.logic.deadline = None;
            let _ = session.view.try_send(json!({"fatal":e.to_string()}));
          }
        }
      }
      if calls.is_empty() {
        break;
      }
      for (owner, msg) in calls {
        let id = msg["id"].clone();
        let result = self.invoke(owner, &msg);
        if id.is_null() {
          continue;
        }
        let response = match result {
          Ok(None) => continue,
          Ok(Some(data)) => json!({"id":id,"data":data}),
          Err(e) => json!({"id":id,"error":format!("{e:#}")}),
        };
        self.outgoing.push_back((owner, response));
      }
    }
  }

  fn dispatch(&mut self, owner: u64, msg: &Value) {
    if let Some(s) = self.sessions.get_mut(&owner) {
      if let Err(e) = s.logic.dispatch(msg) {
        let _ = s.view.try_send(json!({"warning":e.to_string()}));
      }
      s.dirty = true;
    }
  }

  fn broadcast_ui(&self, msg: &Value) {
    for session in self.sessions.values() {
      let _ = session.view.try_send(msg.clone());
    }
  }

  fn broadcast(&mut self, channel: &str, data: &Value) {
    for id in self.sessions.keys() {
      self.outgoing.push_back((*id, json!({"channel":channel,"data":data})));
    }
  }

  fn invoke(&mut self, owner: u64, msg: &Value) -> Result<Option<Value>> {
    let channel = msg["channel"].as_str().context("Missing channel")?;
    let args = &msg["args"];
    let arg = &args[0];
    #[cfg(all(feature = "visual-tests", debug_assertions))]
    if self.fixture && self.sample.hold_quota(owner, msg) {
      return Ok(None);
    }
    #[cfg(debug_assertions)]
    if self.fixture
      && let Some(value) = self.sample.invoke(channel, args, &mut self.outgoing, owner)?
    {
      // Pause only fixture replies until the progress track has been captured.
      #[cfg(feature = "visual-tests")]
      if (channel == "agent-runtime:sync-history" || arg["method"] == "thread/inject_items")
        && crate::fixture_background()
        && std::env::var("COMMUNITY_FIXTURE").as_deref() == Ok("handoff")
      {
        assert!(self.sample.pending_sync.is_none());
        self.sample.pending_sync = Some((owner, json!({"id":msg["id"],"data":value})));
        return Ok(None);
      }
      return Ok(Some(value));
    }
    let data = match channel {
      "app:info" => self.info.clone(),
      "rollout:watch" => {
        let home = self.status["codexHome"].as_str().context("No Codex home")?;
        let id = arg["id"].as_u64().context("Invalid subscription")?;
        let session = self.sessions.get_mut(&owner).context("Closed window")?;
        if let Some(path) = arg["file"].as_str() {
          session.rollout =
            crate::conversations::rollout::Subscription::start(id, owner, home, path, self.bus.clone());
        } else if session.rollout.as_ref().is_some_and(|r| r.id == id) {
          session.rollout = None;
        }
        Value::Null
      }
      "native:prompts" => crate::conversations::attachments::prompts(&self.prefs.home, arg.as_str())?,
      "native:agents" => {
        let home = self.prefs.home.clone();
        let bus = self.bus.clone();
        let id = msg["id"].clone();
        thread::spawn(move || {
          let rows = crate::conversations::attachments::local_agents(&home);
          let _ = bus.send(Event::Action(owner, json!({"id":id,"data":rows})));
        });
        return Ok(None);
      }
      "save-temp-file" => crate::conversations::attachments::save_image(arg)?,
      "appserver:get-status" => self.status.clone(),
      "appserver:restart" => {
        ensure!(self.running.is_empty(), "Wait for running tasks to finish");
        self.exited(Service::Codex);
        self.start_codex();
        json!(true)
      }
      "prefs:read" => self.prefs.values.clone(),
      "avatar:read" => preferences::avatar::read(&self.prefs.root),
      "avatar:write" => {
        preferences::avatar::save(&self.prefs.root, arg)?;
        self.broadcast("avatar:changed", arg);
        json!(true)
      }
      "prefs:write" => {
        let key = arg["key"].as_str().context("Missing key")?;
        let changed = self.prefs.values[key] != arg["value"];
        self.prefs.set(key, arg["value"].clone())?;
        if key == "community.providers"
          && !self.fixture
          && !self.codex_enabled()
          && self.running.is_empty()
          && self.processes.contains_key(&Service::Codex)
        {
          self.exited(Service::Codex);
        }
        // Each window owns a separate JS context. Mirror localStorage changes
        // so a later navigation in an already open window sees the same draft.
        if changed {
          for &other in self.sessions.keys().filter(|&&other| other != owner) {
            self.outgoing.push_back((
              other,
              json!({"channel":"window:storage","data":{"key":key,"value":arg["value"]}}),
            ));
          }
        }
        json!(true)
      }
      "gs:read" => preferences::read(&self.prefs.global_file())?,
      "gs:patch" => {
        let path = self.prefs.global_file();
        let mut gs = preferences::read(&path)?;
        gs.as_object_mut().unwrap().extend(arg.as_object().context("Invalid project state")?.clone());
        preferences::write(&path, &gs)?;
        self.broadcast("gs:changed", &json!({}));
        json!(true)
      }
      "chat-history:read" => self.prefs.visibility(None)?,
      "chat-history:set" => {
        let snapshot = self.prefs.visibility(Some(arg))?;
        self.broadcast("chat-history:changed", &snapshot);
        snapshot
      }
      "conversations:writer" => {
        let home = PathBuf::from(self.status["codexHome"].as_str().context("No Codex home")?);
        let thread = arg.as_str().context("Missing thread")?.to_owned();
        let bus = self.bus.clone();
        let id = msg["id"].clone();
        thread::spawn(move || {
          let writer = runtimes::codex_writer(&home, &thread);
          let _ = bus.send(Event::Action(owner, json!({"id":id,"data":writer})));
        });
        return Ok(None);
      }
      "conversations:journal" if arg["action"] == "workspace" => {
        let mut roots = workspace::additional(&self.sessions[&owner].logic, &self.prefs, arg)?;
        roots.sort();
        json!(digest(&serde_json::to_vec(&roots)?))
      }
      "conversations:journal" => self.journal.apply(owner, arg)?,
      "rpc:request" if arg["method"] == "account/login/start" && self.status["status"] != "ready" => {
        return self.prepare_codex(owner, msg);
      }
      "rpc:request" => return self.rpc(owner, msg),
      "rpc:respond" => {
        let id = &arg["id"];
        if self.approvals.remove(&id.to_string()) {
          let answer = if arg["error"].is_null() {
            json!({"id":id,"result":arg["result"]})
          } else {
            json!({"id":id,"error":{"code":-32000,"message":arg["error"]}})
          };
          self.processes.get(&Service::Codex).context("Codex is offline")?.send(answer)?;
          self.broadcast("approval:resolved", id);
        }
        json!(true)
      }
      "profile:read" => self.profile.clone(),
      "power:prevent-sleep" => {
        if arg == true {
          self.awake.insert(owner);
        } else {
          self.awake.remove(&owner);
        }
        if !self.fixture {
          self.inhibitor.set(!self.awake.is_empty())?;
        }
        json!(true)
      }
      "account:logout" => {
        return self
          .rpc(owner, &json!({"id":msg["id"],"args":[{"method":"account/logout","params":null}]}));
      }
      "diagnostics:renderer-log" => {
        self.logs.record(arg["event"].as_str().unwrap_or("renderer"));
        Value::Null
      }
      "diagnostics:info" => self.logs.info(),
      "diagnostics:open-logs" => {
        open::that_detached(&self.logs.0)?;
        json!(true)
      }
      "shell:open-editor" => {
        let url = vscode_folder(Path::new(arg.as_str().context("Missing project directory")?))?;
        open::that_detached(url)?;
        json!(true)
      }
      "shell:open-external" => {
        let url = url::Url::parse(arg.as_str().context("Missing URL")?)?;
        ensure!(matches!(url.scheme(), "http" | "https"), "Unsupported link");
        open::that_detached(url.as_str())?;
        json!(true)
      }
      "shell:open-path" | "shell:show-item" => {
        let path = Path::new(arg.as_str().context("Missing path")?);
        ensure!(path.is_absolute() && path.exists(), "Path is not available");
        if channel == "shell:show-item" {
          crate::shell::reveal(path)?;
        } else {
          open::that_detached(path)?;
        }
        json!(true)
      }
      "dialog:pick-directory" => {
        let mut dialog = rfd::FileDialog::new();
        if let Some(current) = arg["defaultPath"].as_str() {
          dialog = dialog.set_directory(current);
        }
        let bus = self.bus.clone();
        let id = msg["id"].clone();
        thread::spawn(move || {
          let result = dialog.pick_folder();
          let _ = bus.send(Event::Action(owner, json!({"id":id,"data":result})));
        });
        return Ok(None);
      }
      "update:status-get" => self.updater.state.clone(),
      "update:check" => {
        let started = self.updater.check(self.bus.clone());
        self.broadcast("update:status", &self.updater.state.clone());
        json!(started || self.updater.state["status"] == "dev")
      }
      "update:install" => {
        let busy = self.update_blocked();
        let result = self.updater.install(
          arg.as_str().unwrap_or_default(),
          busy,
          &self.prefs.root,
          self.bus.clone(),
        )?;
        self.broadcast("update:status", &self.updater.state.clone());
        if result == "quit" {
          self.broadcast_ui(&json!({"quitAfterUpdate":true}));
        }
        json!(result)
      }
      _ if channel.starts_with("agent-runtime:")
        || channel.starts_with("provider:")
        || channel.contains("-history:") =>
      {
        return self.provider(owner, msg);
      }
      _ => bail!("Unrecognized native request: {channel}"),
    };
    Ok(Some(data))
  }

  fn rpc(&mut self, owner: u64, msg: &Value) -> Result<Option<Value>> {
    let arg = &msg["args"][0];
    let method = arg["method"].as_str().context("Invalid method")?;
    ensure!(self.status["status"] == "ready", "Codex app-server is not ready");
    let mut params = arg["params"].clone();
    if method == "command/exec" {
      crate::terminal_host::prepare_command(&mut params);
    }
    if matches!(method, "turn/start" | "thread/start") {
      runtimes::check_models(&params, &self.models)?;
      let dirs = workspace::additional(&self.sessions[&owner].logic, &self.prefs, &params)?;
      workspace::attach(&mut params, &dirs);
    }
    let id = self.sequence();
    let mut request = json!({"id":id,"method":method});
    if arg.get("params").is_some() {
      request["params"] = params;
    }
    if let Some(command) =
      self.marketplace.prepare(request, || runtimes::marketplace::source(&self.prefs.home))
    {
      self.processes[&Service::Codex].send(command)?;
    }
    self.requests.insert(
      id,
      Pending {
        owner,
        id: msg["id"].clone(),
        method: method.to_owned(),
        archived: arg["params"]["archived"] == true,
        service: Service::Codex,
      },
    );
    Ok(None)
  }

  fn update_blocked(&self) -> bool {
    self.preparing
      || !self.cli_activity.is_null()
      || self.journal.in_progress()
      || !self.running.is_empty()
      || !self.busy.is_empty()
      || !self.approvals.is_empty()
      || self.provider_status["codex"]["phase"] == "installing"
      || self.requests.values().any(|r| {
        matches!(
          r.method.as_str(),
          "agent-runtime:send"
            | "agent-runtime:sync-history"
            | "agent-runtime:login"
            | "account/login/start"
            | "thread/inject_items"
            | "provider:upgrade"
            | "command/exec"
            | "turn/start"
        )
      })
  }

  fn codex_version(&mut self, change: runtimes::versions::Change) {
    use runtimes::versions::Change;
    let row = &mut self.provider_status["codex"];
    match change {
      Change::Checked(value) => *row = value,
      Change::Progress(detail) => row["detail"] = detail,
      Change::Finished { owner, id, success } => {
        row["phase"] = json!(if success { "restart" } else { "failed" });
        self.outgoing.push_back((owner, json!({"id":id,"data":if success{"ok"}else{"failed"}})));
      }
    }
    self.broadcast("provider:changed", &self.provider_status.clone());
  }

  fn check_codex(&mut self, force: bool) {
    let row = &self.provider_status["codex"];
    if !self.codex_enabled()
      || self.preparing
      || row["checking"] == true
      || matches!(row["phase"].as_str(), Some("installing" | "restart"))
    {
      return;
    }
    self.provider_status["codex"]["checking"] = json!(true);
    self.broadcast("provider:changed", &self.provider_status.clone());
    runtimes::versions::check(
      self.prefs.root.clone(),
      self.status["binary"].as_str().unwrap_or_default().into(),
      force,
      self.bus.clone(),
    );
  }

  fn codex_cli(&self) -> Value {
    let path = Path::new(self.status["binary"].as_str().unwrap_or_default());
    runtimes::managed::status(&self.prefs.root, path)
  }

  fn cli_progress(&mut self, runtime: &str, detail: Value) {
    self.cli_activity = json!({"runtime":runtime,"detail":detail});
    self.broadcast("agent-runtime:cli-progress", &self.cli_activity.clone());
  }

  fn cli_finished(&mut self, success: bool) {
    let activity = self.cli_activity.take();
    if let Some(runtime) = activity["runtime"].as_str() {
      if success && runtime != "antigravity" {
        self.provider_status[runtime] = json!({});
        self.broadcast("provider:changed", &self.provider_status.clone());
      }
      self.broadcast(
        "agent-runtime:cli-progress",
        &json!({"runtime":runtime,"done":true,"success":success}),
      );
    }
  }

  fn uninstall_codex(&mut self) -> Result<Option<Value>> {
    let status = self.codex_cli();
    ensure!(status["managed"] == true, "No app-managed CLI");
    let running_managed = status["source"] == "managed";
    if running_managed {
      // Drop waits for the child to release the executable on Windows.
      // An intentional stop must not trigger the crash/retry path.
      self.stop_service(Service::Codex);
      self.retry = None;
      self.profile = Value::Null;
      self.models.clear();
      self.marketplace = Default::default();
    }
    let result = runtimes::managed::uninstall(&self.prefs.root);
    if running_managed {
      self.resolve_codex();
      self.offline("Codex not installed");
      if self.status["binary"] != "codex" {
        self.start_codex();
      }
    }
    self.cli_activity = json!({"runtime":"codex"});
    self.cli_finished(result.is_ok());
    result.context("Could not remove the app-managed CLI")?;
    Ok(Some(json!({"ok":true,"result":true})))
  }

  fn provider(&mut self, owner: u64, msg: &Value) -> Result<Option<Value>> {
    ensure!(!self.fixture, "No external tools are started in preview mode");
    let channel = msg["channel"].as_str().unwrap();
    if channel == "provider:status" {
      return Ok(Some(self.provider_status.clone()));
    }
    let mutation = matches!(channel, "agent-runtime:prepare" | "agent-runtime:uninstall");
    if mutation {
      let runtime = msg["args"][0].as_str().context("Unknown agent")?;
      ensure!(matches!(runtime, "codex" | "claude" | "kimi" | "antigravity"), "Unknown agent");
      let removal = channel == "agent-runtime:uninstall";
      let activating = runtime == "codex" && !removal && msg["args"][1] == true;
      if !activating {
        ensure!(
          self.cli_activity.is_null()
            && self.provider_status[runtime]["phase"] != "installing"
            && !matches!(self.updater.state["status"].as_str(), Some("installing" | "downloading"))
            && !self.requests.values().any(|r| r.method == "provider:upgrade"),
          "CLI installation in progress"
        );
        if removal {
          ensure!(!self.update_blocked(), "Wait for running tasks to finish");
        }
      }
      if runtime == "codex" {
        if removal {
          return self.uninstall_codex();
        }
        if self.status["status"] == "ready" && self.codex_enabled() {
          return Ok(Some(json!({"ok":true,"result":true})));
        }
        return self.prepare_codex(owner, msg);
      }
    }
    if matches!(channel, "agent-runtime:send" | "agent-runtime:sync-history" | "agent-runtime:login")
      && self.cli_activity["runtime"].is_string()
      && self.cli_activity["runtime"] == msg["args"][0]["runtime"]
    {
      bail!("CLI installation in progress");
    }
    if matches!(channel, "provider:check" | "provider:check-due") {
      let manual = channel == "provider:check";
      if !self.cli_activity.is_null() {
        return Ok(Some(if manual { self.provider_status.clone() } else { json!(60_000) }));
      }
      if cfg!(debug_assertions) && env::var("COMMUNITY_FIXTURE").as_deref() == Ok("local") && !manual {
        return Ok(Some(json!(86_400_000)));
      }
      self.check_codex(manual);
      if ["claude", "kimi"].iter().all(|&id| {
        matches!(self.prefs.values["community.providers"][id].as_str(), Some("removed" | "disabled"))
      }) {
        return Ok(Some(if manual {
          self.provider_status.clone()
        } else {
          json!(runtimes::versions::due_in(&self.provider_status["codex"]))
        }));
      }
    }
    if channel == "provider:upgrade" {
      if self.update_blocked()
        || matches!(self.updater.state["status"].as_str(), Some("installing" | "downloading"))
      {
        return Ok(Some(json!("busy")));
      }
      if msg["args"][0] == "codex" {
        let row = self.provider_status["codex"].clone();
        let version = msg["args"][1].as_str().unwrap_or_default();
        if !self.codex_enabled() || !runtimes::versions::eligible(&row, version) {
          return Ok(Some(json!("retry")));
        }
        self.provider_status["codex"]["phase"] = json!("installing");
        self.codex_version(runtimes::versions::Change::Progress(json!({"step":"check"})));
        runtimes::versions::install(
          self.prefs.root.clone(),
          self.status["binary"].as_str().unwrap_or_default().into(),
          row,
          owner,
          msg["id"].clone(),
          self.bus.clone(),
        );
        return Ok(None);
      }
    }
    if channel == "agent-runtime:profile-logout" {
      self.kimi_profile = Value::Null;
    }
    let login =
      if channel == "agent-runtime:profile-login" { self.profile_login.remove(&owner) } else { None };
    // Use the same fresh project index for Codex, external agents and local
    // transcript imports. The worker never accepts grants from a message body.
    let roots = if matches!(channel, "agent-runtime:send" | "agent-runtime:sync-history") {
      let session = self.sessions.get(&owner).context("Closed window")?;
      match workspace::additional(&session.logic, &self.prefs, &msg["args"][0]) {
        Ok(roots) => roots,
        Err(error) if channel == "agent-runtime:sync-history" => {
          return Ok(Some(json!({"ok":false, "unchanged":true, "error":error.to_string()})));
        }
        Err(error) => return Err(error),
      }
    } else {
      vec![]
    };
    if !self.processes.contains_key(&Service::Providers) {
      let generation = self.sequence();
      let worker = match Process::providers(generation, &self.bus) {
        Ok(worker) => worker,
        Err(_) if channel == "provider:check-due" => {
          return Ok(Some(json!(runtimes::versions::due_in(&self.provider_status["codex"]))));
        }
        Err(_) if channel == "provider:check" => return Ok(Some(self.provider_status.clone())),
        Err(error) => return Err(error),
      };
      self.processes.insert(Service::Providers, worker);
    }
    let id = self.sequence();
    let profile = if channel == "agent-runtime:account" && msg["args"][0]["runtime"] == "kimi" {
      Some(&self.kimi_profile)
    } else {
      None
    };
    let worker = self.processes.get_mut(&Service::Providers).unwrap();
    worker.deadline = None;
    worker.send(json!({"id":id,"owner":owner,"channel":channel,"args":msg["args"],"config":{
      "directory": self.prefs.root, "binary":self.original, "busy":!self.running.is_empty(),
      "webProfile":profile, "login":login,
      "roots":roots, "settings":{"community.providers":self.prefs.values["community.providers"]}
    }}))?;
    if mutation {
      let step = if channel == "agent-runtime:uninstall" { "remove" } else { "check" };
      self.cli_progress(msg["args"][0].as_str().unwrap(), json!({"step":step}));
    }
    self.requests.insert(
      id,
      Pending {
        owner,
        id: msg["id"].clone(),
        method: channel.into(),
        archived: false,
        service: Service::Providers,
      },
    );
    Ok(None)
  }

  fn finish_marketplace(&mut self, success: bool) {
    if !success {
      self.logs.record("bundled_marketplace_recovery_failed");
    }
    for list in self.marketplace.finish(success) {
      let id = list["id"].as_u64().unwrap();
      if self.requests.get(&id).is_none_or(|req| !self.sessions.contains_key(&req.owner)) {
        self.requests.remove(&id);
      } else if self.processes[&Service::Codex].send(list).is_err() {
        self.exited(Service::Codex);
        break;
      }
    }
  }

  fn line(&mut self, service: Service, mut msg: Value) {
    if service == Service::Codex && msg["id"] == "initialize" {
      if msg["error"].is_object() {
        self.exited(service);
        return;
      }
      let process = self.processes.get_mut(&service).unwrap();
      process.deadline = None;
      let _ = process.send(json!({"method":"initialized"}));
      self.status["status"] = json!("ready");
      for key in ["codexHome", "userAgent"] {
        if msg["result"][key].is_string() {
          self.status[key] = msg["result"][key].take();
        }
      }
      self.broadcast("appserver:status", &self.status.clone());
      self.resolve_prepares(None);
      return;
    }
    if let Some(method) = msg["method"].as_str() {
      if !msg["id"].is_null() {
        self.approvals.insert(msg["id"].to_string());
        self.broadcast("rpc:server-request", &msg);
      } else {
        if let Some(id) = msg["params"]["threadId"].as_str() {
          if method == "turn/started" {
            self.running.insert(id.into());
          }
          if method == "turn/completed" {
            self.running.remove(id);
            if self.running.is_empty() && !self.codex_enabled() {
              self.processes.get_mut(&service).unwrap().deadline =
                Some(Instant::now() + Duration::from_secs(1));
            }
          }
        }
        self.broadcast("rpc:notification", &msg);
      }
      return;
    }
    if service == Service::Codex && self.marketplace.matches(&msg) {
      self.finish_marketplace(msg["error"].is_null() && msg["result"].is_object());
      return;
    }
    if service == Service::Providers
      && let Some(channel) = msg["channel"].as_str()
    {
      if channel == "agent-runtime:event" {
        if let Some(owner) = msg["owner"].as_u64() {
          self.outgoing.push_back((owner, json!({"channel":channel,"data":msg["data"]})));
        }
      } else if channel == "agent-runtime:cli-progress" {
        if let Some(runtime) = msg["data"]["runtime"].as_str()
          && self.cli_activity["runtime"] == runtime
        {
          self.cli_progress(runtime, msg["data"]["detail"].clone());
        }
      } else if matches!(channel, "provider:changed" | "gs:changed") {
        if channel == "provider:changed" {
          for id in ["claude", "kimi"] {
            if msg["data"][id].is_object() {
              self.provider_status[id] = msg["data"][id].clone();
            }
          }
          self.broadcast(channel, &self.provider_status.clone());
        } else {
          self.broadcast(channel, &msg["data"]);
        }
      }
      return;
    }
    let Some(id) = msg["id"].as_u64() else {
      return;
    };
    if self.requests.get(&id).is_none_or(|req| req.service != service) {
      return;
    }
    let request = self.requests.remove(&id).unwrap();
    if matches!(request.method.as_str(), "agent-runtime:prepare" | "agent-runtime:uninstall") {
      self.cli_finished(msg["data"]["ok"] == true);
    }
    let data = if !msg["error"].is_null() {
      let error = msg["error"]["message"]
        .as_str()
        .or_else(|| msg["error"].as_str())
        .unwrap_or("Application request failed");
      json!({"id":request.id,"error":error})
    } else if service == Service::Providers {
      if request.method == "agent-runtime:send" && msg["data"]["result"]["runtime"] == "antigravity" {
        // Only the window displaying this quota should query the CLI. Do not
        // forward the conversation or the reply to other windows.
        self.broadcast("agent-runtime:usage-changed", &json!("antigravity"));
      }
      if request.method == "agent-runtime:cli-status" && msg["data"]["ok"] == true {
        msg["data"]["result"]["codex"] = self.codex_cli();
        msg["data"]["result"]["activity"] = self.cli_activity.clone();
      }
      if request.method == "provider:check" {
        msg["data"] = self.provider_status.clone();
      }
      if request.method == "provider:check-due" {
        let delay = runtimes::versions::due_in(&self.provider_status["codex"]);
        msg["data"] = json!(msg["data"].as_u64().unwrap_or(delay).min(delay));
      }
      if request.method == "agent-runtime:profile-login" && msg["data"]["result"]["status"] == "connected"
      {
        self.kimi_profile = msg["data"]["result"].clone();
      }
      json!({"id":request.id,"data":msg["data"]})
    } else {
      let mut result = msg["result"].take();
      match request.method.as_str() {
        "account/read" => {
          let account = &result["account"];
          let email = account["email"].as_str().unwrap_or_default();
          let name =
            account["name"].as_str().unwrap_or_else(|| email.split('@').next().unwrap_or_default());
          self.profile = if name.is_empty() {
            Value::Null
          } else {
            json!({"name":name,"username":account["username"]})
          };
        }
        "account/logout" => self.profile = Value::Null,
        "thread/list" => {
          if let Some(home) = self.status["codexHome"].as_str() {
            runtimes::filter_page(&mut result, Path::new(home), request.archived);
          }
        }
        "model/list" => {
          if let Some(models) = result["data"].as_array() {
            self.models = models.iter().filter_map(|m| m["model"].as_str().map(str::to_owned)).collect();
          }
        }
        _ => {}
      }
      json!({"id":request.id,"data":{"ok":true,"result":result}})
    };
    self.outgoing.push_back((request.owner, data));
    if service == Service::Providers && !self.requests.values().any(|p| p.service == service) {
      self.processes.get_mut(&service).unwrap().deadline = Some(Instant::now() + Duration::from_secs(8));
    }
  }

  fn stop_service(&mut self, service: Service) {
    self.processes.remove(&service);
    self.requests.retain(|_, p| {
      if p.service != service {
        return true;
      }
      self.outgoing.push_back((p.owner, json!({"id":p.id,"error":"Runtime disconnected"})));
      false
    });
  }

  fn exited(&mut self, service: Service) {
    self.stop_service(service);
    if service == Service::Providers && self.cli_activity["runtime"] != "codex" {
      self.cli_finished(false);
    }
    if service == Service::Codex {
      self.marketplace = Default::default();
      self.profile = Value::Null;
      self.approvals.clear();
      self.running.clear();
      if !self.codex_enabled() {
        self.retry = None;
        self.offline("Codex is disabled");
        return;
      }
      if self.status["status"] == "ready" {
        self.status["status"] = json!("crashed");
        self.broadcast("appserver:status", &self.status.clone());
        self.retry = Some(Instant::now() + Duration::from_millis(800));
      } else if self.status["binary"].as_str().map(Path::new) != Some(&self.original) {
        self.status["binary"] = json!(self.original);
        self.retry = Some(Instant::now());
      } else {
        self.offline("Codex app-server failed to initialize");
      }
    }
  }
}
