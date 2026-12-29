import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  TARGETS,
  nativeAliases,
  nativeDistribution,
  PRODUCT,
  mainAliases,
  rendererAliases,
  targetIds,
} from "../build/targets.mjs";

const require = createRequire(import.meta.url);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const moduleUrl = (relativePath) =>
  pathToFileURL(path.join(repoRoot, relativePath)).href;

function publicKeys(module) {
  return Object.keys(module).filter((key) => key !== "default").sort();
}

test("every supported target resolves every selected module", () => {
  assert.deepEqual(targetIds(), [
    "win32-x64",
    "darwin-arm64",
    "darwin-x64",
    "darwin-universal",
  ]);
  for (const target of Object.values(TARGETS)) {
    for (const entry of Object.values(rendererAliases(target))) {
      assert.ok(fs.existsSync(entry), `${target.id}: missing renderer entry ${entry}`);
    }
    for (const entry of Object.values(mainAliases(target))) {
      assert.ok(fs.existsSync(entry), `${target.id}: missing main entry ${entry}`);
    }
    assert.ok(fs.existsSync(nativeDistribution(target)));
  }
});

test("shortcut implementations expose the same contract and command set", async () => {
  const control = await import(moduleUrl(
    "modules/shortcuts/implementations/control-key/index.mjs",
  ));
  const command = await import(moduleUrl(
    "modules/shortcuts/implementations/command-key/index.mjs",
  ));
  assert.deepEqual(publicKeys(control), publicKeys(command));
  assert.deepEqual(
    control.COMMANDS.map(([id]) => id),
    command.COMMANDS.map(([id]) => id),
  );
  assert.equal(control.matchAccel(
    { ctrlKey: true, altKey: false, shiftKey: false, key: "n" },
    "Ctrl+N",
  ), true);
  assert.equal(command.matchAccel(
    { metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, key: "n" },
    "⌘N",
  ), true);
});

test("terminal implementations expose the same command contract", async () => {
  const powershell = await import(moduleUrl(
    "modules/terminal/implementations/powershell/index.mjs",
  ));
  const posix = await import(moduleUrl(
    "modules/terminal/implementations/posix-login-shell/index.mjs",
  ));
  assert.deepEqual(publicKeys(powershell), publicKeys(posix));
  assert.ok(powershell.oneShotCommand("echo ok").includes("echo ok"));
  assert.ok(posix.oneShotCommand("echo ok").includes("echo ok"));
});

test("host copy implementations expose the same renderer contract", async () => {
  const explorer = await import(moduleUrl(
    "modules/host-copy/implementations/file-explorer/index.mjs",
  ));
  const finder = await import(moduleUrl(
    "modules/host-copy/implementations/finder/index.mjs",
  ));
  assert.deepEqual(publicKeys(explorer), publicKeys(finder));
  assert.equal(
    explorer.formatHomePath(
      String.raw`C:\Users\Test\.codex`,
      String.raw`C:\Users\Test`,
    ),
    String.raw`%USERPROFILE%\.codex`,
  );
  assert.equal(finder.formatHomePath("/Users/test/.codex", "/Users/test"), "~/.codex");
});

test("desktop shells implement the same native lifecycle and system title bars", () => {
  for (const target of Object.values(TARGETS)) {
    const source = fs.readFileSync(nativeAliases(target).shell, "utf8");
    for (const name of ["titlebar", "reveal", "show", "pin", "background_fixture"]) {
      assert.ok(source.includes("pub fn " + name + "("), target.id + " is missing " + name);
    }
    assert.ok(source.includes("appears_transparent: true"));
    assert.equal(source.includes("traffic_light_position: Some("), target.platform === "darwin");
  }
});

test("both hosts isolate development and production profiles and share the product identifier", () => {
  const entry = fs.readFileSync(path.join(repoRoot, "main/native/src/main.rs"), "utf8");
  assert.match(entry, /app_id: Some\(env!\("PRODUCT_ID"\)/);
  assert.match(entry, /root.push\(if cfg!\(debug_assertions\).*?concat!\(env!\("PRODUCT_NAME"\), " Dev"\).*?else.*?env!\("PRODUCT_NAME"\)/s);
  assert.equal(PRODUCT.productName, "ChatGPT Desktop Community");
  assert.equal(PRODUCT.appId, "com.ninot1quyi.chatgpt-desktop-community");
});

test("runtime locator and agent host implementations have matching exports", () => {
  const winLocator = require(
    "../modules/runtime-locator/implementations/win32-executable/index.cjs",
  );
  const posixLocator = require(
    "../modules/runtime-locator/implementations/posix-executable/index.cjs",
  );
  const winAgentHost = require(
    "../modules/agent-runtimes/implementations/win32-cli/host.cjs",
  );
  const posixAgentHost = require(
    "../modules/agent-runtimes/implementations/posix-cli/host.cjs",
  );
  assert.deepEqual(publicKeys(winLocator), publicKeys(posixLocator));
  assert.deepEqual(publicKeys(winAgentHost), publicKeys(posixAgentHost));
});

test("distribution hosts agree on the package contract and the website release names", async () => {
  const windows = await import(pathToFileURL(nativeDistribution(TARGETS["win32-x64"])));
  const macos = await import(pathToFileURL(nativeDistribution(TARGETS["darwin-universal"])));
  assert.deepEqual(publicKeys(windows), publicKeys(macos));
  const expected = {
    "win32-x64": ["Setup-2.4.0-win32-x64.exe", "2.4.0-win32-x64-portable.zip", "latest.yml"],
    "darwin-universal": ["2.4.0-darwin-universal.dmg", "2.4.0-darwin-universal.zip", "latest-mac.yml"],
  };
  for (const target of Object.values(TARGETS)) {
    const implementation = await import(pathToFileURL(nativeDistribution(target)));
    assert.equal(typeof implementation.packageNative, "function");
    const plan = implementation.releaseFiles({ product: PRODUCT, target: TARGETS[target.updateTarget], version: "2.4.0" });
    const [setup, zip, feed] = expected[target.updateTarget];
    assert.equal(plan.installer, "ChatGPT-Desktop-Community-" + setup);
    assert.equal(plan.archive, "ChatGPT-Desktop-Community-" + zip);
    assert.equal(plan.feed, feed);
    assert.ok(plan.checksum.endsWith("-rust.sha256"));
    assert.ok(plan.updates.includes(plan.installer));
  }
});
