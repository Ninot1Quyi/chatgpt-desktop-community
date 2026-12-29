import assert from "node:assert/strict";
import { rust, turnView } from "./native-test.mjs";
import test from "node:test";

const storeSource = rust("renderer/src/store.js");

test("dynamic tool requests fail explicitly with the app-server response shape", () => {
  assert.match(storeSource, /case "item\/tool\/call": \{/);
  assert.match(storeSource, /const contentItems = \[\{ type: "inputText", text: message \}\];/);
  assert.match(storeSource, /type: "dynamicToolCall",[\s\S]*?namespace: params\.namespace \?\? null,[\s\S]*?success: false,[\s\S]*?contentItems,/);
  assert.match(storeSource, /api\.respond\(id, \{ success: false, contentItems \}\);/);
  assert.doesNotMatch(storeSource, /api\.respond\(id, null, "Dynamic tool calls are not supported by this client"\)/);
});

test("MCP progress notifications update the existing live tool item", () => {
  assert.match(storeSource, /case "item\/mcpToolCall\/progress":/);
  assert.match(storeSource, /progressMessage: params\.message,/);
  assert.match(storeSource, /status: it\.status \|\| "inProgress",/);
});

test("dynamic tool rows expose namespace, protocol input, text output and failure", () => {
  const item = { type: "dynamicToolCall", namespace: "workspace", tool: "build", success: false,
    arguments: { target: "all" }, contentItems: [{ type: "inputText", text: "failed" }] };
  const row = turnView([item]).items[0];
  assert.ok(row.failed);
  assert.match(row.label, /workspace.*build/);
  assert.match(row.command, /all/);
  assert.equal(row.output, "failed");
  const running = { ...item, status: "inProgress", progressMessage: "Compiling" };
  assert.equal(turnView([running], { streaming: true }).items[0].label, "Compiling");
});

test("reasoning remains opt-in and Kimi can stream text while expanded", () => {
  const items = [{ type: "reasoning", content: ["sample"] }];
  assert.deepEqual(turnView(items, { streaming: true }).items, []);
  const thought = turnView(items, { runtime: "kimi", streaming: true }).items[0];
  assert.equal(thought.text, "sample");
  assert.equal(thought.live, true);
  assert.match(storeSource, /content\[0\] = \(content\[0\] \|\| ""\) \+ delta;/);
});

test("hook feedback remains a distinct right-aligned bubble between tool groups", () => {
  const search = { type: "webSearch", query: "sample" };
  const hook = { type: "hookPrompt", fragments: ["part 1", { text: "part 2" }] };
  const result = turnView([search, hook, search]);
  assert.deepEqual(result.items.map((row) => row.type), ["work", "hookPrompt", "work"]);
  assert.equal(result.items[1].text, "part 1\npart 2");
  const source = rust("modules/conversations/native/activity.rs");
  assert.ok(source.includes('"userMessage" | "hookPrompt" => group = group.child(self.user_item'));
  assert.ok(source.includes('self.t("Hook feedback")'));
});
