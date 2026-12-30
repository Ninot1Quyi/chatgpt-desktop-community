//! In-process GPUI visual checks. No desktop capture, global input or real profile.
use crate::desktop::*;
use ::image::{
  ImageEncoder, RgbaImage,
  codecs::png::{CompressionType, FilterType, PngEncoder},
};
use anyhow::{Result, bail, ensure};
use std::{
  io::Read as _,
  path::PathBuf,
  sync::atomic::{AtomicBool, Ordering},
  time::{Duration, Instant},
};

static PASSED: AtomicBool = AtomicBool::new(false);

pub fn enabled() -> bool {
  crate::fixture_background() && std::env::var_os("COMMUNITY_VISUAL").is_some()
}

pub fn passed() -> bool {
  PASSED.load(Ordering::Relaxed)
}

pub fn launch(view: Entity<Desktop>, window: &Window, cx: &App) {
  window
    .spawn(cx, async move |cx| {
      match run(view, cx).await {
        Ok(()) => PASSED.store(true, Ordering::Relaxed),
        Err(err) => eprintln!("Visual check failed: {err:#}"),
      }
      let _ = cx.update(|_, cx| cx.quit());
    })
    .detach();
}

struct Scene<'a> {
  view: Entity<Desktop>,
  path: PathBuf,
  cx: &'a mut AsyncWindowContext,
}

