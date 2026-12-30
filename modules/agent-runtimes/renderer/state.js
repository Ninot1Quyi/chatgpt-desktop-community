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
  // Saved credentials can outlive an app-managed executable.
  if (["missing", "configured", "invalid"].includes(s.cliStatus?.[runtime]?.source)) return false;
  if (runtime === "codex") return !s.requiresOpenaiAuth || !!s.account;
  return !!s.externalAuth?.[runtime]?.loggedIn;
}

function createCliActions(set, get, api) {
  let revision = 0;
  let changing = false;
  async function refreshCliStatus() {
    const request = ++revision;
    try {
      const { activity, ...cliStatus } = await api.agentCliStatus();
      if (request !== revision) return;
      set({ cliStatus, cliActivity: activity || null });
      get().selectAvailableProvider();
    } catch {
      if (request !== revision) return;
      set({ cliStatus: Object.fromEntries(RUNTIME_IDS.map((id) => [id, { source: "unavailable" }])) });
    }
  }
  function applyCliProgress({ runtime, detail, done, success }) {
    if (!RUNTIME_IDS.includes(runtime)) return;
    ++revision;
    if (!done) {
      set((s) => ({ cliActivity: { runtime, detail }, cliErrors: { ...s.cliErrors, [runtime]: null } }));
      return;
    }
    set({ cliActivity: null });
    refreshCliStatus();
    if (success && runtime !== "codex") {
      get().clearExternalAccount(runtime);
      get().refreshExternalAuth();
      get().refreshRuntimeCatalog(true);
    }
  }
  async function changeCli(runtime, action) {
    const state = get();
    const entry = state.cliStatus[runtime];
    if (changing || state.cliActivity || !RUNTIME_IDS.includes(runtime) || state.providers[runtime] !== "enabled") return;
    if (!(action === "install" && entry?.source === "missing") && !(action === "remove" && entry?.managed)) return;
    changing = true;
    applyCliProgress({ runtime, detail: { step: action === "remove" ? "remove" : "check" } });
    try {
      if (action === "install") await api.agentRuntimePrepare(runtime);
      else await api.agentRuntimeUninstall(runtime);
    } catch (error) {
      // Native errors can contain paths, command output or signed download URLs.
      const message = String(error?.message || "");
      const kind = /running tasks|in progress|busy/i.test(message) ? "busy"
        : /digest|checksum|invalid .*release|unexpected .*version/i.test(message) ? "verify" : action;
      set((s) => ({ cliErrors: { ...s.cliErrors, [runtime]: kind } }));
    } finally {
      changing = false;
      // Early rejections can occur before the host has announced an operation.
      if (get().cliActivity?.runtime === runtime) {
        set({ cliActivity: null });
        await refreshCliStatus();
      }
    }
  }
  return { cliStatus: {}, cliActivity: null, cliErrors: {}, refreshCliStatus, applyCliProgress, changeCli };
}

export function createProviderSlice(set, get, { api, stored, persist, key, translate, historyRuntime, readAccount }) {
  const requests = new Map();
  function clearAccount(state, patch, id) {
    requests.delete(id);
    for (const key of ["externalAccounts", "externalAccountErrors", "externalAccountLoading"]) {
      if (!state[key][id]) continue;
      patch[key] ??= { ...state[key] };
      patch[key][id] = key === "externalAccountLoading" ? false : null;
    }
  }

  async function loadAccount(runtime, refresh, request) {
    const keepLast = runtime === "antigravity";
    while (requests.get(runtime) === request) {
      let account = null;
      let error = null;
      try {
        account = await readAccount(runtime, refresh);
        if (keepLast && !Array.isArray(account?.groups)) throw new Error("Usage data unavailable");
      } catch (cause) {
        account = null;
        error = String(cause?.message || cause);
      }
      // Sign-out, removal or a newer request invalidates even a successful reply.
      if (requests.get(runtime) !== request) return;
      // A turn finished during this read. Do not publish a superseded result
      // or briefly drop the loading flag between consecutive CLI calls.
      if (request.recheckWhen?.()) {
        request.recheckWhen = null;
        continue;
      }
      requests.delete(runtime);
      if (keepLast && account) account = { ...account, checkedAt: Date.now() };
      set((state) => ({
        ...(keepLast && error !== null ? {} : { externalAccounts: { ...state.externalAccounts, [runtime]: account } }),
        externalAccountErrors: { ...state.externalAccountErrors, [runtime]: error },
        externalAccountLoading: { ...state.externalAccountLoading, [runtime]: false },
      }));
      return account;
    }
  }

  function usesProvider(id, agent) {
    const state = get();
    return state.handoffs[id]?.sessions[agent] || state.conversations[id]?.runRuntime === agent
      || (id && !id.startsWith("local-thread:") && historyRuntime(id) === agent);
  }

  return {
    ...createCliActions(set, get, api),
    providers: normalizeProviders(stored(key, null)),

    applyExternalAuth(status) {
      const state = get();
      const patch = { externalAuth: {}, externalAuthChecked: true };
      for (const id of EXTERNAL_RUNTIME_IDS) {
        const auth = state.providers[id] === "enabled" ? status?.[id] || null : null;
        // The separate login probe can time out while agy usage is still
        // running. Only a confirmed sign-out or missing CLI clears that session.
        if (id === "antigravity" && (status == null || (auth?.failed && !auth.missing))
          && runtimeConnected(state, id)) {
          patch.externalAuth[id] = state.externalAuth[id];
          continue;
        }
        patch.externalAuth[id] = auth;
        if (!auth?.loggedIn) clearAccount(state, patch, id);
      }
      set(patch);
    },

    async refreshExternalAccount(runtime, { refresh = false, recheckWhen } = {}) {
      if (get().providers[runtime] !== "enabled") return;
      // Only share a running CLI process. A completed reading is for display
      // while the next one runs, never a substitute for checking on open.
      if (runtime === "antigravity" && requests.has(runtime)) {
        const request = requests.get(runtime);
        if (typeof recheckWhen === "function") request.recheckWhen = recheckWhen;
        return request.pending;
      }
      const request = {};
      requests.set(runtime, request);
      set((state) => ({
        externalAccountLoading: { ...state.externalAccountLoading, [runtime]: true },
        externalAccountErrors: { ...state.externalAccountErrors, [runtime]: null },
      }));
      request.pending = loadAccount(runtime, refresh, request);
      return request.pending;
    },

    clearExternalAccount(id) {
      const patch = {};
      clearAccount(get(), patch, id);
      set(patch);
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
        if (api) get().refreshCliStatus();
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
