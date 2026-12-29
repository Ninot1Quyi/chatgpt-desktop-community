use serde_json::{Value, json};
use windows_registry::CURRENT_USER;

fn loopback(server: &str) -> Option<String> {
  let (host, port) = server.trim().rsplit_once(':')?;
  if !matches!(host, "127.0.0.1" | "localhost" | "[::1]") {
    return None;
  }
  let port = port.parse::<u16>().ok().filter(|p| *p > 0)?;
  Some(format!("http://{host}:{port}"))
}

// Translate WinINet's local bypass patterns to conventional NO_PROXY entries.
// Only plain loopback endpoints are copied. Never forward proxy credentials.
fn bypass_list(override_list: &str) -> String {
  let mut entries = vec!["localhost".to_owned(), "127.0.0.1".to_owned(), "::1".to_owned()];
  for entry in override_list.split(';').map(str::trim).filter(|e| !e.is_empty()) {
    let value = if entry.eq_ignore_ascii_case("<local>") {
      continue;
    } else if let Some(prefix) = entry.strip_suffix(".*") {
      let Ok(mut octets) = prefix.split('.').map(str::parse::<u8>).collect::<Result<Vec<_>, _>>() else {
        continue;
      };
      if octets.len() > 3 {
        continue;
      }
      let bits = octets.len() * 8;
      octets.resize(4, 0);
      format!("{}.{}.{}.{}/{bits}", octets[0], octets[1], octets[2], octets[3])
    } else {
      let host = entry.strip_prefix("*.").unwrap_or(entry);
      if !host.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'-' | b':' | b'[' | b']'))
      {
        continue;
      }
      host.to_ascii_lowercase()
    };
    if !entries.contains(&value) {
      entries.push(value);
    }
  }
  entries.join(",")
}

fn configured(params: &Value, names: &[&str]) -> bool {
  names.iter().any(|key| {
    std::env::var_os(key).is_some()
      || params["env"]
        .as_object()
        .is_some_and(|env| env.keys().any(|name| name.eq_ignore_ascii_case(key)))
  })
}

pub fn prepare_command(params: &mut Value) {
  if params["tty"] == true && params["env"]["TERM"].is_null() {
    params["env"]["TERM"] = json!("xterm-256color");
  }
  // command/exec constructs a fresh environment. Inheriting the proxy only
  // in app-server leaves its Windows sandbox seeing a different configuration.
  if configured(params, &["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"]) {
    return;
  }
  let Ok(key) = CURRENT_USER.open(r"Software\Microsoft\Windows\CurrentVersion\Internet Settings") else {
    return;
  };
  if key.get_u32("ProxyEnable").ok() != Some(1)
    || key.get_string("AutoConfigURL").is_ok_and(|url| !url.trim().is_empty())
  {
    return;
  }
  let Some(url) = key.get_string("ProxyServer").ok().and_then(|v| loopback(&v)) else {
    return;
  };
  params["env"]["HTTP_PROXY"] = json!(url);
  params["env"]["HTTPS_PROXY"] = json!(url);
  if !configured(params, &["NO_PROXY"]) {
    params["env"]["NO_PROXY"] = json!(bypass_list(&key.get_string("ProxyOverride").unwrap_or_default()));
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn explicit_environment_wins_and_credentials_never_leave_the_registry() {
    for value in [
      "user:secret@127.0.0.1:1234",
      "example.com:1234",
      "localhost:0",
      "localhost:65536",
      "localhost:1234/path",
      "http=localhost:80;https=localhost:82",
    ] {
      assert!(loopback(value).is_none());
    }
    assert_eq!(loopback("127.0.0.1:3128").as_deref(), Some("http://127.0.0.1:3128"));
    let mut req = json!({"tty":true,"env":{"http_proxy":null,"TERM":"xterm"}});
    let before = req.clone();
    prepare_command(&mut req);
    assert_eq!(req, before);
    assert_eq!(
      bypass_list("<local>;10.*;192.168.*;*.test.local;localhost"),
      "localhost,127.0.0.1,::1,10.0.0.0/8,192.168.0.0/16,test.local"
    );
  }
}
