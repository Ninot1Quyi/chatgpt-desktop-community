//! Native input and playback for the app-server's ephemeral GPT Live thread.
//! Device handles are owned by this window; closing or cancelling drops both.
use super::*;
use anyhow::{Context as _, Result, bail};
use base64::{Engine, engine::general_purpose::STANDARD};
use cpal::{
  Device, FromSample, Sample, SampleFormat, SizedSample, Stream, StreamConfig,
  traits::{DeviceTrait, HostTrait, StreamTrait},
};
use std::{
  collections::VecDeque,
  sync::{Arc, Mutex},
  time::Duration,
};

const RATE: u32 = 24000;
const FRAMES: usize = 4096;
const VOICES: [&str; 9] =
  ["alloy", "ash", "ballad", "coral", "echo", "marin", "sage", "shimmer", "verse"];
fn voice_choice<'a>(preferred: &str, voices: &Value, available: &[&'a str]) -> &'a str {
  let decoded = serde_json::from_str::<String>(preferred).ok();
  let preference = decoded.as_deref().unwrap_or(preferred);
  [preference, voices["defaultV2"].text(), voices["defaultV1"].text(), "marin"]
    .into_iter()
    .find_map(|id| available.iter().copied().find(|value| *value == id))
    .or_else(|| available.first().copied())
    .unwrap_or("marin")
}

type Queue = Arc<Mutex<VecDeque<f32>>>;
enum AudioEvent {
  Audio(Vec<u8>),
  Error(String),
}
type Output = async_channel::Sender<AudioEvent>;

struct Resampler {
  from: u32,
  to: u32,
  phase: u32,
  previous: f32,
}
impl Resampler {
  fn new(from: u32, to: u32) -> Self {
    Self { from, to, phase: 0, previous: 0. }
  }
  fn push(&mut self, sample: f32, mut emit: impl FnMut(f32)) {
    self.phase += self.to;
    while self.phase >= self.from {
      self.phase -= self.from;
      let fraction = 1. - (self.phase as f32 / self.to as f32);
      emit(self.previous + (sample - self.previous) * fraction);
    }
    self.previous = sample;
  }
}

fn input<T: SizedSample>(device: &Device, config: &StreamConfig, events: Output) -> Result<Stream>
where
  f32: FromSample<T>,
{
  let failure = events.clone();
  let channels = config.channels as usize;
  let mut resample = Resampler::new(config.sample_rate.0, RATE);
  let mut block = Vec::with_capacity(FRAMES * 2);
  Ok(device.build_input_stream(
    config,
    move |samples: &[T], _| {
      for frame in samples.chunks_exact(channels) {
        let mono = frame.iter().map(|v| f32::from_sample(*v)).sum::<f32>() / channels as f32;
        resample.push(mono, |v| {
          let n = (v * 32767.).round().clamp(-32768., 32767.) as i16;
          block.extend(n.to_le_bytes());
          if block.len() == FRAMES * 2 {
            let filled = std::mem::replace(&mut block, Vec::with_capacity(FRAMES * 2));
            let _ = events.try_send(AudioEvent::Audio(filled));
          }
        });
      }
    },
    move |e| {
      let _ = failure.try_send(AudioEvent::Error(e.to_string()));
    },
    None,
  )?)
}
fn output<T: SizedSample + FromSample<f32>>(
  device: &Device,
  config: &StreamConfig,
  queue: Queue,
  events: Output,
) -> Result<Stream> {
  let channels = config.channels as usize;
  Ok(device.build_output_stream(
    config,
    move |buffer: &mut [T], _| {
      let mut data = queue.try_lock().ok();
      for frame in buffer.chunks_exact_mut(channels) {
        let v = data.as_mut().and_then(|q| q.pop_front()).unwrap_or_default();
        frame.fill(T::from_sample(v));
      }
    },
    move |e| {
      let _ = events.try_send(AudioEvent::Error(e.to_string()));
    },
    None,
  )?)
}

struct Streams {
  _input: Stream,
  _output: Stream,
  queue: Queue,
  playback_rate: u32,
  resample: Resampler,
}

