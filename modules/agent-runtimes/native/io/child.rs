use super::*;
use std::{
  io::{Read, Write},
  process::{Child, Stdio},
};

struct Running {
  child: Child,
  stdin: Option<mpsc::Sender<String>>,
  readers: u8,
  detached: bool,
}
#[derive(Default)]
pub(super) struct Children(HashMap<u64, Running>);

// TCP and pipe reads can split a UTF-8 code point. Keep the trailing bytes
// for the next read even when the previous chunk did not contain a newline.
fn pipe(mut input: impl Read + Send + 'static, token: u64, name: &'static str, tx: Sender) {
  thread::spawn(move || {
    let mut buf = [0u8; 32768];
    let mut pending = 0;
    loop {
      let size = match input.read(&mut buf[pending..]) {
        Ok(0) | Err(_) => break,
        Ok(n) => n + pending,
      };
      let end = match std::str::from_utf8(&buf[..size]) {
        Err(e) if e.error_len().is_none() => e.valid_up_to(),
        _ => size,
      };
      if end > 0
        && tx
          .send(Message::Signal(
            json!({"child":token,"stream":name,"data":String::from_utf8_lossy(&buf[..end])}),
          ))
          .is_err()
      {
        return;
      }
      pending = size - end;
      buf.copy_within(end..size, 0);
    }
    if pending > 0 {
      let _ = tx.send(Message::Signal(
        json!({"child":token,"stream":name,"data":String::from_utf8_lossy(&buf[..pending])}),
      ));
    }
    let _ = tx.send(Message::Closed(token));
  });
}

impl Children {
  pub(super) fn io(&mut self, op: &str, args: &Value, env: &Environment, tx: &Sender) -> Result<Value> {
    let token = id(&args[0])?;
    if op == "child.spawn" {
      ensure!(!self.0.contains_key(&token), "Duplicate child handle");
      let mut cmd = crate::locator::command(text(&args[1])?);
      let options = &args[3];
      let args: Vec<String> = serde_json::from_value(args[2].clone())?;
      let ignored = options["stdio"] == "ignore";
      agent_host::arguments(&mut cmd, &args, options["windowsVerbatimArguments"] == true)?;
      cmd
        .current_dir(options["cwd"].as_str().map(PathBuf::from).unwrap_or_else(|| env.cwd.clone()))
        .env_clear()
        .envs(&env.vars);
      if let Some(vars) = options["env"].as_object() {
        cmd.envs(vars.iter().filter_map(|(k, v)| v.as_str().map(|s| (k, s))));
      }
      let io = || if ignored { Stdio::null() } else { Stdio::piped() };
      let mut child = cmd.stdin(io()).stdout(io()).stderr(io()).spawn()?;
      let pid = child.id();
      if let Some(stdout) = child.stdout.take() {
        pipe(stdout, token, "stdout", tx.clone());
      }
      if let Some(stderr) = child.stderr.take() {
        pipe(stderr, token, "stderr", tx.clone());
      }
      let stdin = child.stdin.take().map(|mut input| {
        let (sender, rx) = mpsc::channel::<String>();
        let events = tx.clone();
        thread::spawn(move || {
          for text in rx {
            if let Err(error) = input.write_all(text.as_bytes()).and_then(|_| input.flush()) {
              let _ = events
                .send(Message::Signal(json!({"child":token,"stream":"stdin","error":error.to_string()})));
              break;
            }
          }
        });
        sender
      });
      self.0.insert(
        token,
        Running {
          child,
          stdin,
          readers: if ignored { 0 } else { 2 },
          detached: options["detached"] == true,
        },
      );
      return Ok(json!(pid));
    }
    let Some(process) = self.0.get_mut(&token) else {
      return Ok(Value::Bool(false));
    };
    match op {
      "child.write" => {
        let writer = process.stdin.as_ref().context("Input pipe has closed")?;
        writer.send(text(&args[1])?.into()).map_err(|_| anyhow!("Input pipe has closed"))?;
      }
      "child.end" => {
        process.stdin.take();
      }
      "child.kill" => {
        process.stdin.take();
        let _ = process.child.kill();
      }
      "child.unref" => process.detached = true,
      _ => bail!("Unknown child operation"),
    }
    Ok(Value::Bool(true))
  }

  pub(super) fn closed(&mut self, id: u64) {
    if let Some(child) = self.0.get_mut(&id) {
      child.readers = child.readers.saturating_sub(1);
    }
  }
  pub(super) fn waiting(&self) -> bool {
    self.0.values().any(|p| p.readers == 0)
  }
  pub(super) fn reap(&mut self) -> Value {
    let mut completed = vec![];
    self.0.retain(|&id, p| {
      if p.readers != 0 {
        return true;
      }
      match p.child.try_wait() {
        Ok(None) => true,
        result => {
          completed.push(json!({"child":id,"code":result.ok().flatten().and_then(|s|s.code())}));
          false
        }
      }
    });
    Value::Array(completed)
  }
}

impl Drop for Children {
  fn drop(&mut self) {
    for (_, mut child) in self.0.drain() {
      child.stdin.take();
      if child.detached {
        thread::spawn(move || {
          let _ = child.child.wait();
        });
      } else {
        let _ = child.child.kill();
        let _ = child.child.wait();
      }
    }
  }
}
