import registry from "../providers.json";

export {
  externalProjectId,
  isProjectPathInside,
  normalizeProjectPath,
} from "./runtimeProject.js";

// Keep the store independent of React components and their hot updates.
export const RUNTIME_IDS = Object.keys(registry);
export const EXTERNAL_RUNTIME_IDS = RUNTIME_IDS.filter((id) => id !== "codex");
export const hasExternalProvider = (providers) => EXTERNAL_RUNTIME_IDS.some((id) => providers[id] === "enabled");
export const runtimeLabel = (id) => registry[id]?.label || id;

// Preserve the original three providers on upgrade. New integrations are opt-in.
export function normalizeProviders(value) {
  return Object.fromEntries(RUNTIME_IDS.map((id) => {
    const status = value?.[id];
    const fallback = registry[id].enabledByDefault ? "enabled" : "removed";
    return [id, ["enabled", "disabled", "removed"].includes(status) ? status : fallback];
  }));
}

export function runtimeConnected(s, runtime) {
  if (s.providers && s.providers[runtime] !== "enabled") return false;
  if (runtime === "codex") return !s.requiresOpenaiAuth || !!s.account;
  return !!s.externalAuth?.[runtime]?.loggedIn;
}

export function createProviderSlice(set, get, { stored, persist, key, translate, historyRuntime }) {
  function usesProvider(id, agent) {
    const state = get();
    return state.handoffs[id]?.sessions[agent] || state.conversations[id]?.runRuntime === agent
      || (id && !id.startsWith("local-thread:") && historyRuntime(id) === agent);
  }

  return {
    providers: normalizeProviders(stored(key, null)),

    selectAvailableProvider() {
      const state = get();
      if (state.activeThreadId) return;
      const enabled = state.runtimeOrder.filter((id) => state.providers[id] === "enabled");
      const ready = (id) => runtimeConnected(state, id) && state.runtimeCatalog[id]?.available !== false;
      if (enabled.includes(state.runtime) && (ready(state.runtime) || !state.externalAuthChecked || !state.accountChecked)) return;
      const next = enabled.find(ready) || (enabled.includes(state.runtime) ? state.runtime : enabled[0]);
      if (!next && state.runtime !== null) set({ runtime: null, model: null, models: [] });
      else if (next && next !== state.runtime) state.setRuntime(next, { quiet: true, force: true, saveThreadPrefs: false });
    },

    setProviderStatus(id, status, { remote = false } = {}) {
      const state = get();
      if (!RUNTIME_IDS.includes(id) || !["enabled", "disabled", "removed"].includes(status)
        || state.providers[id] === status) return false;
      const turningOff = status !== "enabled" && state.providers[id] === "enabled";
      if (turningOff && !remote && (Object.entries(state.conversations).some(([threadId, chat]) =>
        chat.activeTurnId && usesProvider(threadId, id)) || state.queue.some((item) =>
        item.runtime === id || usesProvider(item.threadId, id)))) {
        state.toast(translate(state.ui.language, "Wait for this provider's tasks to finish first."), "warn");
        return false;
      }
      const providers = { ...state.providers, [id]: status };
      if (!remote) persist(key, providers);
      const patch = { providers };
      if (turningOff) {
        const codex = id === "codex";
        const list = codex ? "threads" : id + "Threads";
        patch[list] = [];
        patch[list + "Loading"] = false;
        patch[codex ? "_threadListRequest" : "_" + id + "ListRequest"] = null;
        if (codex) Object.assign(patch, { threadsCursor: null, account: null, profile: null, requiresOpenaiAuth: true });
        else {
          patch[id + "ThreadsError"] = null;
          patch.externalAuth = { ...state.externalAuth, [id]: null };
          patch.externalAccounts = { ...state.externalAccounts, [id]: null };
        }
        patch.modelsByRuntime = { ...state.modelsByRuntime, [id]: [] };
        patch.runtimeCatalog = { ...state.runtimeCatalog };
        delete patch.runtimeCatalog[id];
        // Never silently transfer the current conversation to a different provider.
        if (state.activeThreadId && (state.runtime === id || usesProvider(state.activeThreadId, id))) {
          patch.activeThreadId = null;
        }
        patch.conversations = Object.fromEntries(Object.entries(state.conversations).filter(([threadId, chat]) =>
          chat.activeTurnId || !usesProvider(threadId, id)));
      }
      set(patch);
      get().selectAvailableProvider();
      if (status === "enabled") {
        if (id === "codex") get().loadCodexProvider();
        else {
          get().refreshHistory(id);
          get().refreshExternalAuth();
          get().refreshRuntimeCatalog(false);
        }
      }
      return true;
    },
  };
}

export function createAgentRuntimeState() {
  const usageListeners = new Set();
  return {
    onCodexRateLimits(listener) {
      usageListeners.add(listener);
      return () => usageListeners.delete(listener);
    },
    notifyCodexRateLimits(snapshot) {
      for (const listener of usageListeners) listener(snapshot);
    },
    runtimeCatalog: {},
    modelsByRuntime: Object.fromEntries(RUNTIME_IDS.map((id) => [id, []])),
    models: [],
    claudeThreads: [],
    claudeThreadsLoading: false,
    claudeThreadsError: null,
    claudeConfigDir: null,
    kimiThreads: [],
    kimiThreadsLoading: false,
    kimiThreadsError: null,
    kimiConfigDir: null,
    externalAuth: {},
    externalAuthChecked: false,
    externalAccounts: {},
    externalAccountLoading: {},
    externalAccountErrors: {},
    externalProfileLoading: {},
  };
}
