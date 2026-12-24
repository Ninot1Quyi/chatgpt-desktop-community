const lists = { codex: "threads", claude: "claudeThreads", kimi: "kimiThreads", antigravity: "antigravityThreads" };

export function historyRuntime(id) {
  const prefix = id?.split(":", 1)[0];
  return id?.includes(":") && Object.hasOwn(lists, prefix) ? prefix : "codex";
}

// Keep a linked chat intact. Re-enable its sources to replay the full history.
export function hasChatProviders(id, providers, handoffs) {
  if (!providers || id?.startsWith("local-thread:")) return true;
  if (providers[historyRuntime(id)] !== "enabled") return false;
  const link = handoffs?.[id];
  return !link || Object.keys(link.sessions).every((agent) => providers[agent] === "enabled");
}

export function belongsToHistory(thread, runtime) {
  if (!thread?.id || historyRuntime(thread.id) !== runtime) return false;
  if (thread.runtime && thread.runtime !== runtime) return false;
  if (typeof thread.source === "string" && Object.hasOwn(lists, thread.source) && thread.source !== runtime) return false;
  return !thread.source?.subAgent && !thread.isSidechain && !thread.deleted && !thread.deletedAt
    && !thread.archived && !thread.archivedAt && !["archived", "deleted"].includes(thread.status?.type);
}

// Resolve IDs against the original lists on demand. A local archive must not
// revive a deleted source session or duplicate a native Codex archive.
export function branchRow(root, link, title, language = "en") {
  const zh = language.startsWith("zh");
  const branch = (zh ? "分支 " : "Branch ") + (link.number || 1);
  return { id: root, runtime: link.origin, source: link.origin, forkedFromId: link.parent,
    name: branch + " · " + (title || (zh ? "第 " + link.cut + " 轮" : "Turn " + link.cut)), cwd: link.cwd, updatedAt: link.updatedAt };
}

export async function archivedHistory(api, entries, runtime, { signal, onPreview, handoffs } = {}) {
  const remaining = new Set(Object.keys(entries).filter((id) =>
    entries[id] === "archived" && historyRuntime(id) === runtime));
  const rows = new Map();
  const snapshot = () => [...rows.values()].sort((a, b) => b.updatedAt - a.updatedAt);
  function add(row, nativeArchive) {
    if (!nativeArchive && rows.has(row.id)) return;
    rows.set(row.id, {
      id: row.id, name: row.name || (row.preview || "").split("\n", 1)[0].trim(),
      cwd: row.cwd || "", updatedAt: row.updatedAt || 0, nativeArchive,
    });
  }
  async function codex(archived) {
    const seen = new Set();
    let cursor;
    while (!signal?.aborted && (archived || remaining.size) && !seen.has(cursor)) {
      seen.add(cursor);
      const page = await api.rpc("thread/list", {
        sortKey: "updated_at", archived, limit: 100, useStateDbOnly: true, ...(cursor ? { cursor } : {}),
      });
      if (signal?.aborted) return;
      for (const row of page?.data || []) {
        if (!row.id || historyRuntime(row.id) !== "codex" || entries[row.id] === "removed") continue;
        if (row.runtime && row.runtime !== "codex") continue;
        if (typeof row.source === "string" && Object.hasOwn(lists, row.source) && row.source !== "codex") continue;
        if (!archived && (!remaining.has(row.id) || !belongsToHistory(row, "codex"))) continue;
        remaining.delete(row.id);
        add(row, archived);
      }
      if (!cursor && rows.size) onPreview?.(snapshot());
      cursor = page?.nextCursor;
      if (!cursor) break;
    }
  }
  async function external() {
    if (!remaining.size || signal?.aborted) return;
    const result = await api[runtime + "HistoryList"]();
    if (signal?.aborted) return;
    for (const row of result.sessions || []) {
      if (remaining.has(row.id) && belongsToHistory(row, runtime)) add(row, false);
    }
  }
  if (!Object.hasOwn(lists, runtime)) return { rows: [], failed: true };
  for (const id of remaining) {
    if (!handoffs?.[id]?.parent) continue;
    add(branchRow(id, handoffs[id]), false);
    remaining.delete(id);
  }
  const results = await Promise.allSettled(runtime === "codex" ? [codex(true), codex(false)] : [external()]);
  return { rows: snapshot(), failed: results.some((result) => result.status === "rejected") };
}

