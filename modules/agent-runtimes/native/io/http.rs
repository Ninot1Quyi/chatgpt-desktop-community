use super::*;
use reqwest::{Method, blocking::Client, redirect::Policy};
use std::io::Read;

// One outstanding read per response. The provider's original download
// pipeline controls backpressure, idle timeouts, retries and hash checks.
#[derive(Default)]
pub(super) struct Network(HashMap<u64, mpsc::Sender<u64>>);
impl Network {
  pub(super) fn io(&mut self, op: &str, args: &Value, tx: &Sender) -> Result<Value> {
    let token = id(&args[0])?;
    match op {
      "http.open" => {
        ensure!(!self.0.contains_key(&token), "Duplicate request");
        let request = args[1].clone();
        let (send, read) = mpsc::channel();
        self.0.insert(token, send);
        let tx = tx.clone();
        thread::spawn(move || {
          let mut active = token;
          if let Err(error) = receive(&request, &mut active, read, &tx) {
            let _ = tx.send(Message::Signal(json!({"task":active,"error":error.to_string()})));
          }
        });
      }
      "http.read" => {
        self
          .0
          .get(&token)
          .context("Body is closed")?
          .send(id(&args[1])?)
          .map_err(|_| anyhow!("Body is no longer available"))?;
      }
      "http.close" => {
        self.0.remove(&token);
      }
      _ => bail!("Invalid response operation"),
    }
    Ok(Value::Null)
  }
}

fn receive(request: &Value, active: &mut u64, read: mpsc::Receiver<u64>, tx: &Sender) -> Result<()> {
  let url = url::Url::parse(text(&request["url"])?)?;
  let local = url.host_str().is_some_and(|v| matches!(v, "127.0.0.1" | "[::1]" | "localhost"));
  ensure!(
    (url.scheme() == "https" || local && url.scheme() == "http")
      && url.username().is_empty()
      && url.password().is_none(),
    "Invalid provider address"
  );
  let method = Method::from_bytes(text(&request["method"])?.as_bytes())?;
  ensure!(matches!(method, Method::GET | Method::HEAD | Method::POST), "Unsupported request method");
  let redirects = if local || method == Method::POST || request["redirect"] == "error" {
    Policy::none()
  } else {
    Policy::limited(8)
  };
  let mut builder = Client::builder();
  if local {
    builder = builder.no_proxy();
  }
  let client = builder
    .https_only(!local)
    .redirect(redirects)
    .connect_timeout(Duration::from_secs(15))
    .timeout(Duration::from_secs(60))
    .user_agent(concat!("chatgpt-desktop-community/", env!("PRODUCT_VERSION")))
    .build()?;
  let mut builder = client.request(method, url);
  if let Some(headers) = request["headers"].as_object() {
    for (k, v) in headers {
      builder = builder.header(k.as_str(), text(v)?);
    }
  }
  if let Some(body) = request["body"].as_str() {
    builder = builder.body(body.to_owned());
  }
  let mut response = builder.send().map_err(|e| e.without_url())?;
  let status = response.status();
  let headers: HashMap<_, _> = response
    .headers()
    .iter()
    .filter_map(|(k, v)| {
      let name = k.as_str();
      matches!(name, "content-length" | "content-type" | "content-range" | "retry-after")
        .then(|| (name, v.to_str().ok().unwrap_or_default()))
    })
    .collect();
  let meta = json!({"status":status.as_u16(),"statusText":status.canonical_reason(),"headers":headers});
  if tx.send(Message::Signal(json!({"task":*active,"data":meta}))).is_err() {
    return Ok(());
  }
  while let Ok(token) = read.recv_timeout(Duration::from_secs(65)) {
    *active = token;
    let mut buf = vec![0; 131072];
    let len = response.read(&mut buf)?;
    buf.truncate(len);
    if tx.send(Message::Bytes(token, buf)).is_err() || len == 0 {
      break;
    }
  }
  Ok(())
}
