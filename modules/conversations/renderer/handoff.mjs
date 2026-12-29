import { digestRange, nativeDigest, verifyRange } from "./continuity.mjs";
import { composerDraftKey, readComposerDraft, writeComposerDraft } from "./composer-drafts.mjs";
import { boundary, legacyEnd, marker, receiver, turnStamp } from "./pull.mjs";
import { createLocalSync } from "./local-sync.mjs";

// The original thread remains the sidebar, navigation and archive identity.
export const HANDOFF_KEY = "community.handoffs";
const agents = ["codex", "claude", "kimi", "antigravity"];

function validSession(runtime, id) {
  if (!agents.includes(runtime) || typeof id !== "string" || !id || Object.hasOwn(Object.prototype, id)) return false;
  return runtime === "codex" ? !id.includes(":")
    : agents.includes(runtime) && id.startsWith(`${runtime}:`) && id.length > runtime.length + 1;
}

function validRanges(link) {
  let at = 0;
  const ends = new Map();
  const latest = {};
  for (const part of [link.base, ...link.hops]) {
    const { runtime, sessionId, count, tail } = part;
    const seeded = part.seedDigest != null;
    if (part.nativeSync != null && (part.nativeSync !== true || part === link.base || seeded
      || part.offset > at || (runtime === "codex" && !part.codexContext))) return false;
    if (part.codexContext && (runtime !== "codex" || part === link.base || (!part.nativeSync && sessionId === link.base.sessionId)
      || part.codexContext !== true || part.offset !== (ends.get(sessionId) ?? 0))) return false;
    if (seeded && (part === link.base || link.origin !== "codex" || runtime === "codex"
      || ends.has(sessionId) || !at || part.offset !== at || !Number.isSafeInteger(part.seedDigest))) return false;
    if (!validSession(runtime, sessionId) || part.at !== at || !Number.isSafeInteger(part.offset)
      || part.offset < 0 || (!seeded && (ends.has(sessionId) ? part.offset < ends.get(sessionId) : part.offset !== 0 && !part.nativeSync))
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
  if (link.cursors && (Array.isArray(link.cursors) || typeof link.cursors !== "object")) return false;
  for (const [runtime, cursor] of Object.entries(link.cursors || {})) {
    if (!cursor || !validSession(runtime, cursor.sessionId)
      || !Number.isSafeInteger(cursor.through) || cursor.through < 1 || cursor.through > at
      || !Number.isSafeInteger(cursor.count) || cursor.count < 0 || cursor.count > cursor.through
      || (runtime !== "codex" && !cursor.count)
      || (runtime === "codex" ? cursor.count !== (ends.get(cursor.sessionId) || 0)
        : cursor.count < (ends.get(cursor.sessionId) || 0))
      || (runtime === link.active && cursor.through !== at)
      || (cursor.digest != null && !Number.isSafeInteger(cursor.digest))) return false;
    latest[runtime] = cursor.sessionId;
  }
  return (!link.active || (agents.includes(link.active) && !!link.cursors?.[link.active]))
    && Object.keys(latest).length === Object.keys(link.sessions).length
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
    const branch = !!link?.parent;
    if (!validSession(origin, root) || !sessions || !Array.isArray(hops)
      || (!branch && !hops.length && !(base && link.active))) continue;
    if (branch && (!base || !Number.isInteger(link.shared) || link.shared < 0 || link.shared > hops.length
      || !/^(?:(?:claude|kimi|antigravity):)?branch-[0-9a-f-]{36}$/.test(root)
      || typeof link.parent !== "string" || link.parent === root || typeof link.cwd !== "string"
      || (link.shared ? hops[link.shared - 1]?.at + hops[link.shared - 1]?.count : base.count) !== link.cut)) continue;
    if (Object.entries(sessions).some(([agent, id]) => !validSession(agent, id))) continue;
    if (hops.some((hop) => !agents.includes(hop?.runtime) || !sessions[hop.runtime]
      || !/^[0-9a-f-]{36}$/.test(hop.id)) || new Set(hops.map((hop) => hop.id)).size !== hops.length) continue;
    if (base ? base.runtime !== origin || (!branch && base.sessionId !== root) || !validRanges(link) : sessions[origin] !== root) continue;
    const ids = branch ? [root, ...new Set([...hops.slice(link.shared), ...Object.values(link.cursors || {})]
      .map((p) => p.sessionId))] : [...nativeSessions(link).keys()];
    if (branch && [base, ...hops.slice(0, link.shared)].some((p) => ids.includes(p.sessionId))) continue;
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
    // Some transports append steering to the same text block. Remove just
    // the registered handoff, keeping subsequent user input on replay.
    const footer = "[End community handoff " + match[1] + "]";
    const end = part.text.indexOf(footer, match.index);
    const suffix = end === -1 ? part.text.slice(match.index).trimStart().split(/\r?\n/).slice(3).join("\n").trim()
      : part.text.slice(end + footer.length).trim();
    return { ...part, text: [part.text.slice(0, match.index).trimEnd(), suffix].filter(Boolean).join("\n") };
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

// 0.3.2 could hash only the reply when turn/completed omitted the user item.
// Recover that specific one-turn record only if its original marker, native
// turn ID and entire reply still match. Leave native files untouched.
function recoverCodexDigests(link, histories) {
  let repaired;
  for (const [i, part] of link.hops.entries()) {
    if (part.runtime !== "codex" || part.codexContext || !part.coverage || part.count !== 1 || part.digest == null) continue;
    const turn = histories.get(part.sessionId)?.turns?.[part.offset];
    if (!turn || turn.id !== part.tail || boundary(turn) !== part.id
      || !turn.items.find((item) => item.type === "userMessage")?.content?.some((p) =>
        p.type === "text" && p.text?.includes("[End community handoff " + part.id + "]"))) continue;
    const answer = { items: turn.items.filter((item) => item.type === "agentMessage") };
    if (digestRange([answer], 0, 1) !== part.digest) continue;
    repaired ??= [...link.hops];
    repaired[i] = { ...part, digest: digestRange([turn], 0, 1) };
  }
  return repaired ? { ...link, hops: repaired } : link;
}

async function replayHandoffs(link, histories, missing) {
  const result = [];
  for (const part of [link.base, ...link.hops]) {
    const { runtime, sessionId, count, tail, id } = part;
    const history = histories.get(sessionId);
    const turns = history?.turns;
    const offset = part.offset - (history?.skipped || 0);
    if (!turns || (count && turnStamp(runtime, turns[offset + count - 1]) !== tail)
      || (part.digest != null && part.digest !== await verifyRange(turns, offset, count))
      || (part.seedDigest == null && !part.nativeSync && !part.codexContext && id && boundary(turns[offset]) !== id)) {
      missing.add(runtime);
      continue;
    }
    for (let i = offset; i < offset + count; i++) {
      const turn = turns[i];
      const items = part.nativeSync || part.codexContext ? turn.items
        : (turn.items || []).map((item) => displayItem(item, (key) => key === id));
      // Positional IDs like kimi-turn:1 repeat across sessions.
      const turnId = runtime === "codex" ? turn.id : `${sessionId}/${turn.id}`;
      result.push({ ...turn, id: turnId, runtime, threadId: sessionId, items, nativeStamp: turnStamp(runtime, turn),
        ...(id && i === offset && { nativeDigest: nativeDigest(turn) }) });
      if ((i - offset) % 512 === 511) await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }
  return result;
}

export function canSwitchAgent(state) {
  const id = state.activeThreadId;
  if (!id) return true;
  const conv = state.conversations[id];
  return !!conv?.loaded && !conv.readOnly && !conv.loading && !conv.activeTurnId && !conv.syncing
    && !id.startsWith("local-thread:") && !state.queue.some((item) => item.threadId === id);
}

export function activeCodexId(state) {
  const root = state.activeThreadId;
  if (!root || state.runtime !== "codex" || root.startsWith("local-thread:")) return null;
  const link = state.handoffs[root];
  if (link && state.conversations?.[root]?.handoffTarget) return null;
  if (link) return receiver(link, "codex")?.sessionId || null;
  return validSession("codex", root) ? root : null;
}

const lists = Object.fromEntries(agents.map((id) => [id, id === "codex" ? "threads" : id + "Threads"]));

export function createHandoffSlice(set, get, { api, stored, persist, branchRow }) {
  function record(root, link, operation, action) {
    if (!api.conversationJournal) return persist(HANDOFF_KEY, get().handoffs);
    api.conversationJournal({ action, root, link, operation }).catch((error) => {
      get()._mutateConv(root, (conv) => ({ ...conv, readOnly: true }));
      get().toast("Could not save the conversation receipt. Reload before continuing. " + error.message, "error");
    });
  }
  return {
    ...readHandoffs(stored(HANDOFF_KEY, {})),
    ...createLocalSync(set, get, {
      api, validSession,
      async save(root, link, operation, runtime, id) {
        if (api.conversationJournal) {
          // A transport failure must never trigger another native append.
          const commit = () => api.conversationJournal({ action: "commit", operation, root, link });
          await commit().catch(commit);
        }
        const handoffs = { ...get().handoffs, [root]: link };
        if (!api.conversationJournal) persist(HANDOFF_KEY, handoffs);
        const key = lists[runtime];
        set((s) => ({
          handoffs,
          ...(id !== root && {
            sessionOwners: { ...s.sessionOwners, [id]: root },
            [key]: s[key].filter((row) => row.id !== id),
          }),
        }));
      },
    }),
    // Codex can emit turn/started before the turn/start promise settles.
    pendingCodex: {},
    async pullReplyToParent(turn) {
      const state = get();
      const root = state.activeThreadId;
      const link = state.handoffs[root];
      const parent = link?.parent;
      const pos = state.conversations[root]?.turns.indexOf(turn);
      if (!parent || !(pos >= link.cut) || turn.status !== "completed" || state.isChatHidden(parent)
        || state.conversations[parent]?.activeTurnId) {
        throw new Error("The source chat is unavailable or busy");
      }
      const text = turn.items.findLast((i) => i.type === "agentMessage" && i.phase !== "commentary")?.text;
      if (!text) throw new Error("No final reply to bring back");
      const key = composerDraftKey(parent);
      const draft = readComposerDraft(globalThis.localStorage, key);
      const agent = { kimi: "Kimi Code", claude: "Claude Code", antigravity: "Antigravity", codex: "Codex" }[turn.runtime];
      const zh = state.ui.language.startsWith("zh");
      const label = "[" + agent + " · " + (zh ? "分支 " : "Branch ") + link.number + " · "
        + (zh ? "第 " + (pos + 1) + " 轮" : "Turn " + (pos + 1)) + "]";
      if (!draft.text.includes(label)) {
        const quote = label + "\n" + text.split("\n").map((line) => "> " + line).join("\n");
        writeComposerDraft(globalThis.localStorage, key, { ...draft, text: [draft.text, quote].filter(Boolean).join("\n\n") });
        if (!readComposerDraft(globalThis.localStorage, key).text.includes(label)) throw new Error("Could not save the draft");
      }
      await state.openThread(parent);
    },
    async forkConversation(turn = get().activeConversation()?.turns.at(-1), worktree) {
      const state = get();
      const parent = state.activeThreadId;
      if (!canSwitchAgent(state) || turn?.status !== "completed") throw new Error("Finish this turn before branching");
      const current = state.conversations[parent];
      const pos = current.turns.indexOf(turn);
      if (pos < 0) throw new Error("The conversation changed. Reopen the selected reply.");
      const old = state.handoffs[parent];
      const origin = old?.origin || current.thread?.runtime || agents.find((r) => parent.startsWith(r + ":")) || "codex";
      const end = pos + 1;
      const root = (origin === "codex" ? "" : origin + ":") + "branch-" + crypto.randomUUID();
      const parts = old ? [old.base, ...old.hops] : [{ runtime: origin, sessionId: parent, at: 0, offset: 0, count: end }];
      const [base, ...hops] = await Promise.all(parts.filter((part) => part.at < end).map(async (part) => {
        const count = Math.min(part.count, end - part.at);
        const tail = current.turns[part.at + count - 1];
        return {
          at: part.at, offset: part.offset, count, runtime: part.runtime, sessionId: part.sessionId,
          ...(part.id && { id: part.id }),
          ...(part.codexContext && { codexContext: true }),
          ...(part.nativeSync && { nativeSync: true }),
          ...(part.seedDigest != null && { seedDigest: part.seedDigest }),
          tail: tail?.nativeStamp || turnStamp(part.runtime, tail),
          digest: count === part.count && part.digest != null ? part.digest : await verifyRange(current.turns, part.at, count),
        };
      }));
      if (get().isChatHidden(parent) || get().conversations[parent]?.turns !== current.turns) {
        throw new Error("The conversation changed while branching");
      }
      const sessions = Object.fromEntries([base, ...hops].map((p) => [p.runtime, p.sessionId]));
      const link = {
        origin, base, hops, sessions, parent, shared: hops.length, cut: end,
        number: 1 + Object.values(state.handoffs).filter((item) => item.parent === parent).length,
        cwd: worktree || current.thread?.cwd || "", updatedAt: Math.floor(Date.now() / 1000), revision: crypto.randomUUID(),
      };
      const thread = branchRow(root, link, state.sidebarEdits.threadNames[parent] || current.thread?.name, state.ui.language);
      const key = lists[origin];
      if (api.conversationJournal) await api.conversationJournal({ action: "branch", operation: link.revision, root, link });
      if (!worktree) get().bindWorkspace(root, state.workspaceId({ id: parent, cwd: link.cwd }));
      const handoffs = { ...get().handoffs, [root]: link };
      if (!api.conversationJournal) persist(HANDOFF_KEY, handoffs);
      set((s) => ({
        handoffs, [key]: [thread, ...s[key]],
        conversations: { ...s.conversations, [root]: { thread, loaded: true, turns: current.turns.slice(0, end), activeTurnId: null } },
      }));
      if (get().activeThreadId === parent) await get().openThread(root);
      return root;
    },

    completeCodexHandoff(root, turn) {
      const current = get().handoffs[root];
      const last = current?.hops.at(-1);
      if (last?.runtime !== "codex" || last.tail !== turn.id || !last.operation) return;
      const part = { ...last, status: turn.status, digest: turn.items?.length && (last.count === 1 || last.priorDigest != null)
        ? digestRange([turn], 0, 1, last.priorDigest) : undefined };
      delete part.priorDigest;
      delete part.priorCursorDigest;
      const operation = part.operation;
      delete part.operation;
      const cursor = current.cursors?.codex;
      const link = { ...current, hops: [...current.hops.slice(0, -1), part], revision: crypto.randomUUID(),
        ...(cursor && { cursors: { ...current.cursors, codex: {
          ...cursor, through: part.at + part.count, count: part.offset + part.count,
          digest: turn.items?.length && (cursor.count === 1 || last.priorCursorDigest != null)
            ? digestRange([turn], 0, 1, last.priorCursorDigest) : undefined,
        } } }),
      };
      set({ handoffs: { ...get().handoffs, [root]: link } });
      record(root, link, operation, "commit");
    },
    finishHandoff(root, plan, id, turn, version, added = 1, received) {
      const state = get();
      const current = state.handoffs[root];
      const { base, segment, sessionId } = plan;
      const { runtime } = segment;
      const last = current?.hops.at(-1);
      const tail = turnStamp(runtime, turn);
      if (!tail || !validSession(runtime, id) || (sessionId && id !== sessionId)
        || (!sessionId && (id === root || id === base.sessionId || state.sessionOwners[id] || state.handoffs[id]))) {
        throw new Error("The agent returned an unexpected session or turn");
      }
      const hops = current?.hops || [];
      const append = segment.count === 0;
      if (append ? segment.at !== (last || base).at + (last || base).count : segment !== last) {
        throw new Error("The conversation changed during the handoff");
      }
      const part = { ...segment, sessionId: id, count: segment.count + added, tail, version };
      if (runtime === "codex") {
        part.operation = plan.operation;
        part.priorDigest = part.digest;
        part.priorCursorDigest = plan.cursor.digest;
        delete part.digest;
      } else {
        part.digest = digestRange(received, received.length - added, added, segment.digest);
        part.status = turn.status;
      }
      // An accepted Codex turn already owns a slot on disk. A restart while
      // streaming must retain this range even though its final hash is pending.
      const cursor = {
        ...plan.cursor, through: part.at + part.count, count: part.offset + part.count, version,
        digest: runtime === "codex" ? undefined : digestRange(received, received.length - added, added, plan.cursor.digest),
      };
      const link = {
        ...current, origin: base.runtime, base, revision: crypto.randomUUID(), updatedAt: Math.floor(Date.now() / 1000),
        active: runtime, cursors: { ...current?.cursors, [runtime]: cursor },
        sessions: { [base.runtime]: base.sessionId, ...current?.sessions, [runtime]: id },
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
      record(root, link, plan.operation, runtime === "codex" ? "accept" : "commit");
    },

    async openLinkedThread(root, link) {
      const existing = get().conversations[root];
      const runtime = existing?.runRuntime || existing?.syncing || link.active || link.hops.at(-1)?.runtime || link.origin;
      get()._restoreComposer(root, runtime);
      if (existing?.loaded || existing?.loading) return;
      const summary = get()[lists[link.origin]].find((thread) => thread.id === root);
      get()._mutateConv(root, (conv) => ({ ...conv, thread: summary, loading: true, error: null }));
      const histories = new Map();
      const missing = new Set();
      let thread = link.parent ? summary || branchRow(root, link, null, get().ui.language) : null;
      // Each destination may contain the entire branch so far. Verify and
      // discard duplicate prefixes immediately. Bound concurrent CLI loads.
      const seeds = new Map(link.hops.filter((hop) => hop.seedDigest != null).map((hop) => [hop.sessionId, hop]));
      const sessions = nativeSessions(link).entries();
      async function loadSession(id, agent) {
        try {
          const result = agent === "codex"
            ? await api.rpc("thread/read", { threadId: id, includeTurns: true })
            : await api[agent + "HistoryRead"](id);
          if (result?.thread?.id !== id || result.thread.archived || result.thread.deleted) throw new Error();
          const { turns, ...info } = result.thread;
          if (id === root) thread = { ...summary, ...info, runtime: agent };
          const raw = turns || result.turns || [];
          const cursor = link.cursors?.[agent];
          if (cursor?.sessionId === id && cursor.digest != null &&
            await verifyRange(raw, 0, cursor.count) !== cursor.digest) throw new Error("Native history changed");
          const seed = seeds.get(id);
          if (seed && await verifyRange(raw, 0, seed.offset) !== seed.seedDigest) throw new Error("Native history changed");
          histories.set(id, {
            turns: seed ? raw.slice(seed.offset) : raw, skipped: seed?.offset, version: result.version,
          });
        } catch {
          missing.add(agent);
        }
      }
      async function loadNext() {
        for (const [id, agent] of sessions) {
          if (!get().conversations[root]?.loading) return;
          await loadSession(id, agent);
        }
      }
      await Promise.all([loadNext(), loadNext()]);
      if (get().isChatHidden(root) || !get().conversations[root]?.loading) return;
      const indexed = link.base ? recoverCodexDigests(link, histories) : upgradeLink(link, histories);
      if (!indexed) missing.add(link.origin);
      else if (indexed !== link) set((s) => ({ handoffs: { ...s.handoffs, [root]: indexed } }));
      const turns = indexed ? await replayHandoffs(indexed, histories, missing) : [];
      if (get().isChatHidden(root) || !get().conversations[root]?.loading) return;
      const active = turns.findLast((turn) => turn.status === "inProgress");
      get()._mutateConv(root, (conv) => ({
        ...conv, thread: thread || summary, turns, loading: false, loaded: !!thread && !missing.size,
        activeTurnId: active?.id || null, runRuntime: active?.runtime,
        error: !thread ? "Could not load the original chat" : missing.size
          ? "Some source history is missing or changed. Sending is paused." : null,
      }));
      if (missing.size) get().toast(`Could not load history for ${[...missing].join(", ")}`, "warn");
    },
  };
}
