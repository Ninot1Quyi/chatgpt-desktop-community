const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");

test("only the owning window can steer a running Claude process and stdin closes after the result", async (t) => {
  const app = Object.assign(new EventEmitter(), { getPath: () => process.cwd() });
  t.after(() => app.emit("before-quit"));
  const handlers = {};
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
  });
  const inputs = [];
  child.stdin.on("data", (data) => inputs.push(JSON.parse(data)));
  child.stdin.on("finish", () => child.emit("close", 0));
  const spawn = t.mock.method(require("node:child_process"), "spawn", () => child);
  const read = t.mock.method(require("./claude-history.cjs"), "readClaudeSession", () => ({ turns: [] }));
  const { registerAgentRuntimeHandlers } = require("./register-ipc.cjs");
  registerAgentRuntimeHandlers({
    app, ipcMain: { handle(name, handler) { handlers[name] = handler; } },
    BrowserWindow: class { static getFocusedWindow() { return null; } },
    session: { fromPartition() {} },
    host: { resolveClaudeBinary: () => "claude", resolveKimiBinary: () => null, startLogin() {} },
  });
  const ready = Promise.withResolvers();
  const runId = randomUUID();
  const sender = { send(channel, data) {
    if (channel === "agent-runtime:event" && data.steering && data.runId === runId) ready.resolve();
  } };
  const send = handlers["agent-runtime:send"]({ sender }, {
    runId, runtime: "claude", model: "sonnet", prompt: "initial", latestOnly: true,
  });
  const earlyEnd = await Promise.race([ready.promise, send]);
  assert.equal(earlyEnd, undefined, earlyEnd?.error);
  const steer = (prompt, owner = sender, runtime = "claude") =>
    handlers["agent-runtime:steer"]({ sender: owner }, { runId, runtime, prompt });
  assert.equal((await steer("wrong window", {})).result, false);
  assert.equal((await steer("wrong provider", sender, "kimi")).result, false);
  assert.equal((await steer(" ")).ok, false);
  assert.equal((await steer("first\ncorrection")).result, true);
  assert.equal((await steer("another")).result, true);
  assert.equal(spawn.mock.callCount(), 1);
  assert.ok(spawn.mock.calls[0].arguments[1].includes("--input-format"));
  assert.deepEqual(inputs.map((input) => input.message.content), ["initial", "first\ncorrection", "another"]);
  assert.ok(inputs.every((input) => input.session_id === inputs[0].session_id));
  assert.equal(new Set(inputs.map((input) => input.uuid)).size, 3);
  child.stdout.end('{"type":"result","is_error":false}\n');
  const result = await send;
  assert.equal(result.result.steerCount, 2);
  assert.equal(read.mock.calls[0].arguments[0].latestOnly, 3);
  assert.equal((await steer("too late")).result, false);
});
