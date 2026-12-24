const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { getClaudeConfigDir } = require("./claude-history.cjs");
const { getKimiConfigDir, readIndex } = require("./kimi-history.cjs");
const { AcpClient } = require("./kimi-acp.cjs");
const { seedAntigravity } = require("./antigravity-history.cjs");

function validateNativeHistory(request) {
  const turns = request.nativeHistory;
  if (!request.latestOnly || request.sessionId || !Array.isArray(turns) || !turns.length
    || !["claude", "kimi", "antigravity"].includes(request.runtime)) {
    throw new Error("Native history requires a new target session");
  }
  let bytes = 0;
  for (const turn of turns) {
    if (typeof turn?.user !== "string" || !turn.user.trim() || typeof turn.reply !== "string" || !turn.reply.trim()) {
      throw new Error("Expected complete user and assistant text for native history");
    }
    bytes += Buffer.byteLength(turn.user) + Buffer.byteLength(turn.reply);
    if (bytes > 8 * 1024 * 1024) throw new Error("Native history exceeds 8 MiB. Choose an earlier branch point.");
  }
}

function jsonLines(records) {
  const lines = [];
  for (const record of records) lines.push(JSON.stringify(record));
  return lines.join("\n") + "\n";
}

function* claudeRecords(turns, cwd, sessionId) {
  let parentUuid = null;
  let time = Date.now() - 2 * turns.length;
  for (const { user, reply } of turns) {
    for (const role of ["user", "assistant"]) {
      const uuid = randomUUID();
      const message = role === "user" ? { role, content: user } : {
        role, type: "message", id: "msg_" + uuid.replaceAll("-", ""), model: "codex",
        content: [{ type: "text", text: reply }], stop_reason: "end_turn", stop_sequence: null,
        usage: { input_tokens: 0, output_tokens: 0 },
      };
      yield {
        type: role, uuid, parentUuid, sessionId, isSidechain: false, userType: "external",
        cwd, timestamp: new Date(time++).toISOString(), message,
      };
      parentUuid = uuid;
    }
  }
}

async function createClaudeHistory(configDir, cwd, turns) {
  const sessionId = randomUUID();
  const dir = path.join(configDir, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));
  await fs.mkdir(dir, { recursive: true });
  const file = path.join(dir, sessionId + ".jsonl");
  await fs.writeFile(file, jsonLines(claudeRecords(turns, cwd, sessionId)), { flag: "wx", mode: 0o600 });
  return sessionId;
}

function* kimiRecords(turns, time) {
  for (const [turnId, { user, reply }] of turns.entries()) {
    const input = [{ type: "text", text: user }];
    yield { type: "turn.prompt", agentId: "main", input, origin: { kind: "user" }, time };
    yield { type: "context.append_message", message: { role: "user", content: input, toolCalls: [] } };
    yield { type: "context.append_message", message: { role: "assistant", content: [{ type: "text", text: reply }], toolCalls: [] } };
    yield { type: "turn.ended", agentId: "main", turnId, reason: "completed", time };
  }
}

async function seedKimi(configDir, sessionId, turns) {
  const entry = (await readIndex(configDir)).find((row) => row.sessionId === sessionId);
  if (!entry || path.basename(entry.sessionDir) !== sessionId) throw new Error("Missing new Kimi session");
  const wire = path.join(entry.sessionDir, "agents", "main", "wire.jsonl");
  const root = await fs.realpath(path.join(configDir, "sessions"));
  const relative = path.relative(root, await fs.realpath(wire)).split(path.sep);
  if (relative.length !== 5 || relative[0] === ".." || relative.slice(1).join("/") !== sessionId + "/agents/main/wire.jsonl") {
    throw new Error("Unexpected Kimi session path");
  }
  const handle = await fs.open(wire, "a+");
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink !== 1) throw new Error("Invalid Kimi session file");
    const content = await handle.readFile("utf8");
    const records = content.trim().split(/\r?\n/).map((line) => JSON.parse(line));
    const allowed = new Set(["metadata", "environment.set_binding", "changeNotifier.snapshot", "profile.bind"]);
    if (records[0]?.type !== "metadata" || !/^1\.\d+$/.test(records[0].protocol_version)
      || records.some((record) => !allowed.has(record.type))
      || stat.size !== (await handle.stat()).size) throw new Error("Expected a new, empty Kimi session");
    const text = (content.endsWith("\n") ? "" : "\n") + jsonLines(kimiRecords(turns, Date.now()));
    await handle.writeFile(text);
  } finally {
    await handle.close();
  }
}

// Only the agent can allocate a fresh indexed ACP session for this workspace.
// Close its writer before seeding. The sending process reloads and verifies it.
async function createNativeHistory(request, options) {
  validateNativeHistory(request);
  const { runtime, nativeHistory: turns } = request;
  const { homePath, env, cwd, additionalDirectories = [], onSpawn, onUpdate } = options;
  if (runtime === "claude") {
    const id = await createClaudeHistory(getClaudeConfigDir(homePath, env), cwd, turns);
    onUpdate?.({ createdSessionId: id });
    return id;
  }
  const kimi = runtime === "kimi";
  const configDir = kimi ? getKimiConfigDir(homePath, env) : path.join(homePath, ".gemini", "antigravity-cli", "conversations");
  const existing = new Set(kimi ? (await readIndex(configDir)).map((entry) => entry.sessionId)
    : await fs.readdir(configDir).catch((error) => {
      if (error.code !== "ENOENT") throw error;
      return [];
    }));
  const client = new AcpClient({
    ...options, label: kimi ? "Kimi" : "Antigravity", onUpdate: undefined,
    acpArgs: kimi ? [] : additionalDirectories.flatMap((dir) => ["--add-dir", dir]),
  });
  const child = client.start();
  const timeout = setTimeout(() => child.kill(), 30000);
  let id;
  try {
    onSpawn?.(child, { cancel: () => child.kill() });
    const capabilities = await client.initialize();
    if (!capabilities?.agentCapabilities?.loadSession) throw new Error("This CLI cannot load native history");
    const session = await client.createSession({ cwd, additionalDirectories: kimi ? additionalDirectories : [] });
    id = session.sessionId;
    if (typeof id !== "string" || !(kimi ? /^session_[0-9a-f-]{36}$/i : /^[0-9a-f-]{36}$/i).test(id)
      || existing.has(kimi ? id : id + ".db")) throw new Error("Expected a fresh native session ID");
    onUpdate?.({ createdSessionId: id });
  } finally {
    clearTimeout(timeout);
    await client.close();
  }
  if (kimi) await seedKimi(configDir, id, turns);
  else await seedAntigravity(configDir, id, turns);
  return id;
}

module.exports = { createNativeHistory, validateNativeHistory };
