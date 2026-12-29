//! An on-demand worker for the bundled provider handlers. Each worker owns
//! its own QuickJS context, pipes, file handles and SQL transactions. No
//! provider API or source evaluation is registered on a UI or browser context.
mod child;
mod database;
mod files;
mod http;
use super::{Bus, Event, Service};
use crate::agent_host;
use anyhow::{Context as _, Result, anyhow, bail, ensure};
use base64::{
  Engine,
  engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
};
use rquickjs::{CatchResultExt, Context, Ctx, Function, Runtime, TypedArray, function::Func};
use serde_json::{Value, json};
use std::{
  cell::RefCell, collections::HashMap, path::PathBuf, rc::Rc, sync::mpsc, thread, time::Duration,
};

type Sender = mpsc::Sender<Message>;
enum Message {
  Request(Value),
  Signal(Value),
  Bytes(u64, Vec<u8>),
  Closed(u64),
  Shutdown,
}

#[derive(Clone)]
struct Environment {
  home: PathBuf,
  temp: PathBuf,
  cwd: PathBuf,
  vars: HashMap<String, String>,
  #[cfg(test)]
  local_http: Option<u16>,
}
impl Environment {
  fn system() -> Result<Self> {
    let home = dirs::home_dir().context("Missing home directory")?;
    let mut vars = std::env::vars_os()
      .filter_map(|(k, v)| Some((k.into_string().ok()?, v.into_string().ok()?)))
      .collect::<HashMap<_, _>>();
    vars.remove("NODE_OPTIONS");
    vars.remove("NODE_PATH");
    Ok(Self {
      cwd: home.clone(),
      home,
      temp: std::env::temp_dir(),
      vars,
      #[cfg(test)]
      local_http: None,
    })
  }
  fn info(&self) -> Value {
    // CLI processes inherit their own environment. The provider scripts
    // only need executable locations and the supported config overrides.
    let names = [
      "PATH",
      "Path",
      "SystemRoot",
      "APPDATA",
      "LOCALAPPDATA",
      "CLAUDE_CLI_PATH",
      "CODEX_CLI_PATH",
      "ANTIGRAVITY_CLI_PATH",
      "KIMI_CLI_PATH",
      "CLAUDE_CONFIG_DIR",
      "KIMI_CODE_HOME",
      "KIMI_CODE_BASE_URL",
      "KIMI_CODE_OAUTH_HOST",
      "KIMI_OAUTH_HOST",
    ];
    let vars =
      names.into_iter().filter_map(|key| self.vars.get(key).map(|v| (key, v))).collect::<HashMap<_, _>>();
    json!({
      "home":self.home,"temp":self.temp,"cwd":self.cwd,"env":vars,
      "sep":std::path::MAIN_SEPARATOR.to_string(),"pid":std::process::id(),
      "type":agent_host::SYSTEM,"hostname":agent_host::hostname(),"release":agent_host::release(),
      "arch":match std::env::consts::ARCH{"aarch64"=>"arm64","x86_64"=>"x64",v=>v}
    })
  }
}

pub(super) struct Providers {
  tx: Sender,
  handle: Option<thread::JoinHandle<()>>,
}
impl Providers {
  pub fn start(bus: &Bus, generation: u64) -> Result<Self> {
    Self::with_environment(bus, generation, Environment::system()?)
  }
  fn with_environment(bus: &Bus, generation: u64, env: Environment) -> Result<Self> {
    let (tx, rx) = mpsc::channel();
    let state = tx.clone();
    let bus = bus.clone();
    let handle = thread::Builder::new()
      .stack_size(8 * 1024 * 1024)
      .name("community-providers".into())
      .spawn(move || {
        if let Err(error) = serve(env, bus.clone(), generation, state, rx) {
          eprintln!("Provider worker failed: {error}");
        }
        let _ = bus.send(Event::Eof(Service::Providers, generation));
      })?;
    Ok(Self { tx, handle: Some(handle) })
  }
  pub fn send(&self, value: Value) -> Result<()> {
    self.tx.send(Message::Request(value)).map_err(|_| anyhow!("Provider worker has stopped"))
  }
}
impl Drop for Providers {
  fn drop(&mut self) {
    let _ = self.tx.send(Message::Shutdown);
    if let Some(handle) = self.handle.take() {
      let _ = handle.join();
    }
  }
}