impl Scene<'_> {
  async fn wait(&self, ms: u64) {
    self.cx.background_executor().timer(Duration::from_millis(ms)).await;
  }

  async fn until(&mut self, name: &str, ready: impl Fn(&Desktop) -> bool) -> Result<()> {
    let start = Instant::now();
    while !self.cx.update(|_, cx| ready(self.view.read(cx)))? {
      ensure!(start.elapsed().as_secs() < 15, "Timed out waiting for {name}");
      self.wait(25).await;
    }
    Ok(())
  }

  fn redraw(&mut self) -> Result<()> {
    self.cx.update(|window, cx| {
      window.simulate_next_frame(cx);
      window.refresh();
      window.draw(cx).clear(cx);
    })
  }

  fn pointer(&mut self, x: f32, y: f32, click: bool) -> Result<()> {
    let position = point(px(x), px(y));
    self.cx.update(|window, cx| window.simulate_mouse_move(position, cx))?;
    self.redraw()?;
    if click {
      self.cx.update(|window, cx| {
        let button = MouseButton::Left;
        let modifiers = Modifiers::default();
        window.dispatch_event(
          PlatformInput::MouseDown(MouseDownEvent {
            position,
            button,
            modifiers,
            click_count: 1,
            first_mouse: false,
          }),
          cx,
        );
        window.dispatch_event(
          PlatformInput::MouseUp(MouseUpEvent { position, button, modifiers, click_count: 1 }),
          cx,
        );
      })?;
    }
    self.redraw()
  }

  async fn settings(&mut self, id: &str) -> Result<()> {
    self.cx.update(|window, cx| {
      self
        .view
        .update(cx, |app, cx| app.trigger(command("settings", json!(id)), Point::default(), window, cx));
    })?;
    self.until(id, |app| app.ui()["settingsOpen"].flag() && app.section == id).await?;
    self.redraw()?;
    self.wait(230).await;
    self.capture(&format!("settings-{id}"))
  }

  async fn cli(&mut self, dark: bool) -> Result<()> {
    self.path.push(if dark { "cli-dark" } else { "cli" });
    self
      .until("CLI discovery", |app| {
        app.state["cliStatus"]["codex"]["source"] == "missing" && app.state["connected"].list().is_empty()
      })
      .await?;
    self.capture("sign-in")?;
    let action = |scene: &mut Self, name| {
      scene.cx.update(|window, cx| {
        scene
          .view
          .update(cx, |app, cx| app.trigger(command(name, json!("codex")), Point::default(), window, cx));
      })
    };
    // Hit the actual controls, including the initially disabled login button.
    self.pointer(820., 345., true)?;
    self.wait(100).await;
    ensure!(
      self.cx.update(|_, cx| self.view.read(cx).state["loginStatus"] == "idle")?,
      "Login started before installation"
    );
    self.pointer(750., 345., true)?;
    self
      .until("install without login", |app| {
        app.state["cliStatus"]["codex"]["managed"].flag() && app.state["loginStatus"] == "idle"
      })
      .await?;
    self.redraw()?;
    self.wait(200).await;
    self.capture("installed")?;
    self.pointer(820., 345., true)?;
    self.until("separate sign-in", |app| app.state["loginStatus"] == "waiting").await?;
    self.redraw()?;
    self.pointer(820., 345., true)?;
    self.until("cancel sign-in", |app| app.state["loginStatus"] == "idle").await?;
    self.redraw()?;
    self.pointer(750., 345., true)?;
    self.until("ask to uninstall", |app| app.confirm_cli.as_deref() == Some("codex")).await?;
    self.redraw()?;
    self.wait(200).await;
    self.capture("confirm")?;
    self.pointer(if dark { 746. } else { 780. }, 345., true)?;
    self
      .until("cancel uninstall", |app| {
        app.confirm_cli.is_none() && app.state["cliStatus"]["codex"]["managed"].flag()
      })
      .await?;
    self.pointer(750., 345., true)?;
    self.pointer(830., 345., true)?;
    self
      .until("remove without login", |app| {
        app.state["cliStatus"]["codex"]["source"] == "missing" && app.state["loginStatus"] == "idle"
      })
      .await?;
    self.settings("account").await?;
    self.settings("general").await?;
    action(self, "provider")?;
    self.redraw()?;
    self.wait(230).await;
    self.capture("provider")
  }

  async fn gallery(&mut self) -> Result<()> {
    self.path.push("gallery");
    crate::shell::check_window_chrome(self.cx, false).await?;
    self.capture("home")?;
    self.pointer(80., 328., true)?;
    self.until("project chat", |app| app.active() == "build" && !app.turns.is_empty()).await?;
    self.pointer(620., 414., false)?;
    self.wait(360).await;
    self.capture("workspace")?;
    for (name, x, y) in [
      ("account-menu", 69., 796.),
      ("file-menu", 126., 24.),
      ("view-menu", 210., 23.),
      ("thread-menu", 438., 70.),
      ("plus-menu", 439., 782.),
      ("permission-menu", 497., 782.),
      ("model-menu", 1007., 782.),
    ] {
      self.pointer(x, y, true)?;
      self.wait(250).await;
      self.capture(name)?;
      if name == "model-menu" {
        self.pointer(889., 694., true)?;
        self.wait(360).await;
        self.capture("model-advanced")?;
      }
      self.cx.update(|window, cx| window.dispatch_keystroke(Keystroke::parse("escape").unwrap(), cx))?;
      self.redraw()?;
    }
    for (name, y) in [("thread-card", 328.), ("project-card", 298.)] {
      self.pointer(106., y, false)?;
      self.wait(740).await;
      self.capture(name)?;
    }
    for (name, y) in [("pull-requests", 132.), ("scheduled", 163.), ("sites", 194.), ("plugins", 225.)] {
      self.pointer(70., y, true)?;
      self.until(name, |app| app.ui()["navView"] == name).await?;
      self.pointer(470., 381., false)?;
      self.wait(300).await;
      self.capture(&format!("nav-{name}"))?;
    }
    self.settings("general").await?;
    self.pointer(68., 421., true)?;
    self
      .until("local account section", |app| app.ui()["settingsOpen"].flag() && app.section == "account")
      .await?;
    self.redraw()?;
    self.wait(230).await;
    self.capture("settings-account")?;
    for section in [
      "appearance",
      "profile",
      "voice",
      "shortcuts",
      "usage",
      "configuration",
      "personalization",
      "connections",
      "hooks",
      "plugins",
      "removed-projects",
      "archived",
    ] {
      self.settings(section).await?;
    }
    Ok(())
  }

  async fn activity(&mut self) -> Result<()> {
    self.until("command history", |app| app.active() == "activity" && !app.turns.is_empty()).await?;
    self.pointer(477., 201., true)?;
    self.pointer(367., 234., false)?;
    self.wait(300).await;
    check_command_rows(&self.pixels("commands")?)?;
    for (index, y) in [227., 254., 281.].into_iter().enumerate() {
      let key = format!("activity:item-0-1-{index}");
      self.pointer(485., y, true)?;
      self.until("command details", |app| app.expanded.contains(&key)).await?;
      if index == 1 {
        self.wait(300).await;
        self.capture("command-detail")?;
      }
      self.pointer(485., y, true)?;
      self.until("close command details", |app| !app.expanded.contains(&key)).await?;
    }
    self.pointer(367., 234., false)?;
    self.cx.update(|window, cx| {
      self.view.read(cx).act("ui", json!([{"language":"zh-CN"}]));
      window.resize(size(px(720.), px(820.)));
    })?;
    self.until("Chinese command history", |app| app.zh).await?;
    self.wait(300).await;
    check_command_rows(&self.pixels("commands-narrow")?)
  }

  async fn updates(&mut self, dark: bool) -> Result<()> {
    self.path.push(if dark { "updates-dark" } else { "updates" });
    self
      .until("provider available", |app| {
        app.state["modelsByRuntime"]["antigravity"][0]["model"].is_string()
      })
      .await?;
    self.cx.update(|_, cx| {
      let app = self.view.read(cx);
      app
        .act("setModel", json!([app.state["modelsByRuntime"]["antigravity"][0]["model"], "antigravity"]));
    })?;
    self.until("provider lighting", |app| app.state["agentTheme"] == "antigravity").await?;
    self.wait(750).await;
    ensure!(!landscape_visible(&self.pixels("before")?, 25, 792), "Unexpected preset avatar");
    // Supply a non-square local file to the same crop and persistence path as the file picker.
    let temp = tempfile::tempdir()?;
    let file = temp.path().join("landscape.png");
    RgbaImage::from_fn(384, 256, |x, y| {
      let x = x as i32 - 64;
      let y = y as i32;
      let rgb = if y > 209 - (x - 90).abs() / 2 {
        [23, 57, 82]
      } else if y > 124 + (x - 36).abs() / 3 {
        [48, 120, 124]
      } else if (x - 156).pow(2) + (y - 103).pow(2) < 42 * 42 {
        [255, 240, 169]
      } else {
        [247, 122 + (y / 3) as u8, 76 + (y / 4) as u8]
      };
      ::image::Rgba([rgb[0], rgb[1], rgb[2], 255])
    })
    .save(&file)?;
    let photo = crate::preferences::avatar::prepare(&file)?;
    self.cx.update(|_, cx| self.view.read(cx).act("setLocalAvatar", json!([photo])))?;
    self.until("avatar saved", |app| app.local_avatar.is_some()).await?;
    self.redraw()?;
    self.wait(280).await;
    ensure!(landscape_visible(&self.pixels("uploaded")?, 25, 792), "Sidebar avatar missing");
    self
      .until("one Kimi update", |app| {
        app.available_updates() == 1 && app.update_hint().contains("Kimi Code")
      })
      .await?;
    self.pointer(202., 796., false)?;
    self.wait(900).await;
    self.capture("update-hint")?;
    self.pointer(68., 795., true)?;
    self
      .until("account menu", |app| app.popup.as_ref().is_some_and(|menu| menu.name == "profile"))
      .await?;
    self.wait(260).await;
    self.capture("account-menu")?;
    self.cx.update(|window, cx| window.dispatch_keystroke(Keystroke::parse("escape").unwrap(), cx))?;
    self.redraw()?;
    self.wait(120).await;
    self.pointer(202., 796., true)?;
    self
      .until("updates list", |app| {
        app.modal.as_ref().is_some_and(|(name, _)| name == "updates")
          && app.data("provider-status")["kimi"]["phase"] == "installing"
      })
      .await?;
    self.redraw()?;
    self.wait(300).await;
    check_update_icons(&self.pixels("dialog")?)?;
    self.cx.update(|window, cx| {
      self.view.update(cx, |app, cx| app.trigger(cmd("dismiss"), Point::default(), window, cx));
    })?;
    self.until("updates closed", |app| app.modal.is_none()).await?;
    self.settings("profile").await?;
    // The remove button moves with the localized change action.
    self.pointer(if dark { 604. } else { 644. }, 143., true)?;
    self.until("avatar removed", |app| app.local_avatar.is_none()).await?;
    self.wait(150).await;
    ensure!(!landscape_visible(&self.pixels("removed")?, 490, 121), "Removed avatar still visible");
    Ok(())
  }

  async fn handoff(&mut self) -> Result<()> {
    self.path.push("handoff");
    self.cx.update(|_, cx| self.view.read(cx).act("openThread", json!(["build"])))?;
    self.until("initial conversation", |app| app.active() == "build" && app.turns.len() == 1).await?;
    let mut previous = "codex";
    for (i, (runtime, phase, prompt)) in [
      ("kimi", "fork", "再检查一下缓存配置。"),
      ("codex", "pull", "按刚才的结果继续。"),
      ("kimi", "pull", "把最新的验证结果整理一下。"),
      ("antigravity", "fork", "确认这次构建有没有遗漏的步骤。"),
    ]
    .into_iter()
    .enumerate()
    {
      self.cx.update(|window, cx| {
        self.view.update(cx, |app, cx| {
          app.editor.update(cx, |editor, cx| editor.set_value(prompt, window, cx));
          app.act("setModel", json!([app.state["modelsByRuntime"][runtime][0]["model"], runtime]));
        });
      })?;
      self.until("model preview", |app| app.state["runtime"] == runtime).await?;
      // Outwait the former 250ms write timer and finish the theme transition.
      self.redraw()?;
      self.wait(700).await;
      self.redraw()?;
      self.cx.update(|_, cx| {
        let app = self.view.read(cx);
        let (label, opacity) = app.lighting.mark();
        ensure!(label == runtime && opacity > 0.99, "Sidebar still shows {label} for {runtime}");
        ensure!(app.active() == "build" && app.turns.len() == i + 1, "Preview changed the conversation");
        ensure!(app.state["threadAgent"] == previous, "Preview changed the owner");
        ensure!(app.state["chat"]["handoffTarget"] == runtime, "Missing preview target");
        ensure!(app.editor.read(cx).value() == prompt, "Preview lost the draft");
        ensure!(
          app.state["historyStatus"].is_null()
            && app.state["chat"]["syncing"].is_null()
            && app.state["chat"]["activeTurnId"].is_null()
            && app.state["waiting"].is_null(),
          "Preview started a transfer"
        );
        Ok::<_, anyhow::Error>(())
      })??;
      if i == 0 || runtime == "antigravity" {
        self.capture(&format!("preview-{runtime}"))?;
      }
      self.pointer(1130., 782., true)?;
      if i == 0 {
        self
          .until("unconfirmed previous transfer", |app| {
            app.state["historyStatus"]["operation"] == "interrupted"
              && app.state["chat"]["activeTurnId"].is_null()
          })
          .await?;
        self.wait(150).await;
        self.capture("unconfirmed")?;
        self.cx.update(|_, cx| {
          let app = self.view.read(cx);
          ensure!(app.editor.read(cx).value() == prompt, "Failed sync lost the draft");
          Ok::<_, anyhow::Error>(())
        })??;
        self.pointer(1086., 684., true)?;
        self
          .until("acknowledged but not sent", |app| {
            app.state["historyStatus"].is_null()
              && app.state["chat"]["activeTurnId"].is_null()
              && app.turns.len() == 1
          })
          .await?;
        self.cx.update(|window, cx| self.view.update(cx, |app, cx| app.send_message(window, cx)))?;
      }
      if runtime == "codex" {
        self
          .until("writer rejection", |app| {
            app.state["historyStatus"]["retry"] == true
              && app.state["historyStatus"]["text"].text().contains("1234")
              && app.state["historyStatus"]["operation"].is_null()
              && app.state["chat"]["activeTurnId"].is_null()
              && app.turns.len() == i + 1
          })
          .await?;
        self.wait(200).await;
        self.capture("writer-busy")?;
        self.cx.update(|_, cx| {
          let app = self.view.read(cx);
          ensure!(
            app.editor.read(cx).value() == prompt && app.modal.is_none(),
            "Blocked writer lost draft or opened a modal"
          );
          Ok::<_, anyhow::Error>(())
        })??;
        self.pointer(1118., 684., true)?;
      }
      self
        .until("history progress", |app| {
          app.state["waiting"]["phase"] == phase
            && app.state["waiting"]["runtime"] == runtime
            && app.state["chat"]["syncing"] == runtime
            && app.turns.len() == i + 2
        })
        .await?;
      self.redraw()?;
      self.wait(510).await;
      let first = self.pixels(&format!("{phase}-{runtime}"))?;
      if runtime == "antigravity" && !self.cx.update(|_, cx| self.view.read(cx).reduce_motion(cx))? {
        self.wait(240).await;
        let next = self.pixels("fork-antigravity-next")?;
        // The track is under the last message, left of the phase label.
        let changed = (417..497)
          .filter(|&x| (645..656).any(|y| sample(&first, x, y)[0].abs_diff(sample(&next, x, y)[0]) > 24))
          .count();
        ensure!(changed > 8, "The handoff highlight did not move");
      }
      if runtime == "antigravity" {
        self.pointer(453., 650., false)?;
        self.wait(80).await;
        let hover = self.pixels("fork-cancel-hover")?;
        let x = (510..1000)
          .find(|&x| (644..658).any(|y| sample(&first, x, y)[0].abs_diff(sample(&hover, x, y)[0]) > 40))
          .ok_or_else(|| anyhow::anyhow!("Hovering the progress track did not reveal Cancel"))?;
        self.pointer(x as f32 + 4., 650., true)?;
        self.until("rollback requested", |app| app.state["chat"]["syncStage"] == "rollback").await?;
        self.capture("fork-rollback")?;
        self.cx.update(|_, cx| self.view.read(cx).client.finish_sample_sync())?;
        self
          .until("rollback complete", |app| {
            app.state["chat"]["activeTurnId"].is_null()
              && app.state["chat"]["syncing"].is_null()
              && app.state["threadAgent"] == previous
              && app.state["historyStatus"].is_null()
              && app.state["waiting"].is_null()
              && app.turns.len() == i + 1
          })
          .await?;
        self.wait(200).await;
        self.cx.update(|_, cx| {
          let app = self.view.read(cx);
          ensure!(
            app.editor.read(cx).value() == prompt && app.modal.is_none(),
            "Cancelled sync lost draft or opened a modal"
          );
          Ok::<_, anyhow::Error>(())
        })??;
        self.capture("fork-cancelled")?;
        self.pointer(1130., 782., true)?;
        self
          .until("fresh fork after rollback", |app| {
            app.state["chat"]["syncStage"] == "ready" && app.state["waiting"]["phase"] == "fork"
          })
          .await?;
        self.wait(180).await;
      }
      self.cx.update(|_, cx| self.view.read(cx).client.finish_sample_sync())?;
      self
        .until("fixture response", |app| {
          app.turns.len() == i + 2
            && app.state["chat"]["activeTurnId"].is_null()
            && app.state["threadAgent"] == runtime
            && app.state["waiting"].is_null()
        })
        .await?;
      previous = runtime;
    }
    Ok(())
  }

  async fn motion(&mut self, dark: bool) -> Result<()> {
    let mode = if dark { "dark" } else { "light" };
    self
      .until("model catalog", |app| {
        app.state["agentTheme"] == "codex"
          && app.state["modelsByRuntime"]["antigravity"][0]["model"].is_string()
      })
      .await?;
    self
      .cx
      .update(|_, cx| self.view.read(cx).act("preference", json!(["appearance.reduceMotion", "off"])))?;
    self
      .until("motion enabled", |app| app.state["preferences"]["appearance.reduceMotion"] == "off")
      .await?;
    let reference = lighting_reference()?;
    let mut rows = Vec::new();
    let mut previous = self.pixels(&format!("{mode}-codex"))?;
    for (i, agent) in ["kimi", "claude", "antigravity", "codex"].into_iter().enumerate() {
      // Use the normal model selection action. Only the compositor's sample time
      // is pinned so a delayed disk write cannot skip a phase of the transition.
      let start = Instant::now() + Duration::from_secs(i as u64);
      self.cx.update(|_, cx| {
        self.view.update(cx, |app, _| {
          app.lighting.sample_time = Some(start);
          app.act("setModel", json!([app.state["modelsByRuntime"][agent][0]["model"], agent]));
        })
      })?;
      self.until(agent, |app| app.state["agentTheme"] == agent && app.state["runtime"] == agent).await?;
      self.redraw()?;
      let mut steps = [0, 0];
      for (n, time) in [0, 125, 250, 375, 420, 500, 625, 750, 875, 1000, 1100].into_iter().enumerate() {
        let elapsed = Duration::from_micros(640 * time);
        self.cx.update(|_, cx| {
          self.view.update(cx, |app, _| {
            app.lighting.sample_time = Some(start + elapsed);
          })
        })?;
        let current =
          self.pixels(&format!("samples/{mode}-switch-{agent}/{n:02}-{:04}", elapsed.as_millis()))?;
        if time <= 1000 {
          let index = usize::from(dark) * 40 + i * 10 + n;
          let [bar, rail] = lighting_error(&current, &reference[index * FRAME_BYTES..][..FRAME_BYTES]);
          ensure!(bar.max(rail) < 4., "{mode} {agent} at {time}: RGB errors {bar}, {rail}");
          rows.push(json!({"mode":mode,"agent":agent,"ms":time as f64 * 0.64,"bar":bar,"rail":rail}));
        }
        let (label, opacity) = self.cx.update(|_, cx| self.view.read(cx).lighting.mark())?;
        if time == 500 {
          ensure!(opacity < 0.01, "The outgoing label should fade out before the incoming label");
        } else if time >= 1000 {
          ensure!(label == agent && opacity > 0.99, "Unexpected label after {agent} handoff");
        }
        for (i, diff) in difference(&previous, &current).into_iter().enumerate() {
          if time == 0 || time > 1000 {
            ensure!(diff < 0.3, "Jump outside the animation: {agent} strip {i} at {time} ({diff})");
          } else if diff > 0.1 {
            steps[i] += 1;
          }
        }
        previous = current;
      }
      ensure!(steps.iter().all(|n| *n >= 7), "Too few distinct {agent} frames: {steps:?}");
      self.capture(&format!("{mode}-{agent}"))?;
    }
    std::fs::write(self.path.join(format!("comparison-{mode}.json")), serde_json::to_vec_pretty(&rows)?)?;
    self.provider_dialog(mode).await
  }

  async fn provider_dialog(&mut self, mode: &str) -> Result<()> {
    // The capture window stays offscreen. Model a foreground panel in its
    // isolated store so task-completion refreshes use the live visibility path.
    self.cx.update(|_, cx| self.view.read(cx).act("visibility", json!([false])))?;
    for id in ["codex", "kimi", "claude", "antigravity"] {
      self.cx.update(|window, cx| {
        self.view.update(cx, |app, cx| {
          app.trigger(command("provider", json!(id)), Point::default(), window, cx);
        })
      })?;
      self
        .until(id, |app| {
          let state = &app.state;
          app.client.backend.sample_data
            && app.modal.as_ref().is_some_and(|(key, active)| key == "provider" && active == id)
            && state["connected"].list().contains(&json!(id))
            && match id {
              "codex" => !state["codexUsage"].list().is_empty(),
              "kimi" => state["kimiUsage"]["windows"][0]["remaining"] == 54,
              "antigravity" => {
                state["externalAccounts"][id]["groups"][0]["buckets"][0]["remaining"] == 72
              }
              _ => state["externalAccounts"][id]["groups"].is_null(),
            }
        })
        .await?;
      self.redraw()?;
      self.wait(125).await;
      self.capture(&format!("{mode}-provider-{id}"))?;
    }
    // Returning immediately must query again, even when the quota value
    // is unchanged. A completed response only supplies the previous reading.
    let checked = self.cx.update(|_, cx| {
      self.view.read(cx).state["externalAccounts"]["antigravity"]["checkedAt"].as_i64()
    })?;
    let Some(checked) = checked else { bail!("Missing quota timestamp") };
    self.cx.update(|window, cx| {
      self.view.update(cx, |app, cx| {
        for id in ["codex", "antigravity"] {
          app.trigger(command("provider", json!(id)), Point::default(), window, cx);
        }
      })
    })?;
    self
      .until("new quota on tab return", |app| {
        app.state["externalAccounts"]["antigravity"]["checkedAt"].as_i64().is_some_and(|t| t > checked)
          && app.state["externalAccountLoading"]["antigravity"] == false
      })
      .await?;
    self.check_quota_refresh(mode).await?;
    self.cx.update(|window, cx| {
      self.view.update(cx, |app, cx| {
        app.trigger(command("refresh-provider", json!("antigravity")), Point::default(), window, cx);
      })
    })?;
    self
      .until("empty quota on refresh", |app| {
        app.state["externalAccounts"]["antigravity"]["groups"] == json!([])
      })
      .await?;
    self.capture(&format!("{mode}-provider-empty"))?;
    Ok(())
  }

  async fn check_quota_refresh(&mut self, mode: &str) -> Result<()> {
    let before = self.pixels(&format!("{mode}-quota-before"))?;
    let previous = self.cx.update(|_, cx| {
      let app = self.view.read(cx);
      app.client.sample_quota(None);
      app.state["externalAccounts"]["antigravity"].clone()
    })?;
    self
      .until("pending automatic quota", |app| app.state["externalAccountLoading"]["antigravity"] == true)
      .await?;
    self.wait(150).await;
    let pending = self.pixels(&format!("{mode}-quota-refreshing"))?;
    // Compare both text rows and the progress bar, excluding the status line.
    let identical =
      (440..508).all(|y| (398..882).all(|x| sample(&before, x, y) == sample(&pending, x, y)));
    ensure!(identical, "Quota moved or changed during a refresh");
    self.cx.update(|_, cx| {
      let app = self.view.read(cx);
      ensure!(app.state["externalAccounts"]["antigravity"] == previous, "Lost previous usage");
      app.client.sample_quota(Some(64));
      Ok::<_, anyhow::Error>(())
    })??;
    self
      .until("replacement quota", |app| {
        app.state["externalAccountLoading"]["antigravity"] == false
          && app.state["externalAccounts"]["antigravity"]["groups"][0]["buckets"][0]["remaining"] == 64
      })
      .await?;
    let after = self.pixels(&format!("{mode}-quota-after"))?;
    ensure!(sample(&pending, 730, 499) != sample(&after, 730, 499), "Quota bar failed to update");
    Ok(())
  }

  fn capture(&mut self, name: &str) -> Result<()> {
    self.pixels(name).map(drop)
  }

  fn pixels(&mut self, name: &str) -> Result<RgbaImage> {
    self.redraw()?;
    let image = self.cx.update(|window, _| window.render_to_image())??;
    let (w, h) = image.dimensions();
    ensure!(w >= 720 && h >= 600, "Empty GPUI surface");
    let path = self.path.join(format!("{name}.png"));
    std::fs::create_dir_all(path.parent().unwrap())?;
    let writer = std::io::BufWriter::new(std::fs::File::create(path)?);
    PngEncoder::new_with_quality(writer, CompressionType::Fast, FilterType::NoFilter).write_image(
      image.as_raw(),
      w,
      h,
      ::image::ExtendedColorType::Rgba8,
    )?;
    println!("{name} {w} x {h}");
    Ok(image)
  }
}

