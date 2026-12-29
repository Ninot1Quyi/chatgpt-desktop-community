import assert from "node:assert/strict";
import test from "node:test";
import { rust, turnView } from "./native-test.mjs";

test("completed historical turns keep the final answer and semantic dividers", () => {
  const items = [
    { type: "userMessage", content: [{ type: "text", text: "run" }] },
    { type: "agentMessage", text: "checking" },
    { type: "mcpToolCall", tool: "check" },
    { type: "contextCompaction" },
    { type: "agentMessage", text: "done" },
  ];
  const old = turnView(items, { latest: false });
  assert.deepEqual(old.items.map((item) => item.type), ["userMessage", "contextCompaction", "agentMessage"]);
  assert.equal(old.items.at(-1).text, "done");
  assert.equal(turnView(items).items.length, 5);
  assert.equal(items.length, 5);
});

test("generic tools remain inspectable with their input and output", () => {
  const row = turnView([{ type: "mcpToolCall", tool: "query", server: "db",
    arguments: { key: "projects" }, result: { content: "found" } }]).items[0];
  assert.match(row.label, /db.*query/);
  assert.match(row.command, /projects/);
  assert.equal(row.output, "found");
});

test("context compaction is gated by the active Codex ID and shows its lifecycle", () => {
  const commands = rust("modules/conversations/native/suggestions.rs");
  assert.match(commands, /busy \|\| s\["codexThread"\]\.is_null\(\)/);
  assert.ok(commands.includes('"thread/compact/start"'));
  for (const streaming of [true, false]) {
    assert.equal(turnView([{ type: "contextCompaction", status: "inProgress" }], { streaming }).items[0].live, streaming);
  }
});
