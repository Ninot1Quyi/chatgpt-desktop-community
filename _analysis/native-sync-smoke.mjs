// The actual local CLI and its own writer, with isolated data and a loopback
// Responses endpoint. No external account, model, user home or thread is used.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import zlib from "node:zlib";
import { mainAliases, readTargetArg, resolveTarget } from "../build/targets.mjs";
import { requestInThread } from "../modules/conversations/renderer/local-sync.mjs";
import { codexItems, preparePull } from "../modules/conversations/renderer/pull.mjs";

const target = resolveTarget(readTargetArg(process.argv.slice(2)));
const { default: locator } = await import(pathToFileURL(mainAliases(target)["@modules/runtime-locator"]).href);
const { binary } = locator.resolveCodexBinary({
  resourcesPath: path.resolve("release", "codex-runtime-stage", target.runtimeTarget),
  homePath: os.homedir(),
});
const scratch = await fs.mkdtemp(path.join(os.tmpdir(), "community-sync-"));
const home = path.join(scratch, ".codex");
const requests = [];
const server = http.createServer(async (req, res) => {
  if (req.url !== "/v1/responses") return res.writeHead(404).end();
  try {
    const chunks = [];
    for await (const part of req) chunks.push(part);
    const raw = Buffer.concat(chunks);
    const body = req.headers["content-encoding"] === "zstd" ? zlib.zstdDecompressSync(raw) : raw;
    const { input } = JSON.parse(body.toString("utf8"));
    requests.push(input.filter((v) => v.type === "message").map((v) => [v.role, v.content[0]?.text]));
    const n = requests.length;
    const id = "resp_" + n;
    const text = "Local answer " + n;
    const item = { id: "msg_" + n, type: "message", role: "assistant", phase: "final_answer",
      content: [{ type: "output_text", text }], status: "completed" };
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    const send = (event) => res.write("data: " + JSON.stringify(event) + "\n\n");
    send({ type: "response.created", response: { id, status: "in_progress" } });
    send({ type: "response.output_item.added", output_index: 0, item: { ...item, content: [], status: "in_progress" } });
    send({ type: "response.output_text.delta", item_id: item.id, output_index: 0, content_index: 0, delta: text });
    send({ type: "response.output_item.done", output_index: 0, item });
    send({ type: "response.completed", response: { id, output: [item], status: "completed",
      usage: { input_tokens: 100, output_tokens: 6, total_tokens: 106 } } });
    res.end();
  } catch {
    res.writeHead(500).end();
  }
});

async function withServer(test) {
  const env = {
    HOME: scratch, USERPROFILE: scratch, APPDATA: scratch, LOCALAPPDATA: scratch, CODEX_HOME: home,
    HTTP_PROXY: "http://127.0.0.1:2", HTTPS_PROXY: "http://127.0.0.1:2", NO_PROXY: "127.0.0.1,localhost",
    GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0", RUST_LOG: "error",
  };
  for (const [k, v] of Object.entries(process.env)) {
    if (/^(?:PATH|PATHEXT|TEMP|TMP|TMPDIR|SYSTEMROOT|WINDIR|COMSPEC|LANG)$/i.test(k)) env[k] = v;
  }
  const proc = spawn(binary, ["app-server"], { env, cwd: scratch, windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
  const pending = new Map();
  const completed = [];
  let seq = 0;
  function rpc(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++seq;
      pending.set(id, { resolve, reject });
      proc.stdin.write(JSON.stringify({ method, params, id }) + "\n");
    });
  }
  const fail = (error) => {
    for (const { reject } of pending.values()) reject(error);
    pending.clear();
  };
  const closed = new Promise((resolve) => proc.once("close", () => {
    fail(new Error("CLI stopped before completing a request"));
    resolve();
  }));
  proc.on("error", fail);
  proc.stdin.on("error", fail);
  readline.createInterface({ input: proc.stdout }).on("line", (line) => {
    const { id, result, error, method, params } = JSON.parse(line);
    if (method === "turn/completed") completed.push(params.turn);
    if (!pending.has(id)) return;
    const waiter = pending.get(id);
    pending.delete(id);
    if (error) waiter.reject(new Error(error.message));
    else waiter.resolve(result);
  });
  const timer = setTimeout(() => proc.kill(), 30000);
  try {
    const init = await rpc("initialize", {
      clientInfo: { name: "sync_smoke", title: "Sync", version: "0.0.1" }, capabilities: { experimentalApi: true },
    });
    assert.equal(path.relative(init.codexHome, home), "");
    await test({
      rpc,
      async send(threadId, text) {
        const count = completed.length;
        await requestInThread({ rpc }, threadId, "turn/start", {
          threadId, input: [{ type: "text", text, text_elements: [] }],
        });
        for (let i = 0; i < 200 && count === completed.length; i++) await delay(50);
        assert.equal(completed[count]?.status, "completed");
      },
    });
  } finally {
    clearTimeout(timer);
    proc.stdin.end();
    const timeout = setTimeout(() => proc.kill(), 1500);
    await closed;
    clearTimeout(timeout);
  }
}