impl Streams {
  fn open(microphone: &str, events: Output) -> Result<Self> {
    let host = cpal::default_host();
    let mic = if microphone == "default" {
      host.default_input_device()
    } else {
      host.input_devices()?.find(|d| d.name().is_ok_and(|name| name == microphone))
    }
    .context("No matching microphone")?;
    let speaker = host.default_output_device().context("No audio output device")?;
    let config = mic.default_input_config()?;
    let recording = match config.sample_format() {
      SampleFormat::F32 => input::<f32>(&mic, &config.config(), events.clone()),
      SampleFormat::I16 => input::<i16>(&mic, &config.config(), events.clone()),
      SampleFormat::I32 => input::<i32>(&mic, &config.config(), events.clone()),
      SampleFormat::U16 => input::<u16>(&mic, &config.config(), events.clone()),
      SampleFormat::F64 => input::<f64>(&mic, &config.config(), events.clone()),
      _ => bail!("Unsupported microphone format"),
    }?;
    let config = speaker.default_output_config()?;
    let rate = config.sample_rate().0;
    let queue = Queue::default();
    let playback = match config.sample_format() {
      SampleFormat::F32 => output::<f32>(&speaker, &config.config(), queue.clone(), events),
      SampleFormat::I16 => output::<i16>(&speaker, &config.config(), queue.clone(), events),
      SampleFormat::I32 => output::<i32>(&speaker, &config.config(), queue.clone(), events),
      SampleFormat::U16 => output::<u16>(&speaker, &config.config(), queue.clone(), events),
      SampleFormat::F64 => output::<f64>(&speaker, &config.config(), queue.clone(), events),
      _ => bail!("Unsupported speaker format"),
    }?;
    playback.play()?;
    recording.play()?;
    Ok(Self {
      _input: recording,
      _output: playback,
      queue,
      playback_rate: rate,
      resample: Resampler::new(RATE, rate),
    })
  }
  fn play(&mut self, p: &Value) {
    let chunk = &p["audio"];
    let Some(raw) = chunk["data"]
      .as_str()
      .or_else(|| p["audioBase64"].as_str())
      .or_else(|| p["delta"].as_str())
      .or_else(|| chunk.as_str())
    else {
      return;
    };
    if raw.len() > 4 * 1024 * 1024 {
      return;
    }
    let Ok(bytes) = STANDARD.decode(raw) else {
      return;
    };
    let channels = chunk["numChannels"].as_u64().unwrap_or(1).clamp(1, 16) as usize;
    let rate = chunk["sampleRate"].as_u64().unwrap_or(RATE as u64).clamp(8000, 192000) as u32;
    if rate != self.resample.from {
      self.resample = Resampler::new(rate, self.playback_rate);
    }
    let mut samples = Vec::new();
    for frame in bytes.chunks_exact(channels * 2) {
      let mono =
        frame.as_chunks::<2>().0.iter().map(|v| i16::from_le_bytes(*v) as f32 / 32768.).sum::<f32>()
          / channels as f32;
      self.resample.push(mono, |v| samples.push(v));
    }
    if let Ok(mut queue) = self.queue.lock() {
      let limit = self.playback_rate as usize * 30;
      let remaining = limit.saturating_sub(queue.len());
      queue.extend(samples.into_iter().take(remaining));
    }
  }
}

