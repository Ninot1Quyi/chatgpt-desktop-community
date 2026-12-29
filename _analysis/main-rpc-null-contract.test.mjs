import assert from "node:assert/strict";
import test from "node:test";
import { buildSync } from "esbuild";
import { runInNewContext } from "node:vm";
import { rendererAliases, resolveTarget } from "../build/targets.mjs";
import { rust } from "./native-test.mjs";

const { outputFiles } = buildSync({
  stdin: { contents: `
    import "./main/native/logic/bridge.mjs";
    export { receive } from "./main/native/logic/transport.mjs";
    export { rpc } from "./renderer/src/api.js";
    export { createUsage } from "@modules/projects-navigation/native-usage";
  `, resolveDir: process.cwd() },
  alias: rendererAliases(resolveTarget("win32-x64")),
  bundle: true, write: false, format: "cjs",
});

test("the native transport distinguishes explicit null, omitted params and empty objects", async () => {
  const module = { exports: {} };
  const sent = [];
  runInNewContext(outputFiles[0].text, {
    module,
    nativeSend: (text) => sent.push(JSON.parse(text)),
    nativePrefs: () => "{}",
    nativeConfirm: () => false,
    nativeUUID: () => "test",
  });
  const { rpc, receive, createUsage } = module.exports;
  const usage = createUsage({ getState: () => ({ account: { id: "local" } }) }, { rpc });
  const calls = [usage.refresh(), rpc("test/omitted"), rpc("test/empty", {})];
  const messages = sent.filter((message) => message.channel === "rpc:request");
  assert.deepEqual(messages.map((message) => message.args[0]), [
    { method: "account/rateLimits/read", params: null },
    { method: "test/omitted" },
    { method: "test/empty", params: {} },
  ]);
  for (const { id } of messages) receive({ id, data: { result: {} } });
  await Promise.all(calls);
  const source = rust("main/native/src/host.rs");
  assert.match(source, /if arg\.get\("params"\)\.is_some\(\)\s*\{\s*request\["params"\] = params/);
  assert.match(source, /"account\/logout","params":null/);
});
