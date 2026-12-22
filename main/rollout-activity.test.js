const assert = require("node:assert/strict");
const test = require("node:test");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { extractCommand, parseRolloutActivity, registerRolloutActivity } = require("./rollout-activity");

test("finds the latest unfinished rollout command", () => {
  const open = {
    type: "response_item",
    payload: {
      type: "custom_tool_call",
      call_id: "open",
      name: "exec",
      input: 'const r = await tools.exec_command({"cmd":"rg -n \\"needle\\" renderer"});',
    },
  };
  const closed = {
    type: "response_item",
    payload: { type: "custom_tool_call_output", call_id: "closed" },
  };
  const text = [
    JSON.stringify({ ...open, payload: { ...open.payload, call_id: "closed" } }),
    JSON.stringify(closed),
    JSON.stringify(open),
  ].join("\n");

  assert.equal(extractCommand(open.payload.input), 'rg -n "needle" renderer');
  assert.deepEqual(parseRolloutActivity(text), {
    id: "rollout-open",
    type: "commandExecution",
    command: 'rg -n "needle" renderer',
    status: "inProgress",
  });
  assert.equal(extractCommand('tools.exec_command({cmd:"rg --files renderer"})'), "rg --files renderer");
  assert.equal(extractCommand("tools.exec_command({cmd:'rg --files renderer'})"), "rg --files renderer");
  assert.equal(extractCommand("tools.exec_command({cmd:`rg -n \"needle\" renderer`})"), 'rg -n "needle" renderer');
  assert.deepEqual(parseRolloutActivity(`${text}\n${JSON.stringify({
    type: "response_item",
    payload: { type: "custom_tool_call", call_id: "latest", name: "exec", input: '{"cmd":"pwd"}' },
  })}\n${JSON.stringify({
    type: "response_item",
    payload: { type: "custom_tool_call_output", call_id: "latest" },
  })}`), {
    id: "rollout-open",
    type: "commandExecution",
    command: 'rg -n "needle" renderer',
    status: "inProgress",
  });
});

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rollout-test-"));
  const file = path.join(root, "thread.jsonl");
  const write = (type) => fs.appendFileSync(file, JSON.stringify({
    type: "response_item",
    payload: { type, call_id: "run", name: "shell" },
  }) + "\n");
  write("function_call");
  const ipc = new EventEmitter();
  const sender = new EventEmitter();
  sender.isDestroyed = () => false;
  sender.send = (channel, payload) => sender.emit(channel, payload);
  registerRolloutActivity(ipc, root);
  const watch = (id, file) => ipc.emit("rollout:watch", { sender }, { id, file });
  t.after(() => {
    sender.emit("destroyed");
    fs.rmSync(root, { recursive: true, force: true });
  });
  return { file, write, watch, sender };
}

test("rollout subscription stays idle, coalesces writes and clears a finished activity", async (t) => {
  const { file, write, watch, sender } = fixture(t);
  const watcher = new EventEmitter();
  watcher.close = t.mock.fn();
  const observe = t.mock.method(fs, "watch", () => watcher);
  const open = t.mock.method(fs.promises, "open");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const nextActivity = () => new Promise((resolve) => sender.once("rollout:activity", resolve));
  const first = nextActivity();
  watch(1, file);
  assert.equal((await first).item.id, "rollout-run");
  t.mock.timers.tick(60000);
  assert.equal(open.mock.callCount(), 1);
  write("function_call_output");
  const done = nextActivity();
  const change = observe.mock.calls[0].arguments[2];
  change("change");
  change("change");
  t.mock.timers.tick(400);
  assert.deepEqual(await done, { id: 1, item: null });
  change("change");
  watch(1, null);
  t.mock.timers.tick(1000);
  assert.equal(open.mock.callCount(), 2);
  assert.equal(watcher.close.mock.callCount(), 1);
  assert.equal(sender.listenerCount("destroyed"), 0);
});

test("rollout subscriptions reject other paths and discard stale reads after a switch", async (t) => {
  const { file, watch, sender } = fixture(t);
  const close = t.mock.fn();
  const observe = t.mock.method(fs, "watch", () => Object.assign(new EventEmitter(), { close }));
  const open = t.mock.method(fs.promises, "open");
  watch(1, path.resolve(file, "../../other.jsonl"));
  watch(2, file + ".txt");
  assert.equal(observe.mock.callCount(), 0);
  assert.equal(open.mock.callCount(), 0);
  const sent = [];
  sender.on("rollout:activity", (data) => sent.push(data.id));
  const activity = new Promise((resolve) => sender.once("rollout:activity", resolve));
  watch(3, file);
  watch(4, file);
  watch(3, null);
  await activity;
  sender.emit("did-navigate");
  assert.deepEqual(sent, [4]);
  assert.equal(close.mock.callCount(), 2);
  assert.equal(sender.listenerCount("destroyed"), 0);
});