#[derive(Default)]
pub struct Voice {
  pub devices: Vec<String>,
  pub running: bool,
  sequence: u64,
  id: Option<String>,
  streams: Option<Streams>,
  responded: bool,
}
impl Voice {
  pub fn microphones() -> Vec<String> {
    cpal::default_host()
      .input_devices()
      .map(|devices| devices.filter_map(|d| d.name().ok()).collect())
      .unwrap_or_default()
  }
  pub fn label(id: &str) -> String {
    let mut it = id.chars();
    it.next().map_or_else(String::new, |c| format!("{}{}", c.to_uppercase(), it.as_str()))
  }
}
impl Desktop {
  pub fn available_voices(&self) -> Vec<&str> {
    for ver in ["v2", "v1"] {
      let ids =
        self.data("voices")["voices"][ver].list().iter().filter_map(Value::as_str).collect::<Vec<_>>();
      if !ids.is_empty() {
        return ids;
      }
    }
    VOICES.to_vec()
  }
  pub fn selected_voice(&self) -> &str {
    let preferred = self.state["preferences"]["voice.gptLive.voice"].text();
    let available = self.available_voices();
    let voices = &self.data("voices")["voices"];
    voice_choice(preferred, voices, &available)
  }
  pub fn microphone_name(&self) -> &str {
    self.state["preferences"]["voice.microphone"].as_str().filter(|s| !s.is_empty()).unwrap_or("default")
  }
  pub fn toggle_voice(&mut self) {
    if self.voice.running {
      self.stop_voice();
      return;
    }
    self.voice.sequence += 1;
    self.voice.running = true;
    self.voice.responded = false;
    self.client.call("voiceThread", json!([]), &format!("voice:thread:{}", self.voice.sequence));
  }
  pub fn stop_voice(&mut self) {
    self.voice.sequence += 1;
    self.voice.streams = None;
    self.voice.running = false;
    if let Some(id) = self.voice.id.take() {
      self.act("stopVoice", json!([id]));
    }
  }
  pub fn realtime(&mut self, event: &Value) {
    let params = &event["params"];
    if self.voice.id.as_ref().is_none_or(|id| params["threadId"] != *id) {
      return;
    }
    if matches!(event["method"].text(), "thread/realtime/closed" | "thread/realtime/error") {
      self.stop_voice();
      if let Some(msg) = params["message"].as_str() {
        self.notice = msg.to_owned();
      }
      return;
    }
    self.voice.responded = true;
    if let Some(streams) = &mut self.voice.streams {
      streams.play(params);
    }
  }
  pub fn voice_reply(&mut self, key: &str, message: &Value, win: &mut Window, cx: &mut Cx) {
    let seq = self.voice.sequence;
    if !self.voice.running || key.rsplit(':').next().and_then(|s| s.parse::<u64>().ok()) != Some(seq) {
      if key.starts_with("voice:thread:") && message["value"].is_string() {
        self.act("stopVoice", json!([message["value"]]));
      }
      return;
    }
    if let Some(error) = message["error"].as_str() {
      self.stop_voice();
      self.notice = format!("{} {error}", self.tr("Voice failed.", "语音启动失败。"));
      return;
    }
    if key.starts_with("voice:thread:") {
      self.voice.id = message["value"].as_str().map(str::to_owned);
      self.rpc(
        "thread/realtime/start",
        json!({"threadId":self.voice.id,"outputModality":"audio","voice":self.selected_voice()}),
        &format!("voice:start:{seq}"),
      );
      return;
    }
    if !key.starts_with("voice:start:") {
      return;
    }
    let (tx, rx) = async_channel::bounded(16);
    match Streams::open(self.microphone_name(), tx) {
      Err(e) => {
        self.stop_voice();
        self.notice = e.to_string();
        return;
      }
      Ok(streams) => self.voice.streams = Some(streams),
    }
    cx.spawn_in(win,async move |this,cx| {
      while let Ok(event)=rx.recv().await {
        if !this.update_in(cx,|app,_,cx|{
          if app.voice.sequence!=seq {return false;}
          match event {
            AudioEvent::Audio(pcm)=>{
              let params=json!({"threadId":app.voice.id,"audio":{"sampleRate":RATE,"numChannels":1,"samplesPerChannel":pcm.len()/2,"data":STANDARD.encode(pcm)}});
              app.rpc("thread/realtime/appendAudio",params,&format!("voice:append:{seq}"));
              true
            }
            AudioEvent::Error(message)=>{app.stop_voice();app.notice=message;cx.notify();false}
          }
        }).unwrap_or(false){break;}
      }
    }).detach();
    cx.spawn_in(win, async move |this, cx| {
      cx.background_executor().timer(Duration::from_secs(6)).await;
      let _ = this.update_in(cx, |app, _, cx| {
        if app.voice.sequence == seq && !app.voice.responded {
          app.stop_voice();
          app.notice =
            app.tr("Voice isn't available with the current sign-in.", "当前登录方式无法使用实时语音。");
          cx.notify();
        }
      });
    })
    .detach();
  }
}

#[cfg(test)]
mod tests {
  use super::{Resampler, VOICES, voice_choice};
  use serde_json::json;

  #[test]
  fn voice_preferences_accept_legacy_values_and_only_choose_available_voices() {
    let empty = json!({});
    for value in ["verse", r#""verse""#] {
      assert_eq!(voice_choice(value, &empty, &VOICES), "verse");
    }
    for value in ["not-a-voice", "", "null"] {
      assert_eq!(voice_choice(value, &empty, &VOICES), "marin");
    }
    let server = json!({"defaultV2":"new", "defaultV1":"ash"});
    assert_eq!(voice_choice("verse", &server, &["ash", "new"]), "new");
    assert_eq!(voice_choice("", &server, &["ash"]), "ash");
    assert_eq!(voice_choice("", &empty, &[]), "marin");
  }
  #[test]
  fn input_and_playback_keep_the_clock_across_chunks() {
    for (from, to) in [(48000, 24000), (44100, 24000), (24000, 48000)] {
      let mut convert = Resampler::new(from, to);
      let mut count = 0;
      for n in 0..from {
        convert.push(n as f32 / from as f32, |v| {
          assert!((0.0..=1.0).contains(&v));
          count += 1;
        });
      }
      assert_eq!(count, to);
    }
  }
}
