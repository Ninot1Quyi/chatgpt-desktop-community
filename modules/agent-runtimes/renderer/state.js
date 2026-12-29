import registry from "../providers.json";

export {
  externalProjectId,
  isProjectPathInside,
  normalizeProjectPath,
} from "./runtimeProject.js";

// Use the same runtime order in the model menu and provider settings.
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

export function createProviderSlice(set, get, { stored, persist, key, translate, historyRuntime, readAccount }) {
  const requests = new Map();
  function clearAccount(state, patch, id) {
    requests.delete(id);
    for (const key of ["externalAccounts", "externalAccountErrors", "externalAccountLoading"]) {
      if (!state[key][id]) continue;
      patch[key] ??= { ...state[key] };
      patch[key][id] = key === "externalAccountLoading" ? false : null;
    }
  }

  function usesProvider(id, agent) {
    const state = get();
    return state.handoffs[id]?.sessions[agent] || state.conversations[id]?.runRuntime === agent
      || (id && !id.startsWith("local-thread:") && historyRuntime(id) === agent);
  }

  return {
    providers: normalizeProviders(stored(key, null)),

    applyExternalAuth(status) {
      const state = get();
      const patch = { externalAuth: {}, externalAuthChecked: true };
      for (const id of EXTERNAL_RUNTIME_IDS) {
        const auth = state.providers[id] === "enabled" ? status?.[id] || null : null;
        patch.externalAuth[id] = auth;
        if (!auth?.loggedIn) clearAccount(state, patch, id);
      }
      set(patch);
    },

    async refreshExternalAccount(runtime, { refresh = false } = {}) {
      if (get().providers[runtime] !== "enabled") return;
      // A slow response from an earlier refresh or a signed-out session must never replace newer data.
      const request = {};
      requests.set(runtime, request);
      set((state) => ({
        externalAccountLoading: { ...state.externalAccountLoading, [runtime]: true },
        externalAccountErrors: { ...state.externalAccountErrors, [runtime]: null },
      }));
      let account = null;
      let error = null;
      try {
        account = await readAccount(runtime, refresh);
      } catch (cause) {
        error = String(cause?.message || cause);
      }
      if (requests.get(runtime) !== request) return;
      requests.delete(runtime);
      set((state) => ({
        externalAccounts: { ...state.externalAccounts, [runtime]: account },
        externalAccountErrors: { ...state.externalAccountErrors, [runtime]: error },
        externalAccountLoading: { ...state.externalAccountLoading, [runtime]: false },
      }));
      return account;
    },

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
          clearAccount(state, patch, id);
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
    ...Object.fromEntries(EXTERNAL_RUNTIME_IDS.flatMap((id) => [
      [id + "Threads", []],
      [id + "ThreadsLoading", false],
      [id + "ThreadsError", null],
      [id + "ConfigDir", null],
    ])),
    externalAuth: {},
    externalAuthChecked: false,
    externalAccounts: {},
    externalAccountLoading: {},
    externalAccountErrors: {},
    externalProfileLoading: {},
  };
}
