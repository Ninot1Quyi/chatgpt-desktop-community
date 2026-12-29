use anyhow::{Context as _, Result, anyhow};
use rquickjs::{CatchResultExt, Context, Function, Runtime, function::Func};
use serde_json::Value;
use std::{
  cell::RefCell,
  rc::Rc,
  time::{Duration, Instant},
};

type Queue = Rc<RefCell<Vec<String>>>;

pub struct Logic {
  context: Context,
  messages: Queue,
  pub deadline: Option<Instant>,
}

impl Logic {
  pub fn new(prefs: &Value) -> Result<Self> {
    let runtime = Runtime::new()?;
    runtime.set_max_stack_size(4 * 1024 * 1024);
    let context = Context::full(&runtime)?;
    let messages: Queue = Default::default();
    let output = messages.clone();
    let prefs = prefs.to_string();
    context.with(|ctx| -> Result<()> {
      let globals = ctx.globals();
      globals.set("nativeSend", Func::from(move |json: String| output.borrow_mut().push(json)))?;
      globals.set("nativePrefs", Func::from(move || prefs.clone()))?;
      globals.set("nativeUUID", Func::from(|| uuid::Uuid::new_v4().to_string()))?;
      globals.set(
        "nativeBase64Text",
        Func::from(|encoded: String| {
          use base64::{Engine, engine::general_purpose::STANDARD};
          STANDARD
            .decode(encoded)
            .ok()
            .and_then(|bytes| String::from_utf8(bytes).ok())
            .unwrap_or_default()
        }),
      )?;
      globals.set(
        "nativeDigest",
        Func::from(|bytes: Vec<u8>| {
          use sha2::{Digest, Sha256};
          Sha256::digest(bytes).to_vec()
        }),
      )?;
      globals.set(
        "nativeConfirm",
        Func::from(|message: String| {
          rfd::MessageDialog::new()
            .set_title(env!("PRODUCT_NAME"))
            .set_description(message)
            .set_buttons(rfd::MessageButtons::YesNo)
            .show()
            == rfd::MessageDialogResult::Yes
        }),
      )?;
      ctx
        .eval::<(), _>(include_str!(concat!(env!("OUT_DIR"), "/logic.js")))
        .catch(&ctx)
        .map_err(|e| anyhow!("{e:?}"))?;
      Ok(())
    })?;
    Ok(Self { context, messages, deadline: None })
  }

  fn run<T>(&self, f: impl for<'js> FnOnce(&rquickjs::Ctx<'js>) -> rquickjs::Result<T>) -> Result<T> {
    self.context.with(|ctx| {
      let value = f(&ctx).catch(&ctx).map_err(|e| anyhow!("{e:?}"))?;
      ctx.drain_jobs().map_err(|e| anyhow!("{e:?}"))?;
      Ok(value)
    })
  }

  pub fn dispatch(&self, message: &Value) -> Result<()> {
    self.run(|ctx| ctx.globals().get::<_, Function>("dispatch")?.call((message.to_string(),)))
  }

  pub fn workspace(&self, project: &Value) -> Result<Vec<String>> {
    let value: String =
      self.run(|ctx| ctx.globals().get::<_, Function>("workspace")?.call((project.to_string(),)))?;
    Ok(serde_json::from_str(&value)?)
  }

  pub fn collect(&mut self) -> Result<Vec<Value>> {
    let delay: i64 = self.run(|ctx| ctx.globals().get::<_, Function>("snapshot")?.call(()))?;
    self.deadline =
      (delay >= 0).then(|| Instant::now() + Duration::from_millis(delay.min(86400000) as u64));
    let messages = std::mem::take(&mut *self.messages.borrow_mut());
    messages.into_iter().map(|s| serde_json::from_str(&s).context("Invalid logic message")).collect()
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use serde_json::json;

  #[test]
  fn loads_real_store_and_round_trips_a_host_request() -> Result<()> {
    let mut logic = Logic::new(&json!({"ui.theme":"dark","ui.language":"zh-CN"}))?;
    logic.dispatch(&json!({"action":"init"}))?;
    let init = logic.collect()?;
    let request = init.iter().find(|m| m["channel"] == "chat-history:read").unwrap();
    assert!(init.iter().any(|m| m["patch"]["ui"]["language"] == "zh-CN"));
    logic.dispatch(&json!({"id":request["id"], "data":{"entries":{},"revision":0}}))?;
    assert!(logic.collect()?.iter().any(|m| m["channel"] == "prefs:read"));
    logic.dispatch(&json!({"action":"setPermission","args":["ask"]}))?;
    logic.dispatch(&json!({"action":"ui","args":[{"sidebarOpen":false}]}))?;
    assert!(logic.collect()?.iter().any(|m| m["patch"]["ui"]["sidebarOpen"] == false));
    Ok(())
  }
}
