import assert from "node:assert/strict";
import test from "node:test";
import { rust } from "./native-test.mjs";

const markdown = rust("modules/conversations/native/markdown.rs");
const viewer = rust("modules/conversations/native/viewer.rs");
const chat = rust("modules/conversations/native/activity.rs");

test("image preview uses the native local-file allowlist or a bounded image payload", () => {
  assert.ok(markdown.includes("codex-file://local/"));
  assert.ok(markdown.includes("image_path(value).map(Into::into)"));
  assert.ok(markdown.includes("raw.len() > 40 * 1024 * 1024"));
  assert.match(viewer, /image_source\(value\)\?/);
});

test("chat images open a zoomable preview and reveal a file only for an actual path", () => {
  assert.ok(chat.includes('command("preview-image"'));
  assert.ok(viewer.includes('command("preview-zoom", json!("in"))'));
  assert.ok(viewer.includes('command("preview-zoom", json!("out"))'));
  assert.match(viewer, /when_some\(preview.path.clone\(\)[\s\S]*?"showItemInFolder"/);
});

test("generated images keep reveal-in-file-manager separate from preview", () => {
  assert.ok(chat.includes('"imageGeneration"'));
  assert.ok(chat.includes('["showItemInFolder", src]'));
});
