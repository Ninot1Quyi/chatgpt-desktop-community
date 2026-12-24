import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { groupTurnActivity } from "../modules/conversations/renderer/turn-activity.mjs";

const source = fs.readFileSync(
  new URL("../modules/conversations/renderer/Conversation.jsx", import.meta.url),
  "utf8",
);

test("subagent activity is rendered as interactive agent chips", () => {
  assert.match(source, /data-testid="subagent-activity-inline-group"/);
  assert.match(source, /onClick=\{\(\) => item\.agentThreadId && openThread\(item\.agentThreadId\)\}/);
  assert.match(source, /agents\.slice\(0, 3\)/);
});

test("subagent state changes split activity groups instead of becoming generic tool counts", () => {
  const read = { type: "dynamicToolCall", kind: "read" };
  const spawn = { type: "subAgentActivity", kind: "spawned", id: "a" };
  const another = { ...spawn, id: "b" };
  const wait = { type: "subAgentActivity", kind: "waiting" };
  const command = { type: "commandExecution" };
  const { segments } = groupTurnActivity([read, spawn, another, wait, command], { streaming: true });
  assert.deepEqual(segments.map((row) => row.items), [[read], [spawn, another], [wait], [command]]);
  assert.match(source, /items\.every\(\(item\) => item\.type === "subAgentActivity"\)/);
});
