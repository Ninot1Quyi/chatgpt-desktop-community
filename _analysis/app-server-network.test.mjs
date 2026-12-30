import assert from "node:assert/strict";
import test from "node:test";
import { rust } from "./native-test.mjs";

test("native downloads retain system proxy discovery when reqwest defaults are disabled", () => {
  const config = rust("main/native/Cargo.toml").match(/^reqwest\s*=\s*\{([^}]*)\}/m)?.[1];
  assert.ok(config);
  if (/default-features\s*=\s*false/.test(config)) {
    assert.match(config, /\bfeatures\s*=\s*\[[^\]]*"system-proxy"/);
  }
});

test("Codex app-server requests respect the host system proxy", () => {
  const source = rust("modules/agent-runtimes/native/mod.rs");
  const args = source.match(/pub fn codex\([\s\S]*?\.args\(\[([\s\S]*?)\]\)/)?.[1];
  assert.ok(args);
  const argv = JSON.parse("[" + args.trim().replace(/,$/, "") + "]");
  const proxy = argv.indexOf("features.respect_system_proxy=true");
  assert.ok(proxy > 0 && argv[proxy - 1] === "-c");
  assert.ok(proxy < argv.indexOf("app-server"));
});
