const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { randomUUID } = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");
const { createNativeHistory, validateNativeHistory, syncNativeHistory } = require("./native-history.cjs");
const { seedAntigravity } = require("./antigravity-history.cjs");
const { readClaudeSession } = require("./claude-history.cjs");
const { AcpClient } = require("./kimi-acp.cjs");
const { readKimiSession } = require("./kimi-history.cjs");

const nativeHistory = [
  { user: "第一轮\n核对字段", reply: "a".repeat(9000) + "\n原样保留" },
  { user: "second", reply: "done" },
];
const request = { runtime: "claude", latestOnly: true, nativeHistory };

async function temporaryHome(t) {
  const homePath = await fs.mkdtemp(path.join(os.tmpdir(), "community-native-"));
  t.after(() => fs.rm(homePath, { recursive: true, force: true }));
  return { homePath, cwd: path.join(homePath, "示例.1"), env: {} };
}

function exchange(turn) {
  return { user: turn.items[0].content[0].text, reply: turn.items[1].text };
}

test("native imports cannot address existing sessions, send partial history or exceed the limit", () => {
  assert.throws(() => validateNativeHistory({ ...request, sessionId: randomUUID() }), /new target/);
  assert.throws(() => validateNativeHistory({ ...request, nativeHistory: [{ user: "missing answer" }] }), /complete/);
  const tooLarge = [{ user: "a", reply: "字".repeat(3 * 1024 * 1024) }];
  assert.throws(() => validateNativeHistory({ ...request, nativeHistory: tooLarge }), /8 MiB/);
});

test("Claude imports form a fresh JSONL chain keyed by project and session", async (t) => {
  const options = await temporaryHome(t);
  const sessionId = await createNativeHistory(request, options);
  const configDir = path.join(options.homePath, ".claude");
  const file = path.join(configDir, "projects", options.cwd.replace(/[^a-zA-Z0-9]/g, "-"), sessionId + ".jsonl");
  const raw = await fs.readFile(file, "utf8");
  const records = raw.trim().split("\n").map((s) => JSON.parse(s));
  assert.deepEqual(records.map((r) => r.message.role), ["user", "assistant", "user", "assistant"]);
  for (const [i, row] of records.entries()) {
    assert.equal(row.sessionId, sessionId);
    assert.equal(row.parentUuid, i ? records[i - 1].uuid : null);
  }
  assert.deepEqual((await readClaudeSession({ configDir, sessionId })).turns.map(exchange), nativeHistory);
  assert.notEqual(await createNativeHistory(request, options), sessionId);
  assert.equal(await fs.readFile(file, "utf8"), raw);
});

