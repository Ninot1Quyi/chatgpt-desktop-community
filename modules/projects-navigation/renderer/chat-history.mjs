const lists = { codex: "threads", claude: "claudeThreads", kimi: "kimiThreads" };

export function historyRuntime(id) {
  if (id?.startsWith("claude:")) return "claude";
  if (id?.startsWith("kimi:")) return "kimi";
  return "codex";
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
export async function archivedHistory(api, entries) {
  const local = new Set(Object.keys(entries).filter((id) => entries[id] === "archived"));
  const rows = new Map();
  async function codex(archived) {
    const remaining = new Set([...local].filter((id) => historyRuntime(id) === "codex"));
    const seen = new Set();
    let cursor;
    while ((archived || remaining.size) && !seen.has(cursor)) {
      seen.add(cursor);
      const page = await api.rpc("thread/list", {
        sortKey: "updated_at", archived, limit: 100, useStateDbOnly: true, ...(cursor ? { cursor } : {}),
      });
      for (const row of page?.data || []) {
        if (historyRuntime(row.id) !== "codex" || entries[row.id] === "removed") continue;
        if (!archived && (!remaining.has(row.id) || !belongsToHistory(row, "codex"))) continue;
        remaining.delete(row.id);
        if (archived || !rows.has(row.id)) rows.set(row.id, { ...row, nativeArchive: archived });
      }
      cursor = page?.nextCursor;
      if (!cursor) break;
    }
  }
  async function external(runtime, load) {
    if (![...local].some((id) => historyRuntime(id) === runtime)) return;
    const result = await load();
    for (const row of result.sessions || []) {
      if (local.has(row.id) && belongsToHistory(row, runtime)) rows.set(row.id, row);
    }
  }
  const results = await Promise.allSettled([
    codex(true), codex(false), external("claude", api.claudeHistoryList), external("kimi", api.kimiHistoryList),
  ]);
  return {
    rows: [...rows.values()].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)),
    failed: results.some((result) => result.status === "rejected"),
  };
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
  const visible = rows.filter((row) => belongsToHistory(row, runtime) && !state.chatVisibility[row.id]);
  const ids = new Set(visible.map((row) => row.id));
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
  function reload(runtime) {
    if (runtime === "codex") return get().loadThreads({ refresh: true });
    return runtime === "claude" ? get().loadClaudeThreads() : get().loadKimiThreads();
  }

  function applySnapshot({ entries, revision }) {
    const state = get();
    if (revision <= state.chatVisibilityRevision) return;
    const hidden = new Set(Object.keys(entries).filter((id) => !state.chatVisibility[id]));
    const restored = Object.keys(state.chatVisibility).filter((id) => !entries[id]);
    const patch = withoutChats(state, hidden);
    for (const key of Object.values(lists)) {
      if (state[key].some((row) => hidden.has(row.id))) {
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
      return !!get().chatVisibility[id] || get().sourceHidden.has(id);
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
    refreshHistory(runtime) {
      return reload(runtime);
    },
  };
}
