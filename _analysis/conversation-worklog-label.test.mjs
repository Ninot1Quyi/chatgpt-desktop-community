import assert from "node:assert/strict";
import test from "node:test";
import { rust, turnView } from "./native-test.mjs";

test("worklog groups use the tool source and keep per-call details", () => {
  const first = { type: "mcpToolCall", server: "file_search", tool: "query" };
  const grouped = turnView([first, { ...first, tool: "status" }]).items[0];
  assert.equal(grouped.label, "Used File Search");
  assert.equal(grouped.entries.length, 2);
  const mixed = turnView([first, { ...first, server: "other" }]).items[0];
  assert.equal(mixed.label, "Used tools");
});

test("namespaced dynamic tools do not impersonate native shell actions", () => {
  const row = turnView([{ type: "dynamicToolCall", namespace: "external", tool: "exec_command", arguments: { cmd: "pwd" } }]).items[0];
  assert.ok(!row.label.includes("Ran command"));
  assert.equal(row.icon, "IconMcpSource");
});

test("collapsed work activity headers use the regular text color", () => {
  const source = rust("modules/conversations/native/activity.rs");
  assert.match(source, /let label_row = row\(\)[\s\S]*?text_color\(c.fg\)/);
});