// Coordinates refer to the fixed logical viewport, including on high-DPI displays.
fn sample(img: &RgbaImage, x: u32, y: u32) -> [u8; 4] {
  img.get_pixel(x * img.width() / 1280, y * img.height() / 820).0
}

// RGB samples from the original CSS at 1280 x 820. Light then dark, each
// switching Kimi -> Claude -> Antigravity -> Codex at ten phases, including
// the 42% refraction peak. Only the unobstructed titlebar and rail are sampled.
const FRAME_BYTES: usize = (210 * 21 + 143 * 80) * 3;

fn lighting_reference() -> Result<Vec<u8>> {
  let data = include_bytes!("../../../_analysis/fixtures/agent-light-original.rgb.gz");
  let mut pixels = Vec::new();
  flate2::read::GzDecoder::new(&data[..]).read_to_end(&mut pixels)?;
  ensure!(pixels.len() == 80 * FRAME_BYTES, "Unexpected lighting reference size");
  Ok(pixels)
}

fn lighting_error(image: &RgbaImage, reference: &[u8]) -> [f32; 2] {
  let mut cursor = 0;
  [(310, 2, 1150, 44, 4, 2), (3, 517, 288, 756, 2, 3)].map(|(left, top, right, bottom, dx, dy)| {
    let mut sum = 0u32;
    let start = cursor;
    for y in (top..bottom).step_by(dy) {
      for x in (left..right).step_by(dx) {
        for component in &sample(image, x, y)[..3] {
          sum += u32::from(component.abs_diff(reference[cursor]));
          cursor += 1;
        }
      }
    }
    sum as f32 / (cursor - start) as f32
  })
}