function withoutChats(state, ids) {
  if (!ids.size) return {};
  const conversations = { ...state.conversations };
  for (const id of ids) {
    if (!conversations[id]?.activeTurnId) delete conversations[id];
  }
  return {
    conversations,
    activeThreadId: ids.has(state.activeThreadId) ? null : state.activeThreadId,
    navBack: state.navBack.filter((entry) => !ids.has(entry.threadId)),
    navFwd: state.navFwd.filter((entry) => !ids.has(entry.threadId)),
  };
}

// Only a complete, unfiltered response can prove that a previously loaded
// session has disappeared. A search or a page boundary is not a deletion.
export function historyListPatch(state, runtime, rows, complete) {
  const key = lists[runtime];
  const sourceHidden = new Set(state.sourceHidden);
  const visible = rows.filter((row) => belongsToHistory(row, runtime)
    && !state.chatVisibility[row.id] && !state.sessionOwners?.[row.id]);
  const ids = new Set(visible.map((row) => row.id));
  const byId = new Map(visible.map((row) => [row.id, row]));
  for (const [id, link] of Object.entries(state.handoffs || {})) {
    if (link.parent && link.origin === runtime && !state.chatVisibility[id] && !ids.has(id)) {
      const title = state.sidebarEdits?.threadNames?.[link.parent] || byId.get(link.parent)?.name ||
        byId.get(link.base.sessionId)?.name;
      visible.push(branchRow(id, link, title, state.ui?.language));
      ids.add(id);
    }
  }
  for (const id of ids) sourceHidden.delete(id);
  const missing = new Set();
  if (complete) {
    for (const { id } of state[key]) {
      if (!ids.has(id) && !state.conversations[id]?.activeTurnId) {
        missing.add(id);
        sourceHidden.add(id);
      }
    }
  }
  return { ...withoutChats(state, missing), [key]: visible, sourceHidden };
}

export function createChatHistoryState(set, get, api) {
  function reload(runtime, { background = false } = {}) {
    if (runtime === "codex") return get().loadThreads({ refresh: true, background });
    if (Object.hasOwn(lists, runtime)) return get()["load" + runtime[0].toUpperCase() + runtime.slice(1) + "Threads"]({ background });
  }

  function applySnapshot({ entries, revision }) {
    const state = get();
    if (revision <= state.chatVisibilityRevision) return;
    const hidden = new Set(Object.keys(entries).filter((id) => !state.chatVisibility[id]));
    const restored = Object.keys(state.chatVisibility).filter((id) => !entries[id]);
    const patch = withoutChats(state, hidden);
    for (const key of Object.values(lists)) {
      if (state[key]?.some((row) => hidden.has(row.id))) {
        patch[key] = state[key].filter((row) => !hidden.has(row.id));
      }
    }
    set({ ...patch, chatVisibility: entries, chatVisibilityRevision: revision });
    for (const runtime of new Set(restored.map(historyRuntime))) reload(runtime);
  }

  async function change(threadId, status) {
    if (!threadId || threadId.startsWith("local-thread:") || get().conversations[threadId]?.activeTurnId) {
      get().toast("Wait for the current turn to finish", "info");
      return false;
    }
    const previous = get().chatVisibility[threadId] || "visible";
    try {
      applySnapshot(await api.chatHistorySet(threadId, status));
      if (status !== "visible") {
        get().toast(status === "archived" ? "Chat archived" : "Chat removed from this app", "info", {
          label: "Undo",
          onClick: () => {
            if (get().chatVisibility[threadId] === status) change(threadId, previous);
          },
        });
      }
      return true;
    } catch (error) {
      get().toast(error.message, "error");
      return false;
    }
  }

  return {
    chatVisibility: {},
    chatVisibilityRevision: -1,
    sourceHidden: new Set(),
    pendingChatRemoval: null,
    async initChatHistory() {
      api.onChatHistoryChanged(applySnapshot);
      applySnapshot(await api.chatHistoryRead());
    },
    isChatHidden(id) {
      const state = get();
      return !!state.chatVisibility[id] || state.sourceHidden.has(id)
        || !hasChatProviders(id, state.providers, state.handoffs);
    },
    forgetSourceChat(id) {
      const state = get();
      const key = lists[historyRuntime(id)];
      set({
        ...withoutChats(state, new Set([id])),
        [key]: state[key].filter((row) => row.id !== id),
        sourceHidden: new Set(state.sourceHidden).add(id),
      });
    },
    archiveThread: (id) => change(id, "archived"),
    unarchiveThread: (id) => change(id, "visible"),
    requestChatRemoval: (thread) => set({ pendingChatRemoval: thread }),
    deleteThread: (id) => change(id, "removed"),
    refreshHistory: reload,
  };
}
