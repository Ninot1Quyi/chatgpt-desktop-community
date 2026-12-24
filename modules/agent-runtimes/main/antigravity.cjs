const { AcpClient } = require("./kimi-acp.cjs");

const EFFORTS = ["low", "medium", "high", "xhigh", "max"];
const SESSION_ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

// Only collapse a variant when both the CLI slug and the label describe
// the same effort. Preserve the exact, account-specific ID used by ACP.
function parseModels(stdout) {
  const models = new Map();
  for (const line of stdout.split(/\r?\n/)) {
    const [id, label] = line.trim().split("\t");
    if (!id || !label) continue;
    const suffix = label.match(/ \((low|medium|high|xhigh|max)\)$/i);
    const level = suffix?.[1].toLowerCase();
    const effort = level && id.endsWith("-" + level) ? level : "";
    const model = effort ? id.slice(0, -effort.length - 1) : id;
    if (!models.has(model)) {
      models.set(model, { model, displayName: effort ? label.slice(0, suffix.index) : label, variants: {} });
    }
    models.get(model).variants[effort] = id;
  }
  return [...models.values()].map((entry) => ({
    ...entry,
    efforts: EFFORTS.filter((level) => entry.variants[level]),
    defaultEffort: Object.keys(entry.variants)[0] || null,
  }));
}

function parseUsage(payload) {
  return (payload?.command?.data?.groups || []).map(({ name, buckets }) => ({
    name,
    buckets: (buckets || []).filter((bucket) => Number.isFinite(bucket.remaining_fraction))
      .map((bucket) => ({
        id: bucket.id, name: bucket.name,
        remaining: Math.round(100 * Math.min(1, Math.max(0, bucket.remaining_fraction))),
        reset: bucket.reset_time,
      })),
  })).filter((group) => group.buckets.length);
}

async function withClient(options, action) {
  if (!options.binary) throw new Error("Antigravity CLI (agy) was not found");
  const client = new AcpClient({ ...options, label: "Antigravity" });
  const child = client.start();
  let prompting = false;
  let timeout = setTimeout(() => child.kill(), 30000);
  try {
    options.onSpawn?.(child, { cancel: () => prompting ? client.cancel() : child.kill() });
    await client.initialize();
    return await action(client, async (sessionId, prompt, onInput) => {
      clearTimeout(timeout);
      prompting = true;
      try {
        return await client.promptWithSteering(sessionId, prompt, options.onSteering, async (text) => {
          onInput(text);
          await client.prompt(sessionId, text);
          return true;
        });
      } finally {
        prompting = false;
        timeout = setTimeout(() => child.kill(), 5000);
      }
    });
  } finally {
    clearTimeout(timeout);
    await client.close();
  }
}

function sessionVersion(row) {
  return row?.updatedAt ? row.sessionId + ":" + row.updatedAt : undefined;
}

function threadFor({ sessionId, title, cwd, updatedAt }) {
  return {
    id: "antigravity:" + sessionId, sessionId,
    runtime: "antigravity", source: "antigravity", readOnly: false,
    cwd, name: title || "Antigravity session",
    updatedAt: Math.floor((Date.parse(updatedAt) || 0) / 1000),
  };
}

async function sessionsFor(client, target) {
  const seen = new Set();
  const rows = new Map();
  let cursor;
  do {
    if (seen.has(cursor)) throw new Error("Invalid Antigravity session cursor");
    seen.add(cursor);
    const page = await client.request("session/list", cursor ? { cursor } : {});
    for (const row of page.sessions) {
      if (!SESSION_ID.test(row.sessionId)) continue;
      if (row.sessionId === target) return row;
      rows.set(row.sessionId, row);
    }
    cursor = page.nextCursor;
  } while (cursor);
  if (target) throw new Error("Antigravity session was not found");
  return [...rows.values()].map(threadFor).sort((a, b) => b.updatedAt - a.updatedAt);
}

function listAntigravitySessions(options) {
  return withClient(options, async (client) => ({ sessions: await sessionsFor(client) }));
}

