import test from "node:test";
import assert from "node:assert/strict";
import { groupTurnActivity, latestThought } from "./turn-activity.mjs";

const live = { showReasoning: true, streaming: true };
const question = { type: "userMessage", id: "prompt" };
const thought = (id) => ({ type: "reasoning", id, content: [id] });
const read = { type: "dynamicToolCall", kind: "read", id: "read" };
const shell = { type: "commandExecution", id: "shell" };

test("new thoughts replace the original thought while tools accumulate in order", () => {
  const first = thought("first");
  const second = thought("second");
  const items = Object.freeze([question, first, read, second, shell]);
  const { segments, active } = groupTurnActivity(items, live);
  assert.equal(segments.length, 3);
  assert.equal(segments[1].item, second);
  assert.equal(segments[1].index, 1);
  assert.equal(active, segments[2]);
  assert.deepEqual(segments[2].items, [read, shell]);
  assert.equal(latestThought(items), second);
  assert.equal(items[1], first);
});

test("a new thought keeps the earlier command group and reactivates the same row", () => {
  const first = thought("first");
  const last = thought("last");
  const before = groupTurnActivity([question, first, read, shell], live);
  const after = groupTurnActivity([question, first, read, shell, last], live);
  assert.equal(after.active.item, last);
  assert.equal(after.active.index, before.segments[1].index);
  assert.deepEqual(after.segments[2], before.segments[2]);
  const late = groupTurnActivity([question, read, first, shell], live);
  assert.equal(late.segments[1].item, first);
  assert.deepEqual(late.segments[2].items, [read, shell]);
});

test("saved history shows one thought, respects opt-in, and keeps commentary in place", () => {
  const message = { type: "agentMessage", text: "Checking files" };
  const second = thought("second");
  const items = [question, thought("first"), read, message, second, shell, { type: "reasoning", content: [] }];
  const { segments, active } = groupTurnActivity(items, { ...live, streaming: false });
  assert.equal(active, null);
  assert.deepEqual(segments.map((row) => row.item || row.items), [question, second, [read], message, [shell]]);
  const hidden = groupTurnActivity(items, { ...live, showReasoning: false });
  assert.deepEqual(hidden.segments.map((row) => row.item || row.items), [question, [read], message, [shell]]);
  assert.equal(latestThought([question, read]), undefined);
});

test("the same work items merge when thoughts are hidden or replaced", () => {
  const items = [thought("first"), read, thought("second"), shell];
  const { segments, active } = groupTurnActivity(items, { streaming: true, showReasoning: false });
  assert.equal(segments.length, 1);
  assert.deepEqual(active.items, [read, shell]);
});
