import assert from "node:assert/strict";
import test from "node:test";
import { shouldShowUpdateEntry, updateLabels } from "./update-entry.mjs";

test("sidebar update entry only appears while an update is pending", () => {
  for (const status of ["available", "downloading", "downloaded", "failed", "installing"]) {
    assert.equal(shouldShowUpdateEntry({ status }), true, status);
  }

  for (const status of [undefined, "idle", "dev", "disabled", "checking", "none", "error"]) {
    assert.equal(shouldShowUpdateEntry(status ? { status } : null), false, status);
  }
});

test("one badge counts the desktop app and pending agents without changing the agent list", () => {
  const agents = [{ label: "Codex" }, { label: "Claude Code" }];
  const desktop = { manualDownload: true, status: "available" };
  assert.deepEqual(updateLabels(desktop, [], "Desktop"), ["Desktop"]);
  assert.deepEqual(updateLabels(desktop, agents, "Desktop"), ["Desktop", "Codex", "Claude Code"]);
  assert.deepEqual(updateLabels({ ...desktop, status: "error" }, agents, "Desktop"), ["Codex", "Claude Code"]);
  assert.deepEqual(updateLabels({ ...desktop, manualDownload: false }, agents, "Desktop"), ["Codex", "Claude Code"]);
  assert.deepEqual(updateLabels(null, [], "Desktop"), []);
});
