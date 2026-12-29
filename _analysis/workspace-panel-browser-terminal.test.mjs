import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  bindingFor as macBindingFor,
} from "../modules/shortcuts/implementations/command-key/index.mjs";
import {
  bindingFor as winBindingFor,
} from "../modules/shortcuts/implementations/control-key/index.mjs";
import * as posixTerminal from "../modules/terminal/implementations/posix-login-shell/index.mjs";
import * as powershellTerminal from "../modules/terminal/implementations/powershell/index.mjs";

test("browser navigation is delegated to a system webview with native history", () => {
  const source = readFileSync(new URL("../modules/workspace-panels/native/browser.rs", import.meta.url), "utf8");
  assert.ok(source.includes('url::Url::parse("https://www.google.com/search")'));
  assert.ok(source.includes("can_go_back()") && source.includes("can_go_forward()"));
  assert.ok(source.includes("fn allowed("));
  const tabs = readFileSync(new URL("../modules/workspace-panels/native/tabs.rs", import.meta.url), "utf8");
  assert.ok(tabs.includes("fn open_preview_url("));
});

test("terminal requests a PTY and uses a bounded streaming VT100 buffer", () => {
  const terminal = readFileSync(new URL("../modules/terminal/native/mod.rs", import.meta.url), "utf8");
  assert.ok(terminal.includes('"command/exec"'));
  assert.match(terminal, /"tty":\s*true[\s\S]*?"streamStdin":\s*true[\s\S]*?"streamStdoutStderr":\s*true/);
  assert.ok(terminal.includes('STANDARD.decode(event["deltaBase64"].text())'));
  assert.ok(terminal.includes("STANDARD.encode(text.as_bytes())"));
  assert.ok(terminal.includes("vt100::Parser::new(nz(12), nz(90), 5000)"));
});

test("terminal and browser labels stay target-selected instead of renderer sniffed", () => {
  assert.deepEqual(posixTerminal.interactiveCommand, ["zsh", "-il"]);
  assert.equal(posixTerminal.shellLabel, "Shell");
  assert.deepEqual(powershellTerminal.interactiveCommand, [
    "powershell.exe",
    "-NoLogo",
    "-NoProfile",
    "-NoExit",
  ]);
  assert.equal(powershellTerminal.shellLabel, "PowerShell");
  assert.equal(macBindingFor("focusBrowserAddress"), "⌘L");
  assert.equal(winBindingFor("focusBrowserAddress"), "Ctrl+L");
  assert.equal(macBindingFor("openBrowserTab"), "⌘T");
  assert.equal(winBindingFor("openBrowserTab"), "Ctrl+T");
});
