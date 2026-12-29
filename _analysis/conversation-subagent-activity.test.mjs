import assert from "node:assert/strict";
import test from "node:test";
import { rust, turnView } from "./native-test.mjs";

test("subagent events deduplicate by thread and link to the correct conversation", () => {
  const event = { type: "subAgentActivity", kind: "started", agentThreadId: "thread", agentPath: "jobs/check_docs" };
  const row = turnView([event, event]).items[0];
  assert.equal(row.type, "agents");
  assert.deepEqual(row.agents, [{ id: "thread", name: "Check docs" }]);
  assert.ok(rust("modules/conversations/native/activity.rs").includes('run("openThread", json!([agent["id"]]))'));
});

test("subagent state changes split activity groups", () => {
  const event = { type: "subAgentActivity", kind: "started", agentThreadId: "thread" };
  const rows = turnView([event, { ...event, kind: "finished" }, { type: "webSearch", query: "test" }]).items;
  assert.deepEqual(rows.map((row) => row.kind || row.type), ["started", "finished", "work"]);
});