test("Claude pulls extend the same chain once and refuse stale, shared, busy or malformed files", async (t) => {
  const options = await temporaryHome(t);
  const fork = { runtime: "claude", nativeCount: 0, nativeHistory };
  await assert.rejects(syncNativeHistory({ ...fork, prompt: "never send" }, options), /Invalid/);
  await assert.rejects(syncNativeHistory({ ...fork, nativeHistory: [{ ...nativeHistory[0], agent: {} }] }, options), /agent/);
  const first = await syncNativeHistory(fork, options);
  const { sessionId } = first;
  const configDir = path.join(options.homePath, ".claude");
  const read = () => readClaudeSession({ configDir, sessionId });
  const file = (await read()).thread.path;
  const parent = JSON.parse((await fs.readFile(file, "utf8")).trim().split("\n").at(-1));
  const attachment = {
    type: "attachment", uuid: randomUUID(), parentUuid: parent.uuid, sessionId, isSidechain: false,
    attachment: { type: "task_reminder" },
  };
  await fs.appendFile(file, JSON.stringify(attachment) + "\n" + JSON.stringify({ type: "last-prompt", sessionId }) + "\n");
  const before = await fs.readFile(file, "utf8");
  const delta = { user: "检查变更", reply: "第一行\n  第二行\n下一步" };
  const pull = {
    runtime: "claude", sessionId, nativeVersion: (await read()).version, nativeCount: first.turnCount,
    nativeHistory: [{ ...delta, agent: "kimi" }],
  };
  await assert.rejects(syncNativeHistory(pull, {
    ...options, beforeWrite: async () => { throw new Error("declined"); }, onWrite: () => assert.fail("appended"),
  }), /declined/);
  assert.equal(await fs.readFile(file, "utf8"), before);
  const second = await syncNativeHistory(pull, options);
  assert.equal(second.sessionId, sessionId);
  assert.equal(second.turnCount, 3);
  const raw = await fs.readFile(file, "utf8");
  assert.ok(raw.startsWith(before));
  const rows = raw.trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(rows.length, 8);
  assert.equal(rows[6].parentUuid, attachment.uuid);
  assert.equal(rows[7].parentUuid, rows[6].uuid);
  assert.equal(rows[7].message.model, "kimi");
  assert.deepEqual((await read()).turns.map(exchange), [...nativeHistory, delta]);
  await assert.rejects(syncNativeHistory(pull, options), /changed/);
  const more = async () => ({ ...pull, nativeCount: second.turnCount, nativeVersion: (await read()).version });
  await assert.rejects(syncNativeHistory(await more(), { ...options, cwd: options.homePath }), /changed/);
  await fs.link(file, file + ".other");
  await assert.rejects(syncNativeHistory(await more(), options), /changed/);
  assert.equal(await fs.readFile(file, "utf8"), raw);
  await fs.unlink(file + ".other");
  rows.at(-1).message.stop_reason = "tool_use";
  const busy = rows.map((row) => JSON.stringify(row)).join("\n") + "\n";
  await fs.writeFile(file, busy);
  await assert.rejects(syncNativeHistory(await more(), options), /incomplete|busy/);
  assert.equal(await fs.readFile(file, "utf8"), busy);
  await fs.appendFile(file, '{"partial":');
  await assert.rejects(async () => syncNativeHistory(await more(), options));
  assert.equal(await fs.readFile(file, "utf8"), busy + '{"partial":');
});

test("Kimi imports retain the ACP-created profile, indexes and native message records", async (t) => {
  const options = await temporaryHome(t);
  const configDir = path.join(options.homePath, ".kimi-code");
  const sessionId = "session_" + randomUUID();
  const sessionDir = path.join(configDir, "sessions", "wd_sample", sessionId);
  const dir = path.join(sessionDir, "agents", "main");
  const wire = path.join(dir, "wire.jsonl");
  const index = JSON.stringify({ sessionId, sessionDir, workDir: options.cwd });
  const header = '{"type":"metadata","protocol_version":"1.0"}\n{"type":"profile.bind"}\n';
  t.mock.method(AcpClient.prototype, "start", () => ({}));
  t.mock.method(AcpClient.prototype, "initialize", async () => ({ agentCapabilities: { loadSession: true } }));
  t.mock.method(AcpClient.prototype, "close", async () => {});
  t.mock.method(AcpClient.prototype, "createSession", async () => {
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(configDir, "session_index.jsonl"), index);
    await fs.writeFile(wire, header, { flag: "wx" });
    return { sessionId };
  });
  const calls = [];
  t.mock.method(AcpClient.prototype, "request", async function (method, params) {
    calls.push(method);
    assert.equal(method, "session/load");
    assert.equal(params.sessionId, sessionId);
    for (const { user, reply } of (await readKimiSession({ configDir, sessionId })).turns.map(exchange)) {
      for (const [sessionUpdate, text] of [["user_message_chunk", user], ["agent_message_chunk", reply]]) {
        for (const chunk of [text.slice(0, 1), text.slice(1)]) {
          this.onUpdate({ sessionId, update: { sessionUpdate, content: { text: chunk } } });
        }
      }
    }
    return {};
  });
  const first = await syncNativeHistory({ runtime: "kimi", nativeHistory, nativeCount: 0 }, options);
  assert.equal(first.sessionId, sessionId);
  assert.deepEqual((await readKimiSession({ configDir, sessionId })).turns.map(exchange), nativeHistory);
  const before = await fs.readFile(wire, "utf8");
  assert.ok(before.startsWith(header));
  const delta = [{ user: "增量", reply: "已完成" }];
  const pull = {
    runtime: "kimi", sessionId, nativeCount: 2, nativeVersion: first.version, nativeHistory: delta,
  };
  await assert.rejects(syncNativeHistory(pull, {
    ...options, beforeWrite: async () => { throw new Error("declined"); }, onWrite: () => assert.fail("appended"),
  }), /declined/);
  assert.equal(await fs.readFile(wire, "utf8"), before);
  const second = await syncNativeHistory(pull, options);
  assert.equal(second.sessionId, sessionId);
  assert.equal(second.turnCount, 3);
  assert.deepEqual(calls, ["session/load", "session/load"]);
  assert.deepEqual((await readKimiSession({ configDir, sessionId })).turns.map(exchange), [...nativeHistory, ...delta]);
  const content = await fs.readFile(wire, "utf8");
  assert.ok(content.startsWith(before));
  const rows = content.trim().split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(rows.filter((r) => r.type === "turn.ended").map((r) => r.turnId), [0, 1, 2]);
  await assert.rejects(syncNativeHistory(pull, options), /changed/);
  assert.equal(await fs.readFile(wire, "utf8"), content);
  assert.equal(await fs.readFile(path.join(configDir, "session_index.jsonl"), "utf8"), index);
});

