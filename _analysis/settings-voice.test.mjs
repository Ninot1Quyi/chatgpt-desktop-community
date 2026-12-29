import assert from "node:assert/strict";
import test from "node:test";
import { rust } from "./native-test.mjs";

const section = rust("modules/settings/native/mod.rs");
const audio = rust("modules/conversations/native/voice.rs");

test("voice settings enumerate the native input devices, including a system default", () => {
  assert.ok(section.includes("Voice::microphones()"));
  assert.ok(section.includes('["voice.microphone", "default"]'));
  assert.ok(section.includes('["voice.microphone", id]'));
  assert.ok(audio.includes("host.input_devices()"));
});

test("voice settings use the realtime server catalog and a fallback", () => {
  assert.ok(section.includes('self.rpc("thread/realtime/listVoices"'));
  assert.ok(section.includes('["voice.gptLive.voice", id]'));
  assert.ok(audio.includes('["v2", "v1"]'));
  assert.ok(audio.includes("VOICES.to_vec()"));
});
