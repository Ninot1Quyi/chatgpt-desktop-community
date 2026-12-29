import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const source = fs.readFileSync(new URL("../native/voice.rs", import.meta.url), "utf8");

test("the native composer uses persisted settings to choose a supported voice", () => {
  assert.ok(source.includes('self.state["preferences"]["voice.gptLive.voice"]'));
  assert.ok(source.includes("voice_choice(preferred, voices, &available)"));
  assert.ok(source.includes('"voice":self.selected_voice()'));
});

test("realtime input uses v2 frames and the selected microphone", () => {
  assert.ok(source.includes('Streams::open(self.microphone_name(), tx)'));
  assert.ok(source.includes('"thread/realtime/appendAudio"'));
  assert.match(source, /"audio":\s*\{\s*"sampleRate":\s*RATE,\s*"numChannels":\s*1,\s*"samplesPerChannel":/);
});

test("realtime output decodes PCM using channel and sample rate metadata", () => {
  assert.ok(source.includes('let chunk = &p["audio"]'));
  assert.ok(source.includes('chunk["numChannels"]'));
  assert.ok(source.includes('chunk["sampleRate"]'));
  assert.ok(source.includes("bytes.chunks_exact(channels * 2)"));
});
