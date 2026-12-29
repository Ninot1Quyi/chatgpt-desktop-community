// Only evict recoverable history. The sidebar holds metadata, and opening
// an evicted thread follows the normal native read / handoff replay path.
export function trimHistory(state, recent, limit) {
  const protectedIds = new Set([
    state.activeThreadId,
    ...state.queue.map((item) => item.threadId),
    ...state.approvals.map((item) => item.threadId || item.params?.threadId),
    ...Object.values(state.externalRunContexts).map((run) => run.threadId),
  ]);
  const cold = Object.keys(state.conversations).filter((id) => {
    const chat = state.conversations[id];
    return !protectedIds.has(id) && !id.startsWith("local-thread:") && chat.loaded
      && !chat.activeTurnId && !chat.runRuntime && !chat.syncing && !chat.loading && !chat.error && !chat.diff
      && !chat.turns?.some((turn) => turn.status === "inProgress" || String(turn.id).startsWith("local-turn:"));
  });
  if (cold.length <= limit) return state.conversations;
  cold.sort((a, b) => (recent.get(b) || 0) - (recent.get(a) || 0));
  const next = { ...state.conversations };
  for (const id of cold.slice(limit)) delete next[id];
  return next;
}

export function watchHistoryCache(store, doc) {
  const recent = new Map();
  let serial = 0;
  let timer;
  function trim() {
    clearTimeout(timer);
    const state = store.getState();
    const conversations = trimHistory(state, recent, doc.hidden ? 1 : 3);
    for (const id of recent.keys()) if (!conversations[id]) recent.delete(id);
    if (conversations !== state.conversations) store.setState({ conversations });
  }
  const unsubscribe = store.subscribe((state, previous) => {
    if (state.activeThreadId === previous.activeThreadId) return;
    if (previous.activeThreadId) recent.set(previous.activeThreadId, ++serial);
    clearTimeout(timer);
    // Coalesce quick navigation and leave the click path free of cache work.
    timer = setTimeout(trim, 1200);
  });
  function onVisibility() {
    if (doc.hidden) trim();
  }
  doc.addEventListener("visibilitychange", onVisibility);
  return () => {
    clearTimeout(timer);
    unsubscribe();
    doc.removeEventListener("visibilitychange", onVisibility);
  };
}