test("Antigravity appends after completed steps, preserving tool steps and rejecting stale cursors", async (t) => {
  const { homePath } = await temporaryHome(t);
  const sessionId = randomUUID();
  const file = path.join(homePath, sessionId + ".db");
  const db = new DatabaseSync(file);
  try {
    db.exec("CREATE TABLE trajectory_meta(trajectory_id TEXT, cascade_id TEXT, trajectory_type INTEGER, source INTEGER);" +
      "CREATE TABLE steps(idx INTEGER PRIMARY KEY, step_type INTEGER, status INTEGER, metadata BLOB, step_payload BLOB, step_format INTEGER);");
    db.prepare("INSERT INTO trajectory_meta VALUES(?,?,4,3)").run(randomUUID(), sessionId);
    await assert.rejects(seedAntigravity(homePath, sessionId, nativeHistory), /compatible/);
    db.exec("UPDATE trajectory_meta SET source=17");
    await seedAntigravity(homePath, sessionId, nativeHistory);
    await assert.rejects(seedAntigravity(homePath, sessionId, nativeHistory), /empty/);
    const rows = db.prepare("SELECT * FROM steps ORDER BY idx").all();
    assert.deepEqual(rows.map((r) => r.step_type), [14, 15, 14, 15]);
    for (const [i, text] of nativeHistory.flatMap((h) => [h.user, h.reply]).entries()) {
      assert.ok(Buffer.from(rows[i].step_payload).includes(text));
      assert.equal(rows[i].status, 3);
    }
    db.exec("UPDATE steps SET idx=4 WHERE idx=3; INSERT INTO steps(idx,step_type,status) VALUES(3,5,3)");
    const all = () => db.prepare("SELECT * FROM steps ORDER BY idx").all();
    const prior = all();
    await assert.rejects(seedAntigravity(homePath, sessionId, nativeHistory, 2, () => assert.fail("committed"),
      async () => {
        assert.deepEqual(all(), prior);
        throw new Error("cancel before commit");
      }), /cancel before commit/);
    assert.deepEqual(all(), prior);
    await seedAntigravity(homePath, sessionId, [nativeHistory[0]], 2);
    const complete = all();
    assert.deepEqual(complete.map((r) => r.step_type), [14, 15, 14, 5, 15, 14, 15]);
    assert.deepEqual(complete.slice(0, 3), rows.slice(0, 3));
    await assert.rejects(seedAntigravity(homePath, sessionId, nativeHistory, 2), /changed/);
    assert.deepEqual(all(), complete);
    db.exec("UPDATE steps SET status=1 WHERE idx=6");
    const busy = all();
    await assert.rejects(seedAntigravity(homePath, sessionId, nativeHistory, 3), /still running/);
    assert.deepEqual(all(), busy);
  } finally {
    db.close();
  }
});