struct Host {
  env: Environment,
  tx: Sender,
  files: files::Files,
  processes: child::Children,
  sql: database::Sessions,
  http: http::Network,
  bytes: Vec<u8>,
}
fn error_value(e: anyhow::Error) -> Value {
  let code = e
    .downcast_ref::<std::io::Error>()
    .map(|e| {
      use std::io::ErrorKind::*;
      match e.kind() {
        NotFound => "ENOENT",
        AlreadyExists => "EEXIST",
        PermissionDenied => "EACCES",
        NotADirectory => "ENOTDIR",
        IsADirectory => "EISDIR",
        DirectoryNotEmpty => "ENOTEMPTY",
        _ => "EIO",
      }
    })
    .unwrap_or("EINVAL");
  json!({"error":e.to_string(),"code":code})
}
fn text(value: &Value) -> Result<&str> {
  value.as_str().context("Expected a string")
}
fn id(value: &Value) -> Result<u64> {
  value.as_u64().context("Invalid resource handle")
}

impl Host {
  fn call(&mut self, op: &str, s: &str, bytes: &[u8]) -> Result<Value> {
    let args = serde_json::from_str::<Value>(s)?;
    match op {
      "system" => Ok(self.env.info()),
      "random" => {
        let len = id(&args[0])?;
        ensure!(len <= 4096, "Random buffer too large");
        self.bytes = vec![0; len as usize];
        getrandom::fill(&mut self.bytes).map_err(|_| anyhow!("Random source unavailable"))?;
        Ok(Value::Null)
      }
      "decode" => {
        let s = text(&args[0])?;
        self.bytes = match args[1].as_str() {
          Some("base64url") => URL_SAFE_NO_PAD.decode(s.trim_end_matches('='))?,
          Some("base64") => STANDARD.decode(s)?,
          _ => s.as_bytes().to_vec(),
        };
        Ok(Value::Null)
      }
      "encode" => Ok(json!(match args[0].as_str() {
        Some("hex") => bytes.iter().map(|b| format!("{b:02x}")).collect::<String>(),
        Some("base64") => STANDARD.encode(bytes),
        _ => String::from_utf8_lossy(bytes).into_owned(),
      })),
      "url" => {
        let url = if let Some(base) = args[1].as_str() {
          url::Url::parse(base)?.join(text(&args[0])?)?
        } else {
          url::Url::parse(text(&args[0])?)?
        };
        Ok(json!({"href":url.as_str(),"hostname":url.host_str(),"protocol":format!("{}:",url.scheme()),
          "port":url.port().map(|p|p.to_string()).unwrap_or_default(),"username":url.username(),
          "password":url.password().unwrap_or_default(),"origin":url.origin().ascii_serialization(),"pathname":url.path()}))
      }
      op if op.starts_with("child.") => self.processes.io(op, &args, &self.env, &self.tx),
      op if op.starts_with("http.") => {
        #[cfg(test)]
        if op == "http.open"
          && let Some(port) = self.env.local_http
        {
          ensure!(port > 0, "No network in this fixture");
          let mut local = args.clone();
          let url = url::Url::parse(text(&local[1]["url"])?)?;
          local[1]["url"] = json!(format!("http://127.0.0.1:{port}{}", url.path()));
          return self.http.io(op, &local, &self.tx);
        }
        self.http.io(op, &args, &self.tx)
      }
      op if op.starts_with("sql.") => self.sql.io(op, &args, &self.env.home),
      op if op.starts_with("fs.") || op.starts_with("path.") => {
        self.files.io(op, &args, bytes, &self.env, &self.tx, &mut self.bytes)
      }
      _ => bail!("Unsupported provider operation: {op}"),
    }
  }
}

