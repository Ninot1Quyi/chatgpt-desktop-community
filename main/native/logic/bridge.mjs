// Installed only in the trusted, in-process store. Web views have no access.
import { host, post } from "./transport.mjs";

let rolloutSubscriptionId = 0;
function subscribe(channel) {
  return (cb) => {
    host.on(channel, cb);
    return () => host.removeListener(channel, cb);
  };
}

globalThis.codexBridge = Object.freeze({
  // JSON-RPC to app-server
  request: async (method, params) => {
    const r = await host.invoke("rpc:request", { method, params });
    if (r && r.ok === false) throw new Error(r.error);
    return r && r.result;
  },
  respond: (id, result, error) => host.invoke("rpc:respond", { id, result, error }),
  onNotification: subscribe("rpc:notification"),
  providerStatus: () => host.invoke("provider:status"),
  checkProviders: () => host.invoke("provider:check"),
  upgradeProvider: (agent, version) => host.invoke("provider:upgrade", agent, version),
  onProviderChanged: subscribe("provider:changed"),
  chatHistoryRead: () => host.invoke("chat-history:read"),
  conversationJournal: (request) => host.invoke("conversations:journal", request),
  codexWriter: (threadId) => host.invoke("conversations:writer", threadId),
  chatHistorySet: (threadId, status) => host.invoke("chat-history:set", { threadId, status }),
  onChatHistoryChanged: subscribe("chat-history:changed"),
  onServerRequest: subscribe("rpc:server-request"),
  onStatus: subscribe("appserver:status"),
  getStatus: () => host.invoke("appserver:get-status"),
  restartAppServer: () => host.invoke("appserver:restart"),

  // Shell / dialogs
  pickDirectory: (defaultPath) => host.invoke("dialog:pick-directory", { defaultPath }),
  showItemInFolder: (p) => host.invoke("shell:show-item", p),
  openPath: (p) => host.invoke("shell:open-path", p),
  openExternal: (url) => host.invoke("shell:open-external", url),
  getAppInfo: () => host.invoke("app:info"),
  diagnosticsReport: (payload) => host.send("diagnostics:renderer-log", payload),
  diagnosticsInfo: () => host.invoke("diagnostics:info"),
  diagnosticsOpenLogs: () => host.invoke("diagnostics:open-logs"),
  claudeHistoryList: async () => {
    const r = await host.invoke("claude-history:list");
    if (r && r.ok === false) throw new Error(r.error);
    return r?.result;
  },
  claudeHistoryRead: async (sessionId, ifVersion) => {
    const r = await host.invoke("claude-history:read", { sessionId, ifVersion });
    if (r && r.ok === false) throw new Error(r.error);
    return r?.result;
  },
  kimiHistoryList: async () => {
    const r = await host.invoke("kimi-history:list");
    if (r && r.ok === false) throw new Error(r.error);
    return r?.result;
  },
  kimiHistoryRead: async (sessionId, ifVersion) => {
    const r = await host.invoke("kimi-history:read", { sessionId, ifVersion });
    if (r && r.ok === false) throw new Error(r.error);
    return r?.result;
  },
  antigravityHistoryList: async () => {
    const r = await host.invoke("antigravity-history:list");
    if (r && r.ok === false) throw new Error(r.error);
    return r?.result;
  },
  antigravityHistoryRead: async (sessionId, ifVersion) => {
    const r = await host.invoke("antigravity-history:read", { sessionId, ifVersion });
    if (r && r.ok === false) throw new Error(r.error);
    return r?.result;
  },
  agentRuntimeCatalog: async (refresh, requested) => {
    const r = await host.invoke("agent-runtime:catalog", refresh, requested);
    if (r && r.ok === false) throw new Error(r.error);
    return r?.result;
  },
  agentRuntimeSyncHistory: async (request, beforeWrite) => {
    let r = await host.invoke("agent-runtime:sync-history", request);
    if (r?.ok && r.result?.prepared) {
      const operation = r.result.prepared;
      try {
        if (operation !== request.operation || !beforeWrite) throw new Error("Unexpected history operation");
        await beforeWrite();
      } catch (error) {
        const cancelled = await host.invoke("agent-runtime:finish-history", { operation, commit: false });
        if (!cancelled?.unchanged) throw new Error("Could not verify history rollback");
        throw Object.assign(error, { unchanged: true });
      }
      r = await host.invoke("agent-runtime:finish-history", { operation, commit: true });
    }
    if (r?.ok === false && r.unchanged) return { error: r.error, unchanged: true };
    if (r?.ok === false) throw new Error(r.error);
    return r?.result;
  },
  agentRuntimeSend: async (request) => {
    const r = await host.invoke("agent-runtime:send", request);
    if (r && r.ok === false) throw new Error(r.error);
    return r?.result;
  },
  onAgentRuntimeEvent: subscribe("agent-runtime:event"),
  agentRuntimeSteer: async (request) => {
    const r = await host.invoke("agent-runtime:steer", request);
    if (r?.ok === false) throw new Error(r.error);
    return r?.result === true;
  },
  agentRuntimeCancel: (runId) => host.invoke("agent-runtime:cancel", { runId }),
  agentRuntimePermissionResponse: (permissionId, optionId) =>
    host.invoke("agent-runtime:permission-response", { permissionId, optionId }),
  agentRuntimeAuthStatus: async (check) => {
    const r = await host.invoke("agent-runtime:auth-status", check);
    if (r && r.ok === false) throw new Error(r.error);
    return r?.result;
  },
  agentRuntimeAccount: async (runtime, refresh = false) => {
    const r = await host.invoke("agent-runtime:account", { runtime, refresh });
    if (r && r.ok === false) throw new Error(r.error);
    return r?.result;
  },
  agentRuntimeProfileLogin: async (runtime) => {
    const r = await host.invoke("agent-runtime:profile-login", { runtime });
    if (r && r.ok === false) throw new Error(r.error);
    return r?.result;
  },
  agentRuntimeProfileLogout: async (runtime) => {
    const r = await host.invoke("agent-runtime:profile-logout", { runtime });
    if (r && r.ok === false) throw new Error(r.error);
    return r?.result;
  },
  agentCliStatus: async () => {
    const r = await host.invoke("agent-runtime:cli-status");
    if (!r?.ok) throw new Error(r?.error || "CLI detection failed");
    return r.result;
  },
  onAgentCliProgress: subscribe("agent-runtime:cli-progress"),
  agentRuntimeUninstall: async (runtime) => {
    const r = await host.invoke("agent-runtime:uninstall", runtime);
    if (!r?.ok) throw new Error(r?.error || "CLI removal failed");
    return r.result;
  },
  agentRuntimePrepare: async (runtime, existingOnly = false) => {
    const r = await host.invoke("agent-runtime:prepare", runtime, existingOnly);
    if (r && r.ok === false) throw new Error(r.error);
    return r?.result;
  },
  agentRuntimeLogin: async (runtime) => {
    const r = await host.invoke("agent-runtime:login", { runtime });
    if (r && r.ok === false) throw new Error(r.error);
    return r?.result;
  },
  agentRuntimePluginTargets: async (plugin) => {
    const r = await host.invoke("agent-runtime:plugin-targets", { plugin });
    if (r && r.ok === false) throw new Error(r.error);
    return r?.result;
  },
  agentRuntimePluginInstall: async (runtime, plugin) => {
    const r = await host.invoke(
      "agent-runtime:plugin-install",
      { plugin, runtime },
    );
    if (r && r.ok === false) throw new Error(r.error);
    return r?.result;
  },
  watchRolloutActivity: (file, cb) => {
    const id = ++rolloutSubscriptionId;
    const unsubscribe = subscribe("rollout:activity")((event) => {
      if (event.id === id) cb(event.item);
    });
    host.send("rollout:watch", { file, id });
    return () => {
      unsubscribe();
      host.send("rollout:watch", { file: null, id });
    };
  },
  saveTempFile: (dataUrl, prefix, ext) => host.invoke("save-temp-file", { dataUrl, prefix, ext }),

  onThemeUpdated: subscribe("theme:updated"),
  showMainWindow: () => post({ showMain: true }),
  togglePreventSleep: (on) => host.invoke("power:prevent-sleep", on),

  // Shared codex global state (sidebar projects / pins)
  gsRead: () => host.invoke("gs:read"),
  gsPatch: (patch) => host.invoke("gs:patch", patch),
  onGsChanged: subscribe("gs:changed"),

  // Rust persists preferences shared by all open windows.
  prefsRead: () => host.invoke("prefs:read"),
  prefsWrite: (key, value) => host.invoke("prefs:write", { key, value }),

  // Local avatar is independent of the signed-in providers.
  avatarRead: () => host.invoke("avatar:read"),
  avatarWrite: (photo) => host.invoke("avatar:write", photo),
  onAvatarChanged: subscribe("avatar:changed"),

  // ChatGPT profile (display name and username)
  profileRead: (refresh) => host.invoke("profile:read", { refresh }),

  // Auto-update (packaged builds only)
  onUpdateStatus: subscribe("update:status"),
  getUpdateStatus: () => host.invoke("update:status-get"),
  checkForUpdates: () => host.invoke("update:check"),
  installUpdate: (version) => host.invoke("update:install", version),

  logout: () => host.invoke("account:logout"),
});