try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  await fs.mkdir(home);
  await fs.writeFile(path.join(home, "config.toml"), [
    'model = "gpt-5.4"', 'model_provider = "fixture"', "[model_providers.fixture]",
    'name = "Loopback"', 'base_url = "http://127.0.0.1:' + server.address().port + '/v1"',
    'wire_api = "responses"', "supports_websockets = false", "[features]", "plugins = false", "apps = false",
  ].join("\n"));
  let threadId;
  let original;
  const read = async (api) => (await api.rpc("thread/read", { threadId, includeTurns: true })).thread;
  await withServer(async (api) => {
    const { thread } = await api.rpc("thread/start", {
      cwd: scratch, sandbox: "read-only", approvalPolicy: "never", modelProvider: "fixture", model: "gpt-5.4",
    });
    threadId = thread.id;
    await api.send(threadId, "Initial task");
    original = await read(api);
    assert.equal(original.turns.length, 1);
    // A finished turn can still have a live writer. A second app-server
    // must not turn this refusal into an uncertain append or a new thread.
    await withServer(async (second) => {
      const items = codexItems([{ user: "Must never appear", reply: "Rejected import" }]);
      await assert.rejects(requestInThread(second, threadId, "thread/inject_items", { threadId, items }),
        (error) => error.writerBusy === true && error.unchanged === true);
      assert.equal(requests.length, 1);
      assert.equal((await read(api)).turns.length, 1);
    });
  });
  const user = "核对跨工具的原始问题";
  const reply = "Local reply\n  保留换行";
  const other = {
    runtime: "kimi", id: "k1", status: "completed", items: [
      { type: "userMessage", content: [{ type: "text", text: user }] },
      { type: "agentMessage", text: reply },
    ],
  };
  await withServer(async (api) => {
    const current = { loaded: true, turns: [...original.turns, other] };
    const link = {
      origin: "codex",
      base: { at: 0, offset: 0, count: 1, sessionId: threadId, runtime: "codex", tail: original.turns[0].id },
      hops: [{ at: 1, offset: 1, count: 1, sessionId: "kimi:example", runtime: "kimi" }],
    };
    const plan = await preparePull(api, current, threadId, "codex", "codex", link, {});
    assert.equal(plan.kind, "pull");
    assert.equal(plan.sessionId, threadId);
    assert.deepEqual(plan.history, [{ agent: "kimi", user, reply }]);
    await requestInThread(api, threadId, "thread/inject_items", { threadId, items: codexItems(plan.history) });
    link.cursors = { codex: { ...plan.cursor, sessionId: threadId } };
    const again = await preparePull(api, current, threadId, "codex", "codex", link, {});
    assert.deepEqual(again.history, []);
    assert.equal(requests.length, 1);
  });
  await withServer(async (api) => {
    const before = await read(api);
    assert.equal(before.id, threadId);
    assert.deepEqual(before.turns.map((t) => t.id), [original.turns[0].id]);
    await api.send(threadId, "Actual follow-up");
    assert.equal(requests.length, 2);
    const input = requests[1].filter(([role]) => role === "user" || role === "assistant");
    assert.deepEqual(input.slice(input.findIndex(([, text]) => text === "Initial task")), [
      ["user", "Initial task"], ["assistant", "Local answer 1"], ["user", user], ["assistant", reply],
      ["user", "Actual follow-up"],
    ]);
    const after = await read(api);
    assert.equal(after.id, threadId);
    assert.equal(after.turns.length, 2);
    assert.equal(after.turns[1].items[0].content[0].text, "Actual follow-up");
    assert.equal((await api.rpc("thread/list", { limit: 10 })).data.length, 1);
  });
  console.log("Verified a competing writer refusal, one Codex thread across two restarts, one incremental pull and two explicit sends.");
} finally {
  server.close();
  if (path.dirname(scratch) === os.tmpdir() && path.basename(scratch).startsWith("community-sync-")) {
    await fs.rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 });
  }
}
