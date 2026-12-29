import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  emptyPanelActionOrder,
  PANEL_ACTION_COMMANDS,
  PANEL_ACTION_ORDER,
  panelActionAvailable,
} from "../modules/workspace-panels/renderer/panel-actions.mjs";
import {
  bindingFor as macBindingFor,
  matchAccel as macMatchAccel,
} from "../modules/shortcuts/implementations/command-key/index.mjs";
import {
  bindingFor as winBindingFor,
  matchAccel as winMatchAccel,
} from "../modules/shortcuts/implementations/control-key/index.mjs";

const read = (relativePath) => readFileSync(
  new URL(`../${relativePath}`, import.meta.url),
  "utf8",
).replace(/\r\n/g, "\n");

test("right-panel actions keep the reference order and platform labels", () => {
  assert.deepEqual(PANEL_ACTION_ORDER, [
    "review",
    "terminal",
    "browser",
    "files",
    "sidechat",
  ]);
  assert.deepEqual(
    PANEL_ACTION_ORDER.map((kind) => {
      const command = PANEL_ACTION_COMMANDS[kind];
      return command ? macBindingFor(command) : null;
    }),
    ["⌃⇧G", null, "⌘T", "⌘P", "⌥⌘S"],
  );
  assert.deepEqual(
    PANEL_ACTION_ORDER.map((kind) => {
      const command = PANEL_ACTION_COMMANDS[kind];
      return command ? winBindingFor(command) : null;
    }),
    ["Ctrl+Shift+G", null, "Ctrl+T", "Ctrl+P", "Ctrl+Alt+S"],
  );
});

test("right-panel empty actions follow product and thread context", () => {
  assert.deepEqual(
    emptyPanelActionOrder({ mode: "codex", hasGit: true }),
    ["review", "terminal", "browser", "files"],
  );
  assert.deepEqual(
    emptyPanelActionOrder({ mode: "codex", hasGit: true, hasActiveThread: true }),
    ["review", "terminal", "browser", "files", "sidechat"],
  );
  assert.deepEqual(
    emptyPanelActionOrder({ mode: "codex", hasActiveThread: true }),
    ["terminal", "browser", "files", "sidechat"],
  );
  assert.deepEqual(
    emptyPanelActionOrder({ mode: "codex", runtime: "kimi", hasActiveThread: true }),
    ["review", "terminal", "browser", "files", "sidechat"],
  );
  assert.equal(panelActionAvailable("review", { runtime: "kimi" }), true);
  assert.equal(panelActionAvailable("review", { runtime: "claude" }), false);
  assert.equal(panelActionAvailable("review", { runtime: "claude", hasGit: true }), true);
  assert.deepEqual(
    emptyPanelActionOrder({ mode: "chatgpt", hasGit: true, hasActiveThread: true }),
    ["sidechat", "browser", "terminal"],
  );
});

test("dark center and right-panel surfaces keep the measured reference colors", () => {
  const theme = readFileSync(new URL("../renderer/src/theme.css", import.meta.url), "utf8");
  assert.match(theme, /\.dark\s*\{[\s\S]*?--surface:\s*#111111;/);
  assert.match(theme, /\.dark\s*\{[\s\S]*?--surface-under:\s*#0e0e0e;/);
  assert.match(theme, /\.dark\s*\{[\s\S]*?--panel-action-bg:\s*rgb\(252 252 252 \/ 0\.03\);/);
  assert.match(theme, /\.dark\s*\{[\s\S]*?--panel-action-hover-bg:\s*rgb\(252 252 252 \/ 0\.08\);/);
  assert.match(theme, /\.dark\s*\{[\s\S]*?--keybinding-bg:\s*rgb\(252 252 252 \/ 0\.065\);/);
});

test("only empty tab-strip space is used for dragging the window", () => {
  const tabs = read("modules/workspace-panels/native/tabs.rs");
  const header = read("modules/workspace-panels/native/mod.rs");
  assert.ok(tabs.includes("strip.child(crate::layout::drag_surface())"));
  assert.ok(tabs.includes("tabs.reorder(from, id)"));
  assert.ok(header.includes('self.tool("add-tab"'));
  assert.ok(header.includes('"resize-panel"'));
  for (const host of ["macos-native", "windows-frameless"]) {
    assert.ok(read("modules/desktop-shell/implementations/" + host + "/chrome.rs").includes("pub fn draggable("));
  }
});

test("right-panel shortcuts match native modifiers on both platforms", () => {
  assert.equal(macMatchAccel({ key: "t", code: "KeyT", metaKey: true }, "⌘T"), true);
  assert.equal(macMatchAccel({ key: "p", code: "KeyP", metaKey: true }, "⌘P"), true);
  assert.equal(
    macMatchAccel({ key: "s", code: "KeyS", metaKey: true, altKey: true }, "⌥⌘S"),
    true,
  );
  assert.equal(
    macMatchAccel({ key: "g", code: "KeyG", ctrlKey: true, shiftKey: true }, "⌃⇧G"),
    true,
  );

  assert.equal(winMatchAccel({ key: "t", code: "KeyT", ctrlKey: true }, "Ctrl+T"), true);
  assert.equal(winMatchAccel({ key: "p", code: "KeyP", ctrlKey: true }, "Ctrl+P"), true);
  assert.equal(
    winMatchAccel({ key: "s", code: "KeyS", ctrlKey: true, altKey: true }, "Ctrl+Alt+S"),
    true,
  );
  assert.equal(
    winMatchAccel({ key: "g", code: "KeyG", ctrlKey: true, shiftKey: true }, "Ctrl+Shift+G"),
    true,
  );
});
