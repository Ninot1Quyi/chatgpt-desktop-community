const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { randomUUID } = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");
const { createNativeHistory, validateNativeHistory } = require("./native-history.cjs");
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
  const id = await createNativeHistory({ ...request, runtime: "kimi" }, options);
  assert.equal(id, sessionId);
  assert.deepEqual((await readKimiSession({ configDir, sessionId })).turns.map(exchange), nativeHistory);
  assert.ok((await fs.readFile(wire, "utf8")).startsWith(header));
  assert.equal(await fs.readFile(path.join(configDir, "session_index.jsonl"), "utf8"), index);
});

test("Antigravity writes completed native steps only to a compatible empty CLI trajectory", async (t) => {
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
  } finally {
    db.close();
  }
});