// ACP replays user and assistant messages via session/update during load.
// Build the existing renderer shape in memory, without a second transcript.
function transcript(keepFrom = 0) {
  const turns = [];
  const tools = new Map();
  let offset = 0;
  let title;
  function question(text) {
    // A recovery load replays the entire session. Retain only the new tail.
    if (offset < keepFrom && turns.length) {
      offset += turns.length;
      turns.length = 0;
      tools.clear();
    }
    const id = "antigravity-turn:" + (offset + turns.length);
    turns.push({
      id, status: "completed",
      items: [{ id: id + ":0", type: "userMessage", content: [{ type: "text", text }] }],
    });
  }
  function append(update) {
    if (!update) return;
    const { sessionUpdate: kind, content, toolCallId } = update;
    if (kind === "session_info_update" && update.title) title = update.title;
    const text = content?.type === "text" ? content.text : "";
    const turn = turns.at(-1);
    const last = turn?.items.at(-1);
    if (kind === "user_message_chunk") {
      if (last?.type === "userMessage") last.content[0].text += text;
      else question(text);
      return;
    }
    if (!turn) return;
    const id = turn.id + ":" + turn.items.length;
    if (kind === "agent_message_chunk" && text) {
      if (last?.type === "agentMessage") last.text += text;
      else turn.items.push({ id, type: "agentMessage", text });
    } else if (kind === "agent_thought_chunk" && text) {
      if (last?.type === "reasoning") last.content[0] += text;
      else turn.items.push({ id, type: "reasoning", content: [text], summary: [] });
    } else if ((kind === "tool_call" || kind === "tool_call_update") && toolCallId) {
      let item = tools.get(toolCallId);
      if (!item) {
        item = { id, type: "dynamicToolCall", tool: update.title || "tool" };
        turn.items.push(item);
        tools.set(toolCallId, item);
      }
      if (update.kind) item.kind = update.kind;
      if (update.title) item.tool = update.title;
      if (update.locations?.[0]?.path) item.path = update.locations[0].path;
      if (update.rawInput != null) item.arguments = update.rawInput;
      if (update.status) item.status = update.status === "failed" ? "failed" : "completed";
      if (update.rawOutput != null) item.result = { content: update.rawOutput };
    }
  }
  return {
    turns, append, question,
    resume(count) { offset = count; },
    get title() { return title; },
    get count() { return offset + turns.length; },
  };
}

function readAntigravitySession(options, id, ifVersion) {
  const sessionId = String(id).replace(/^antigravity:/, "");
  if (!SESSION_ID.test(sessionId)) throw new Error("Invalid Antigravity session ID");
  return withClient(options, async (client) => {
    const row = await sessionsFor(client, sessionId);
    const version = sessionVersion(row);
    if (version && version === ifVersion) return { unchanged: true, version };
    const history = transcript();
    client.onUpdate = (event) => {
      if (event.sessionId === sessionId) history.append(event.update);
    };
    const session = await client.request("session/load", {
      sessionId, cwd: row.cwd || options.cwd, mcpServers: [],
    });
    const thread = threadFor(row);
    thread.modelId = session.models?.currentModelId;
    // A timestamp change alone does not prove the conversation diverged.
    // ACP already replayed it. The caller needs each range to verify the prefix.
    return { thread, version, turnCount: history.turns.length, turns: history.turns };
  });
}

function finalMessage(turn) {
  const last = turn?.items.findLast((item) => item.type !== "reasoning");
  return last?.type === "agentMessage" && last.text?.trim() ? last : null;
}

// A completed prompt can end at a tool event on the live stream. Reuse the
// same ACP connection once, without sending another prompt or replaying IPC.
async function recoverFinalMessage(client, sessionId, cwd, history, localStart, steerCount) {
  const live = history.turns.slice(localStart);
  const start = history.count - live.length;
  const replay = transcript(start);
  client.onUpdate = (event) => {
    if (event.sessionId === sessionId) replay.append(event.update);
  };
  try {
    await client.request("session/load", { sessionId, cwd, mcpServers: [] });
    const saved = replay.turns.at(-1);
    if (steerCount) {
      // The CLI may group consecutive user chunks differently on disk.
      // Use its actual turn boundaries for subsequent incremental pulls.
      const questions = (turns) => turns.map((turn) => turn.items[0].content[0].text).join("").replace(/\r?\n/g, "");
      if (replay.count <= start || replay.turns.length > 1 + steerCount || !finalMessage(saved)
        || questions(replay.turns) !== questions(live)) return;
      history.turns.splice(localStart, live.length, ...replay.turns);
      return true;
    }
    if (replay.count !== history.count || saved?.items[0]?.content[0]?.text !== live[0].items[0].content[0].text) return;
    const reply = finalMessage(saved);
    if (reply) {
      const turn = history.turns.at(-1);
      turn.items.push({ ...reply, id: turn.id + ":" + turn.items.length });
    }
  } finally {
    client.onUpdate = null;
  }
}

