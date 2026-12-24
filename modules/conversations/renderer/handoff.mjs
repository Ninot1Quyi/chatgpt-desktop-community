import { boundary, legacyEnd, marker, turnStamp } from "./pull.mjs";

// The original thread remains the sidebar, navigation and archive identity.
export const HANDOFF_KEY = "community.handoffs";
const agents = ["codex", "claude", "kimi", "antigravity"];

function validSession(runtime, id) {
  if (typeof id !== "string" || !id || Object.hasOwn(Object.prototype, id)) return false;
  return runtime === "codex" ? !id.includes(":")
    : agents.includes(runtime) && id.startsWith(`${runtime}:`) && id.length > runtime.length + 1;
}

function validRanges(link) {
  let at = 0;
  const ends = new Map();
  const latest = {};
  for (const part of [link.base, ...link.hops]) {
    const { runtime, sessionId, count, tail } = part;
    if (!validSession(runtime, sessionId) || part.at !== at || !Number.isSafeInteger(part.offset)
      || (ends.has(sessionId) ? part.offset < ends.get(sessionId) : part.offset !== 0)
      || !Number.isSafeInteger(count) || count < (part === link.base ? 0 : 1)
      || (count && (typeof tail !== "string" || !tail))) return false;
    if (part.remaining) {
      let end = 0;
      if (!Array.isArray(part.remaining)) return false;
      for (const interval of part.remaining) {
        if (!Array.isArray(interval) || interval.length !== 2 || !interval.every(Number.isSafeInteger)
          || interval[0] < end || interval[0] >= interval[1] || interval[1] > at) return false;
        end = interval[1];
      }
    }
    latest[runtime] = sessionId;
    ends.set(sessionId, part.offset + count);
    at += count;
  }
  return Object.keys(latest).length === Object.keys(link.sessions).length
    && Object.entries(latest).every(([runtime, id]) => link.sessions[runtime] === id);
}

function nativeSessions(link) {
  // A fork keeps both native sessions for replay, but only the newest resumes.
  const sessions = new Map(Object.entries(link.sessions).map(([agent, id]) => [id, agent]));
  if (link.base) {
    sessions.set(link.base.sessionId, link.origin);
    for (const hop of link.hops) sessions.set(hop.sessionId, hop.runtime);
  }
  return sessions;
}

export function readHandoffs(value) {
  const handoffs = {};
  const sessionOwners = {};
  const used = new Set();
  for (const [root, link] of Object.entries(value || {})) {
    const { base, sessions, hops, origin } = link || {};
    if (!validSession(origin, root) || !sessions || !Array.isArray(hops) || !hops.length) continue;
    if (Object.entries(sessions).some(([agent, id]) => !validSession(agent, id))) continue;
    if (hops.some((hop) => !agents.includes(hop?.runtime) || !sessions[hop.runtime]
      || !/^[0-9a-f-]{36}$/.test(hop.id)) || new Set(hops.map((hop) => hop.id)).size !== hops.length) continue;
    if (base ? base.runtime !== origin || base.sessionId !== root || !validRanges(link) : sessions[origin] !== root) continue;
    const ids = [...nativeSessions(link).keys()];
    if (ids.some((id) => used.has(id))) continue;
    handoffs[root] = link;
    for (const id of ids) {
      used.add(id);
      if (id !== root) sessionOwners[id] = root;
    }
  }
  return { handoffs, sessionOwners };
}

// Remove only boundaries registered for this chat. A user can still quote
// unrelated prompts. Do not mutate native items shared with the transport.
export function displayItem(item, acceptBoundary) {
  if (item?.type !== "userMessage" || !Array.isArray(item.content)) return item;
  let changed = false;
  const content = item.content.map((part) => {
    if (part.type !== "text" || typeof part.text !== "string") return part;
    const match = marker.exec(part.text);
    if (!match || !acceptBoundary(match[1])) return part;
    changed = true;
    return { ...part, text: part.text.slice(0, match.index).trimEnd() };
  });
  return changed ? { ...item, content } : item;
}

// Old preferences only recorded prompt markers. Recover their positions once
// from the native histories, then freeze them on the next successful send.
function upgradeLink(link, histories) {
  const base = { runtime: link.origin, sessionId: link.sessions[link.origin], offset: 0 };
  const hops = link.hops.map(({ runtime, id }) => ({ runtime, id, sessionId: link.sessions[runtime] }));
  const parts = [base, ...hops];
  for (const [runtime, id] of Object.entries(link.sessions)) {
    const turns = histories.get(id)?.turns;
    if (!turns) return null;
    let offset = 0;
    let prior;
    for (const part of parts.filter((part) => part.runtime === runtime)) {
      if (part.id) {
        while (offset < turns.length && boundary(turns[offset]) !== part.id) offset++;
        if (offset >= turns.length || (!prior && offset)) return null;
        part.offset = offset;
      }
      if (prior) prior.count = offset - prior.offset;
      prior = part;
      offset++;
    }
    if (!prior) return null;
    prior.count = turns.length - prior.offset;
  }
  let at = 0;
  for (const [i, part] of parts.entries()) {
    const { turns, version } = histories.get(part.sessionId);
    const next = parts[i + 1];
    if (next) part.count = legacyEnd(turns, part, histories.get(next.sessionId).turns[next.offset]) - part.offset;
    part.at = at;
    part.tail = turnStamp(part.runtime, turns[part.offset + part.count - 1]);
    if (part.offset + part.count === turns.length) part.version = version;
    at += part.count;
  }
  const indexed = { ...link, base, hops };
  return validRanges(indexed) ? indexed : null;
}