fn landscape_visible(img: &RgbaImage, x: u32, y: u32) -> bool {
  let [red, _, blue, _] = sample(img, x, y);
  red > 200 && red.saturating_sub(blue) > 60
}

fn check_command_rows(img: &RgbaImage) -> Result<()> {
  // Each 22px heading has a 5px gap. Hard newlines used to paint across those gaps.
  let ink = |y| (500..1100).any(|x| sample(img, x, y)[1] < 210);
  for y in [227, 254, 281] {
    ensure!((y - 5..y + 6).any(ink), "Missing command at y={y}");
    ensure!(!(y + 11..y + 17).any(ink), "Command text overlaps the gap below y={y}");
  }
  Ok(())
}

fn check_update_icons(img: &RgbaImage) -> Result<()> {
  // Stay inside each tile. Its outline and the adjacent label must not mask a missing glyph.
  for (name, cy) in [("desktop", 335), ("Codex", 397), ("Kimi", 459), ("Claude", 521)] {
    let (mut lo, mut hi) = (u8::MAX, 0);
    for y in cy - 9..=cy + 9 {
      for x in 437..=455 {
        let [r, g, b, _] = sample(img, x, y);
        let value = ((u16::from(r) + u16::from(g) + u16::from(b)) / 3) as u8;
        lo = lo.min(value);
        hi = hi.max(value);
      }
    }
    ensure!(hi - lo > 44, "Missing {name} update icon");
  }
  Ok(())
}

