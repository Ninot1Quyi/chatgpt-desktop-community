const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { getClaudeConfigDir, readClaudeSession } = require("./claude-history.cjs");
const { getKimiConfigDir, readIndex, readKimiSession } = require("./kimi-history.cjs");
const { transcriptVersion } = require("./session-visibility.cjs");
const { AcpClient } = require("./kimi-acp.cjs");
const { seedAntigravity } = require("./antigravity-history.cjs");
const { readAntigravitySession } = require("./antigravity.cjs");

function validateNativeHistory(request) {
  const turns = request.nativeHistory;
  if (!request.latestOnly || request.sessionId || !Array.isArray(turns) || !turns.length
    || !["claude", "kimi", "antigravity"].includes(request.runtime)) {
    throw new Error("Native history requires a new target session");
  }
  let bytes = 0;
  for (const turn of turns) {
    if (turn?.agent != null && !["codex", "claude", "kimi", "antigravity"].includes(turn.agent)) {
      throw new Error("Invalid agent in native history");
    }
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

function* claudeRecords(turns, cwd, sessionId, parentUuid = null) {
  let time = Date.now() - 2 * turns.length;
  for (const { user, reply, agent } of turns) {
    for (const role of ["user", "assistant"]) {
      const uuid = randomUUID();
      const message = role === "user" ? { role, content: user } : {
        role, type: "message", id: "msg_" + uuid.replaceAll("-", ""), model: agent || "imported",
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

async function createClaudeHistory(configDir, cwd, turns, { beforeWrite, onWrite }) {
  const sessionId = randomUUID();
  const dir = path.join(configDir, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));
  await fs.mkdir(dir, { recursive: true });
  const file = path.join(dir, sessionId + ".jsonl");
  const data = jsonLines(claudeRecords(turns, cwd, sessionId));
  await beforeWrite?.();
  onWrite?.();
  await fs.writeFile(file, data, { flag: "wx", mode: 0o600, flush: true });
  return sessionId;
}

function* kimiRecords(turns, time, offset = 0) {
  for (const [turnId, { user, reply }] of turns.entries()) {
    const input = [{ type: "text", text: user }];
    yield { type: "turn.prompt", agentId: "main", input, origin: { kind: "user" }, time };
    yield { type: "context.append_message", message: { role: "user", content: input, toolCalls: [] } };
    yield { type: "context.append_message", message: { role: "assistant", content: [{ type: "text", text: reply }], toolCalls: [] } };
    yield { type: "turn.ended", agentId: "main", turnId: offset + turnId, reason: "completed", time };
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
    await handle.sync();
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
    const id = await createClaudeHistory(getClaudeConfigDir(homePath, env), cwd, turns, options);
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
    // session/new allocates an indexed native chat. Cancellation must
    // settle before this call, even if CLI initialization took seconds.
    await options.beforeWrite?.();
    options.onWrite?.();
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

// A pull may append to a verified local transcript only. Resolve it through
// the provider index instead of accepting a path from the renderer.
async function appendLines(root, file, version, { beforeWrite, onWrite }, makeRecords) {
  const relative = path.relative(await fs.realpath(root), await fs.realpath(file));
  const before = await fs.lstat(file);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)
    || !before.isFile() || before.nlink !== 1 || transcriptVersion(before) !== version) {
    throw new Error("The receiving transcript changed before synchronization");
  }
  const handle = await fs.open(file, "a+");
  try {
    const content = await handle.readFile("utf8");
    const rows = content.split(/\r?\n/).filter((line) => line.trim()).map((line) => JSON.parse(line));
    const suffix = (content.endsWith("\n") ? "" : "\n") + jsonLines(makeRecords(rows));
    await beforeWrite?.();
    const after = await fs.lstat(file);
    const opened = await handle.stat();
    if (!after.isFile() || after.nlink !== 1 || !opened.isFile() || opened.nlink !== 1
      || transcriptVersion(after) !== version || transcriptVersion(opened) !== version) {
      throw new Error("The receiving transcript changed during synchronization");
    }
    onWrite?.();
    await handle.writeFile(suffix);
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function appendHistory(request, options, previous) {
  const { runtime, sessionId, nativeCount, nativeHistory: turns, nativeVersion } = request;
  const { homePath, env, cwd } = options;
  if (previous.thread.id !== runtime + ":" + sessionId || previous.turns.length !== nativeCount
    || !nativeVersion || previous.version !== nativeVersion
    || (previous.thread.cwd && path.relative(previous.thread.cwd, cwd))) {
    throw new Error("The receiving conversation changed. Reopen the chat before syncing.");
  }
  if (runtime === "antigravity") {
    const dir = path.join(homePath, ".gemini", "antigravity-cli", "conversations");
    return seedAntigravity(dir, sessionId, turns, nativeCount, options.onWrite, options.beforeWrite);
  }
  if (runtime === "claude") {
    const root = path.join(getClaudeConfigDir(homePath, env), "projects");
    const file = previous.thread.path;
    if (path.basename(file) !== sessionId + ".jsonl") throw new Error("Unexpected Claude transcript");
    return appendLines(root, file, nativeVersion, options, (rows) => {
      // Claude can append an attachment after its final reply. It is part
      // of the parent chain. Skipping it creates a sibling that --resume
      // can silently ignore even though every JSONL record was written.
      const last = rows.findLast((r) => !r.isSidechain && ["assistant", "user", "system", "attachment"].includes(r.type) && r.uuid);
      const answer = rows.findLast((r) => !r.isSidechain && ["assistant", "user"].includes(r.type));
      if (!last || last.sessionId !== sessionId || answer?.type !== "assistant"
        || answer.sessionId !== sessionId || answer.message?.stop_reason === "tool_use") {
        throw new Error("The Claude conversation is incomplete or busy");
      }
      return claudeRecords(turns, cwd, sessionId, last.uuid);
    });
  }
  const root = path.join(getKimiConfigDir(homePath, env), "sessions");
  const file = path.join(previous.thread.path, "agents", "main", "wire.jsonl");
  if (path.basename(previous.thread.path) !== sessionId) throw new Error("Unexpected Kimi transcript");
  return appendLines(root, file, nativeVersion, options, (rows) => {
    const last = rows.findLast((r) => ["turn.ended", "turn.prompt", "turn.steer"].includes(r.type));
    if (rows[0]?.type !== "metadata" || !/^1\.\d+$/.test(rows[0].protocol_version)
      || last?.type !== "turn.ended" || last.reason !== "completed" || !Number.isSafeInteger(last.turnId)) {
      throw new Error("The Kimi conversation is incomplete or unsupported");
    }
    return kimiRecords(turns, Date.now(), last.turnId + 1);
  });
}

async function verifyKimi(options, sessionId, turns, skip) {
  const client = new AcpClient({ ...options, label: "Kimi", onUpdate: undefined });
  const child = client.start();
  const timeout = setTimeout(() => child.kill(), 30000);
  try {
    await client.initialize();
    await client.loadImported(sessionId, options.cwd, turns, options.additionalDirectories, skip);
  } finally {
    clearTimeout(timeout);
    await client.close();
  }
}

// This operation never runs the model. A receiver must be readable by its
// own runtime before the renderer advances the cursor or sends a new turn.
async function syncNativeHistory(request, options) {
  const { runtime, sessionId: existing, nativeCount, nativeHistory: turns } = request;
  if ("prompt" in request || !Number.isSafeInteger(nativeCount) || nativeCount < 0
    || Boolean(existing) !== (nativeCount > 0)) throw new Error("Invalid history synchronization");
  const seed = { runtime, latestOnly: true, nativeHistory: turns };
  validateNativeHistory(seed);
  const { homePath, env } = options;
  const read = (sessionId) => runtime === "claude"
    ? readClaudeSession({ configDir: getClaudeConfigDir(homePath, env), sessionId })
    : runtime === "kimi"
      ? readKimiSession({ configDir: getKimiConfigDir(homePath, env), sessionId })
      : readAntigravitySession(options, sessionId);
  const sessionId = existing || await createNativeHistory(seed, options);
  if (existing) await appendHistory(request, options, await read(sessionId));
  if (runtime === "kimi") await verifyKimi(options, sessionId, turns, nativeCount);
  const result = await read(sessionId);
  if (result.thread.id !== runtime + ":" + sessionId || result.turns.length !== nativeCount + turns.length
    || turns.some(({ user, reply }, i) => {
      const { items } = result.turns[nativeCount + i];
      return items[0]?.content?.[0]?.text !== user || items.at(-1)?.text !== reply;
    })) throw new Error("Native history verification failed. No prompt was sent.");
  return { sessionId, turnCount: result.turns.length, version: result.version };
}

module.exports = { createNativeHistory, validateNativeHistory, syncNativeHistory };