function runAntigravity(request, options) {
  const { selected, cwd, onUpdate } = options;
  const modelId = selected.variants[request.effort || selected.defaultReasoningEffort || ""];
  if (!modelId) throw new Error("Unsupported Antigravity model or effort");
  const history = transcript();
  let live = false;
  let sessionId = request.sessionId;
  return withClient({
    ...options, permission: request.permission,
    // One ACP process per send. Apply the current project before new,
    // resume or load so all three paths see the same workspace.
    acpArgs: (options.additionalDirectories || []).flatMap((dir) => ["--add-dir", dir]),
    onUpdate(event) {
      if (event.sessionId !== sessionId) return;
      if (live && event.update?.sessionUpdate === "user_message_chunk") return;
      history.append(event.update);
      if (live) onUpdate?.(event);
    },
  }, async (client, prompt) => {
    let session;
    let previous;
    let appendOnly = false;
    if (sessionId && request.nativeVersion && Number.isSafeInteger(request.nativeCount) && request.nativeCount > 0) {
      previous = await sessionsFor(client, sessionId);
      appendOnly = sessionVersion(previous) === request.nativeVersion;
    }
    if (!sessionId) {
      session = await client.createSession({ cwd });
    } else if (request.nativeHistory) {
      session = await client.loadImported(sessionId, cwd, request.nativeHistory);
      history.resume(request.nativeHistory.length);
    } else if (appendOnly) {
      // The visible timeline already has this exact revision. Avoid replaying
      // a long session through ACP and Electron for every message.
      history.resume(request.nativeCount);
      session = await client.resumeSession({ sessionId, cwd });
    } else {
      session = await client.request("session/load", { sessionId, cwd, mcpServers: [] });
      if (request.latestOnly && Number.isSafeInteger(request.nativeCount) && request.nativeCount !== history.count) {
        throw new Error("The Antigravity session changed before sending. Reopen the chat.");
      }
    }
    sessionId ||= session.sessionId;
    if (!SESSION_ID.test(sessionId)) throw new Error("Invalid Antigravity session ID");
    // The native list can expose this session before its first answer arrives.
    if (!request.sessionId && request.latestOnly) onUpdate?.({ createdSessionId: sessionId });
    client.sessionId = sessionId;
    if (!session.models?.availableModels?.some((entry) => entry.modelId === modelId)) {
      throw new Error("Model unavailable in this Antigravity session. Refresh the model list.");
    }
    await client.request("session/set_model", { sessionId, modelId });
    const modeId = request.planMode ? "plan" : request.permission === "full" ? "auto"
      : request.permission === "approve" ? "accept-edits" : "default";
    await client.request("session/set_mode", { sessionId, modeId });
    const localStart = history.turns.length;
    history.question(request.prompt);
    live = true;
    if (request.handoff) onUpdate?.({ handoffReady: true });
    const { stopReason, steerCount = 0 } = await prompt(sessionId, request.prompt, (text) => history.question(text));
    if (stopReason === "cancelled") history.turns.at(-1).status = "interrupted";
    // A just-created session may not be indexed yet. Missing metadata only
    // disables the resume optimization, never retry a successful prompt.
    const page = await client.request("session/list").catch(() => null);
    const row = page?.sessions?.find((entry) => entry.sessionId === sessionId);
    let verified = !steerCount;
    if (stopReason === "end_turn" && (steerCount || !finalMessage(history.turns.at(-1)))) {
      const recovered = await recoverFinalMessage(client, sessionId, cwd, history, localStart, steerCount).catch(() => false);
      if (recovered) verified = true;
      const latest = history.turns.at(-1);
      if (!finalMessage(latest)) {
        latest.status = "failed";
        latest.error = { message: "Antigravity finished without returning a final answer." };
      }
    }
    const version = !verified || history.turns.at(-1).status === "failed" ? undefined : sessionVersion(row);
    const title = row?.title || history.title || previous?.title || history.turns[0].items[0].content[0].text.split("\n")[0].slice(0, 80);
    const thread = threadFor({ sessionId, title, cwd, updatedAt: new Date().toISOString() });
    return {
      runtime: "antigravity", sessionId, thread, turnCount: history.count, appendOnly,
      version: version === request.nativeVersion ? undefined : version,
      ...(steerCount && { steerCount }),
      turns: request.latestOnly ? history.turns.slice(localStart) : history.turns,
    };
  });
}

module.exports = { parseModels, parseUsage, listAntigravitySessions, readAntigravitySession, runAntigravity };
