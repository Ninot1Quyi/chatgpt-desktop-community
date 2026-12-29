import assert from "node:assert/strict";
import test from "node:test";
import { rust } from "./native-test.mjs";

test("Codex app-server requests respect the host system proxy", () => {
  const source = rust("modules/agent-runtimes/native/mod.rs");
  const args = source.match(/pub fn codex\([\s\S]*?\.args\(\[([\s\S]*?)\]\)/)?.[1];
  assert.ok(args);
  const argv = JSON.parse("[" + args.trim().replace(/,$/, "") + "]");
  const proxy = argv.indexOf("features.respect_system_proxy=true");
  assert.ok(proxy > 0 && argv[proxy - 1] === "-c");
  assert.ok(proxy < argv.indexOf("app-server"));
});