struct Binary(Vec<u8>);
impl<'js> rquickjs::IntoJs<'js> for Binary {
  fn into_js(self, ctx: &Ctx<'js>) -> rquickjs::Result<rquickjs::Value<'js>> {
    TypedArray::<u8>::new(ctx.clone(), self.0)?.into_js(ctx)
  }
}

fn install(ctx: &Ctx<'_>, host: Rc<RefCell<Host>>, bus: Bus, generation: u64) -> rquickjs::Result<()> {
  let global = ctx.globals();
  let buffer = host.clone();
  global
    .set("nativeTakeBytes", Func::from(move || Binary(std::mem::take(&mut buffer.borrow_mut().bytes))))?;
  global.set(
    "nativeCall",
    Func::from(move |op: String, args: String, binary: TypedArray<'_, u8>| {
      // The provider worker is single-threaded. No operation in Host::call
      // can re-enter the VM and no byte slice escapes this synchronous call.
      let bytes = unsafe { binary.as_bytes() }.unwrap_or_default();
      let value = host.borrow_mut().call(&op, &args, bytes);
      match value {
        Ok(value) => json!({"value":value}),
        Err(e) => error_value(e),
      }
      .to_string()
    }),
  )?;
  global.set("nativeUUID", Func::from(|| uuid::Uuid::new_v4().to_string()))?;
  global.set(
    "nativePost",
    Func::from(move |line: String| {
      if let Ok(data) = serde_json::from_str(&line) {
        let _ = bus.send(Event::Line(Service::Providers, generation, data));
      }
    }),
  )?;
  ctx.eval::<(), _>(include_str!(concat!(env!("OUT_DIR"), "/providers.js")))
}

#[cfg(test)]
mod tests;
fn serve(
  env: Environment,
  bus: Bus,
  generation: u64,
  tx: Sender,
  rx: mpsc::Receiver<Message>,
) -> Result<()> {
  let runtime = Runtime::new()?;
  runtime.set_max_stack_size(4 * 1024 * 1024);
  let context = Context::full(&runtime)?;
  let host = Rc::new(RefCell::new(Host {
    env,
    tx,
    files: Default::default(),
    processes: Default::default(),
    sql: Default::default(),
    http: Default::default(),
    bytes: Vec::new(),
  }));
  context.with(|ctx| -> Result<()> {
    install(&ctx, host.clone(), bus, generation)
      .catch(&ctx)
      .map_err(|e| anyhow!("Provider initialization: {e:?}"))?;
    let dispatch: Function = ctx.globals().get("nativeDispatch")?;
    let next: Function = ctx.globals().get("nativeNext")?;
    let mut timeout = Duration::from_secs(3600);
    loop {
      let mut done = false;
      let event = match rx.recv_timeout(timeout) {
        Ok(Message::Request(value)) => json!({"request":value}),
        Ok(Message::Signal(value)) => value,
        Ok(Message::Bytes(token, bytes)) => {
          host.borrow_mut().bytes = bytes;
          json!({"transfer":token})
        }
        Ok(Message::Closed(token)) => {
          host.borrow_mut().processes.closed(token);
          Value::Null
        }
        Ok(Message::Shutdown) | Err(mpsc::RecvTimeoutError::Disconnected) => {
          done = true;
          json!({"shutdown":true})
        }
        Err(mpsc::RecvTimeoutError::Timeout) => Value::Null,
      };
      let completed = host.borrow_mut().processes.reap();
      dispatch
        .call::<_, ()>((event.to_string(), completed.to_string()))
        .catch(&ctx)
        .map_err(|e| anyhow!("Provider event: {e:?}"))?;
      ctx.drain_jobs().map_err(|e| anyhow!("Processing provider event: {e:?}"))?;
      if done {
        break;
      }
      let delay = next.call::<_, i64>(())?;
      timeout = Duration::from_millis(delay.clamp(0, 3600000) as u64);
      if host.borrow().processes.waiting() {
        timeout = timeout.min(Duration::from_millis(30));
      }
    }
    Ok(())
  })
}
