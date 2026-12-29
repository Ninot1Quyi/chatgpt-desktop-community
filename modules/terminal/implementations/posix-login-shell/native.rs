use serde_json::{Value, json};

pub fn prepare_command(params: &mut Value) {
  if params["tty"] == true && params["env"]["TERM"].is_null() {
    params["env"]["TERM"] = json!("xterm-256color");
  }
}