// Sample the two illuminated backgrounds away from text, icons, and the composer.
fn difference(a: &RgbaImage, b: &RgbaImage) -> [f32; 2] {
  [(310, 2, 1150, 44), (4, 525, 278, 752)].map(|(x0, y0, x1, y1)| {
    let mut sum = 0;
    let mut count = 0;
    for y in (y0..y1).step_by(4) {
      for x in (x0..x1).step_by(4) {
        for (p, q) in sample(a, x, y).into_iter().zip(sample(b, x, y)).take(3) {
          sum += u32::from(p.abs_diff(q));
          count += 1;
        }
      }
    }
    sum as f32 / count as f32
  })
}

async fn run(view: Entity<Desktop>, cx: &mut AsyncWindowContext) -> Result<()> {
  let fixture = std::env::var("COMMUNITY_FIXTURE")?;
  let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../.cache/native/visual");
  let mut scene = Scene { view, path, cx };
  scene.cx.update(|window, _| window.resize(size(px(1280.), px(820.))))?;
  scene
    .until("app ready", |app| app.ready() && app.state["modelsByRuntime"]["kimi"][0]["model"].is_string())
    .await?;
  scene.redraw()?;
  scene.wait(300).await;
  let viewport = scene.cx.update(|window, _| window.viewport_size())?;
  ensure!(viewport == size(px(1280.), px(820.)), "Unexpected viewport {viewport:?}");
  match fixture.as_str() {
    "chrome" => {
      scene.cx.update(|window, cx| {
        scene.view.update(cx, |app, cx| app.open_panel("context", window, cx));
      })?;
      scene.until("context tab", |app| app.ui()["rightOpen"].flag()).await?;
      scene.redraw()?;
      scene.wait(450).await;
      scene.capture("window-chrome")?;
      crate::shell::check_window_chrome(scene.cx, true).await
    }
    "gallery" => scene.gallery().await,
    "cli" | "cli-dark" => scene.cli(fixture.ends_with("-dark")).await,
    "handoff" => scene.handoff().await,
    "updates" | "updates-dark" => scene.updates(fixture.ends_with("-dark")).await,
    "archive" => scene.settings("archived").await,
    "lighting" | "lighting-dark" => scene.motion(fixture.ends_with("-dark")).await,
    "markdown" => scene.capture("markdown"),
    "activity" => scene.activity().await,
    _ => bail!("Unsupported visual scenario"),
  }
}