function replayHandoffs(link, histories, missing) {
  const result = [];
  for (const part of [link.base, ...link.hops]) {
    const { runtime, sessionId, offset, count, tail, id } = part;
    const turns = histories.get(sessionId)?.turns;
    if (!turns || (count && turnStamp(runtime, turns[offset + count - 1]) !== tail)
      || (id && boundary(turns[offset]) !== id)) {
      missing.add(runtime);
      continue;
    }
    for (let i = offset; i < offset + count; i++) {
      const turn = turns[i];
      const items = (turn.items || []).map((item) => displayItem(item, (key) => key === id));
      // Positional IDs like kimi-turn:1 repeat across sessions.
      const turnId = runtime === "codex" ? turn.id : `${sessionId}/${turn.id}`;
      result.push({ ...turn, id: turnId, runtime, threadId: sessionId, items });
    }
  }
  return result;
}

export function canSwitchAgent(state) {
  const id = state.activeThreadId;
  if (!id) return true;
  const conv = state.conversations[id];
  return !!conv?.loaded && !conv.readOnly && !conv.loading && !conv.activeTurnId
    && !id.startsWith("local-thread:") && !state.queue.some((item) => item.threadId === id);
}

export function activeCodexId(state) {
  const root = state.activeThreadId;
  if (!root || state.runtime !== "codex" || root.startsWith("local-thread:")) return null;
  return state.handoffs[root]?.sessions.codex || (validSession("codex", root) ? root : null);
}

const lists = Object.fromEntries(agents.map((id) => [id, id === "codex" ? "threads" : id + "Threads"]));

export function createHandoffSlice(set, get, { api, stored, persist }) {
  return {
    ...readHandoffs(stored(HANDOFF_KEY, {})),
    // Codex can emit turn/started before the turn/start promise settles.
    pendingCodex: {},
    finishHandoff(root, plan, id, turn, version, added = 1) {
      const state = get();
      const current = state.handoffs[root];
      const { base, segment, sessionId } = plan;
      const { runtime } = segment;
      const last = current?.hops.at(-1);
      const tail = turnStamp(runtime, turn);
      if (!tail || !validSession(runtime, id) || (sessionId && id !== sessionId)
        || (!sessionId && (id === root || state.sessionOwners[id] || state.handoffs[id]))) {
        throw new Error("The agent returned an unexpected session or turn");
      }
      const hops = current?.hops || [];
      const append = segment.count === 0;
      if (append ? segment.at !== (last || base).at + (last || base).count : segment !== last) {
        throw new Error("The conversation changed during the handoff");
      }
      const part = { ...segment, sessionId: id, count: segment.count + added, tail, version };
      const link = {
        origin: base.runtime, base,
        sessions: { [base.runtime]: root, ...current?.sessions, [runtime]: id },
        hops: [...(append ? hops : hops.slice(0, -1)), part],
      };
      const handoffs = { ...state.handoffs, [root]: link };
      const key = lists[runtime];
      set({
        handoffs,
        ...(id !== root && !sessionId && {
          sessionOwners: { ...state.sessionOwners, [id]: root },
          [key]: state[key].filter((row) => row.id !== id),
        }),
      });
      persist(HANDOFF_KEY, handoffs);
    },

    async openLinkedThread(root, link) {
      const existing = get().conversations[root];
      const runtime = existing?.runRuntime || link.hops.at(-1).runtime;
      get()._restoreComposer(root, runtime);
      if (existing?.loaded || existing?.loading) return;
      const summary = get()[lists[link.origin]].find((thread) => thread.id === root);
      get()._mutateConv(root, (conv) => ({ ...conv, thread: summary, loading: true, error: null }));
      const histories = new Map();
      const missing = new Set();
      let thread;
      await Promise.all([...nativeSessions(link)].map(async ([id, agent]) => {
        try {
          const result = agent === "codex"
            ? await api.rpc("thread/read", { threadId: id, includeTurns: true })
            : await api[agent + "HistoryRead"](id);
          if (result?.thread?.id !== id || result.thread.archived || result.thread.deleted) throw new Error();
          const { turns, ...info } = result.thread;
          if (id === root) thread = { ...summary, ...info, runtime: agent };
          histories.set(id, { turns: turns || result.turns || [], version: result.version });
        } catch {
          missing.add(agent);
        }
      }));
      if (get().isChatHidden(root) || !get().conversations[root]?.loading) return;
      const indexed = link.base ? link : upgradeLink(link, histories);
      if (!indexed) missing.add(link.origin);
      else if (indexed !== link) set((s) => ({ handoffs: { ...s.handoffs, [root]: indexed } }));
      const turns = indexed ? replayHandoffs(indexed, histories, missing) : [];
      const active = turns.findLast((turn) => turn.status === "inProgress");
      get()._mutateConv(root, (conv) => ({
        ...conv, thread: thread || summary, turns, loading: false, loaded: !!thread && !missing.size,
        activeTurnId: active?.id || null, runRuntime: active?.runtime,
        error: thread ? null : "Could not load the original chat",
      }));
      if (missing.size) get().toast(`Could not load history for ${[...missing].join(", ")}`, "warn");
    },
  };
}
