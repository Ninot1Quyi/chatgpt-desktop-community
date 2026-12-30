const crypto = require("node:crypto");
const { listAntigravitySessions, readAntigravitySession } = require("./antigravity.cjs");
const { createAntigravityUsage } = require("./antigravity-usage.cjs");
const registry = require("../providers.json");
const { createManagedCodex } = require("./managed-codex.cjs");
const { createProviderUpdates } = require("./provider-updates.cjs");
const { createLocalRuntimes } = require("./local-runtimes.cjs");
const { syncNativeHistory } = require("./native-history.cjs");
const fs = require("node:fs/promises");
const path = require("node:path");

const {
  getAntigravityAccount,
  getClaudeConfigDir,
  getExternalAuthStatus,
  getKimiAccount,
  getKimiConfigDir,
  getRuntimeCatalog,
  listClaudeSessions,
  listKimiSessions,
  readClaudeSession,
  readKimiSession,
  runExternalAgent,
  startExternalLogin,
} = require("./index.cjs");
const {
  getPluginInstallTargets,
  installPluginForRuntime,
} = require("./plugin-targets.cjs");

function resultOrError(operation) {
  return Promise.resolve()
    .then(operation)
    .then((result) => ({ ok: true, result }))
    .catch((error) => ({
      ok: false,
      error: String(error?.message || error),
    }));
}

function registerAgentRuntimeHandlers({
  homePath,
  directory,
  host: platformHost,
  handle,
  providerSettings = () => null,
  prepareCodex,
  downloadFetch,
  unpackZstd,
  webProfile,
  updates,
}) {
  const { host, ensure, status, uninstall, requireInstalled } = createLocalRuntimes({
    directory, platformHost, fetchImpl: downloadFetch, unpackZstd, progress: updates?.cliProgress,
  });
  const enabled = (id) => {
    const value = providerSettings()?.[id];
    return Object.hasOwn(registry, id) && (["enabled", "disabled", "removed"].includes(value)
      ? value === "enabled" : registry[id].enabledByDefault === true);
  };
  const external = () => Object.keys(registry).filter((id) => id !== "codex" && enabled(id));
  const usage = createAntigravityUsage({
    directory,
    resolveBinary: () => host.resolveAntigravityBinary(homePath, process.env),
    readJson: () => getAntigravityAccount(homePath, host),
  });

  handle("claude-history:list", () => resultOrError(async () => {
    const configDir = getClaudeConfigDir(homePath);
    return listClaudeSessions({ configDir });
  }));
  handle("claude-history:read", (_event, { sessionId, ifVersion } = {}) =>
    resultOrError(async () => {
      const configDir = getClaudeConfigDir(homePath);
      return readClaudeSession({ configDir, sessionId, ifVersion, latestOnly: !!ifVersion });
    }));
  handle("kimi-history:list", () => resultOrError(async () => {
    const configDir = getKimiConfigDir(homePath);
    return listKimiSessions({ configDir });
  }));
  handle("kimi-history:read", (_event, { sessionId, ifVersion } = {}) =>
    resultOrError(async () => {
      const configDir = getKimiConfigDir(homePath);
      return readKimiSession({ configDir, sessionId, ifVersion, latestOnly: !!ifVersion });
    }));
  function antigravityOptions() {
    if (!enabled("antigravity")) throw new Error("Provider disabled");
    const cwd = homePath;
    return { cwd, binary: host.resolveAntigravityBinary(cwd, process.env) };
  }
  handle("antigravity-history:list", () =>
    resultOrError(() => listAntigravitySessions(antigravityOptions())));
  handle("antigravity-history:read", (_event, { sessionId, ifVersion } = {}) =>
    resultOrError(() => readAntigravitySession(antigravityOptions(), sessionId, ifVersion)));
  handle("agent-runtime:catalog", (_event, refresh, requested) => resultOrError(() =>
    getRuntimeCatalog({
      providers: external().filter((id) => !Array.isArray(requested) || requested.includes(id)),
      refresh: refresh === true,
      homePath,
      host,
    })));
  handle("agent-runtime:auth-status", (_event, check) => resultOrError(async () => {
    const status = await getExternalAuthStatus({
      providers: check && Object.hasOwn(registry, check) ? [check] : external(),
      homePath,
      host,
      onAntigravityLogin: usage.login,
    });
    const auth = status.antigravity;
    if (!enabled("antigravity") || (auth && !auth.loggedIn && !auth.failed)) await usage.reset();
    return status;
  }));
  handle("agent-runtime:usage-prepare", () => resultOrError(() =>
    enabled("antigravity") && !providers.isInstalling("antigravity") && usage.prepare()));
  handle("agent-runtime:account", (event, { runtime, refresh } = {}) =>
    resultOrError(() => {
      if (runtime === "antigravity" && enabled(runtime)) {
        if (providers.isInstalling(runtime)) throw new Error("Agent update in progress");
        return usage.read();
      }
      if (runtime !== "kimi") throw new Error(`Account details are not available for "${runtime || "unknown"}"`);
      return getKimiAccount({
        homePath,
        forceRefresh: refresh === true,
        host,
        profileProvider: { getProfile: () => event.profile || webProfile.disconnected() },
      });
    }));
  handle("agent-runtime:profile-login", (event, { runtime } = {}) =>
    resultOrError(() => {
      if (runtime !== "kimi") {
        throw new Error(`Profile sign-in is not available for "${runtime || "unknown"}"`);
      }
      return webProfile.login(event.login);
    }));
  handle("agent-runtime:profile-logout", (_event, { runtime } = {}) =>
    resultOrError(() => {
      if (runtime !== "kimi") {
        throw new Error(`Profile sign-out is not available for "${runtime || "unknown"}"`);
      }
      return webProfile.disconnected();
    }));
  handle("agent-runtime:cli-status", () => resultOrError(() =>
    Object.fromEntries(external().map((id) => [id, status(id, homePath)]))));
  handle("agent-runtime:prepare", (_event, runtime) => resultOrError(async () => {
    if (!enabled(runtime)) throw new Error("Provider disabled");
    if (runtime === "codex") await prepareCodex();
    else {
      if (providers.isInstalling(runtime)) throw new Error("Agent update in progress");
      if (runtime === "antigravity") await usage.reset();
      await ensure(runtime, homePath);
      providers.invalidate(runtime);
    }
    return true;
  }));
  handle("agent-runtime:uninstall", (_event, runtime) => resultOrError(async () => {
    if (!enabled(runtime) || runtime === "codex") throw new Error("Provider unavailable");
    if (externalRuns.size || syncing.size || providers.isInstalling(runtime) || updates?.codexBusy?.()) {
      throw new Error("Wait for running tasks to finish");
    }
    if (runtime === "antigravity") await usage.reset();
    uninstall(runtime, homePath);
    providers.invalidate(runtime);
    return true;
  }));
  handle("agent-runtime:login", (_event, { runtime } = {}) =>
    resultOrError(async () => {
      if (!enabled(runtime)) throw new Error("Provider disabled");
      requireInstalled(runtime, homePath);
      if (runtime === "antigravity") await usage.reset();
      return startExternalLogin(runtime, { homePath, host });
    }));
  handle("agent-runtime:plugin-targets", (_event, { plugin } = {}) =>
    resultOrError(() => getPluginInstallTargets({
      enabled,
      homePath,
      host,
      plugin,
    })));
  handle(
    "agent-runtime:plugin-install",
    (_event, { plugin, runtime } = {}) =>
      resultOrError(() => {
        if (!enabled(runtime)) throw new Error("Provider disabled");
        return installPluginForRuntime({
          homePath,
          host,
          plugin,
          runtime: String(runtime || ""),
          userDataPath: directory,
        });
      }),
  );

  const externalRuns = new Map();
  const providers = createProviderUpdates({
    homePath, directory, host,
    ...updates,
    enabled: (id) => enabled(id) && (!updates.supports || updates.supports(id)),
    busy: (agent) => agent === "codex" ? updates.codexBusy() : [...externalRuns.values()].some((run) => run.runtime === agent),
  });
  handle("provider:status", () => providers.status());
  handle("provider:check", () => providers.check(true));
  handle("provider:upgrade", async (_event, agent, version) => {
    if (agent === "antigravity") await usage.reset();
    return providers.install(agent, version);
  });
  // Window visibility and scheduling are owned by the native host.
  const externalPermissions = new Map();
  const settlePermission = (permissionId, result) => {
    const pending = externalPermissions.get(permissionId);
    if (!pending) return false;
    externalPermissions.delete(permissionId);
    pending.sender.removeListener?.("destroyed", pending.onDestroyed);
    pending.resolve(result);
    return true;
  };
  const cancelPermissionsForRun = (runId) => {
    for (const [permissionId, pending] of externalPermissions) {
      if (pending.runId !== runId) continue;
      settlePermission(permissionId, { outcome: { outcome: "cancelled" } });
    }
  };
  handle("agent-runtime:steer", (event, { runId, runtime, prompt } = {}) =>
    resultOrError(async () => {
      const active = externalRuns.get(runId);
      if (!active?.steer || active.sender !== event.sender || active.runtime !== runtime
        || active.cancelled || !enabled(runtime)) return false;
      if (typeof prompt !== "string" || !prompt.trim() || prompt.length > 1024 * 1024) {
        throw new Error("Invalid runtime prompt");
      }
      return active.steer(prompt);
    }));
  const syncing = new Set();
  // Keep the prepared worker and any open SQLite transaction in this
  // process. Only the window that started the operation can commit it.
  const prepared = new Map();
  handle("agent-runtime:finish-history", (event, { operation, commit } = {}) => {
    const entry = prepared.get(operation);
    if (!entry || entry.sender !== event.sender || typeof commit !== "boolean") {
      return { ok: false, error: "Outdated history operation" };
    }
    entry.finish(commit);
    return entry.result;
  });
  handle("agent-runtime:sync-history", (event, request = {}) => {
    const { sender } = event;
    const { operation } = request;
    let writing = false;
    let ready;
    const stage = new Promise((resolve) => { ready = resolve; });
    const beforeWrite = operation == null ? undefined : () => new Promise((resolve, reject) => {
      if (typeof operation !== "string" || !operation || prepared.has(operation) || sender.isDestroyed?.()) {
        reject(new Error("Invalid history operation"));
        return;
      }
      const cancel = () => finish(false);
      const timer = setTimeout(cancel, 10000);
      function finish(commit) {
        clearTimeout(timer);
        sender.removeListener?.("destroyed", cancel);
        prepared.delete(operation);
        if (commit && !sender.isDestroyed?.() && enabled(request.runtime)) resolve();
        else reject(new Error("Synchronization cancelled"));
      }
      sender.once?.("destroyed", cancel);
      prepared.set(operation, { sender, finish, result });
      ready({ ok: true, result: { prepared: operation } });
    });
    const result = resultOrError(async () => {
      const { runtime, sessionId } = request;
      if (!external().includes(runtime) || providers.isInstalling(runtime)) throw new Error("Provider unavailable");
      const cwd = request.cwd || homePath;
      if (!path.isAbsolute(cwd) || !(await fs.stat(cwd)).isDirectory()) throw new Error("Missing project directory");
      const key = sessionId && runtime + ":" + sessionId;
      if (key && (syncing.has(key) || [...externalRuns.values()].some((run) => run.target === key))) {
        throw new Error("The receiving conversation is busy");
      }
      if (key) syncing.add(key);
      try {
        if (event.sender.isDestroyed?.() || !enabled(runtime)) throw new Error("Synchronization cancelled");
        // Switching conversations is a local operation. Never run the CLI
        // installer just to allocate, append or read back a transcript.
        const binary = runtime === "kimi" ? host.resolveKimiBinary(homePath, process.env)
          : runtime === "antigravity" ? host.resolveAntigravityBinary(homePath, process.env) : null;
        if (runtime !== "claude" && !binary) throw new Error("Provider unavailable");
        return await syncNativeHistory(request, {
          homePath, cwd, env: process.env, binary, additionalDirectories: event.roots ?? [],
          beforeWrite, onWrite: () => { writing = true; },
        });
      } finally {
        if (key) syncing.delete(key);
      }
    }).then((response) => !response.ok && !writing ? { ...response, unchanged: true } : response);
    return operation == null ? result : Promise.race([stage, result]);
  });
  handle("agent-runtime:send", (event, request = {}) =>
    resultOrError(async () => {
      const runId = String(request.runId || "");
      if (!enabled(request.runtime)) throw new Error("Provider disabled");
      if (providers.isInstalling(request.runtime)) throw new Error("Agent update in progress");
      if (externalRuns.has(runId)) throw new Error("Duplicate runtime request");
      const target = request.sessionId && request.runtime + ":" + request.sessionId;
      if (target && syncing.has(target)) throw new Error("The receiving conversation is busy");
      const active = { runtime: request.runtime, sender: event.sender, target };
      externalRuns.set(runId, active);
      try {
        if (!/^[0-9a-f-]{36}$/i.test(runId)) {
          throw new Error("Invalid runtime request ID");
        }
        if (
          typeof request.prompt !== "string" ||
          request.prompt.length > 1024 * 1024
        ) {
          throw new Error("Invalid runtime prompt");
        }
        requireInstalled(request.runtime, homePath);
        if (active.cancelled || event.sender.isDestroyed?.() || !enabled(request.runtime)) throw new Error("Run cancelled");
        const result = await runExternalAgent(request, {
          homePath,
          host,
          additionalDirectories: () => event.roots ?? [],
          onSpawn: (child, controller) => {
            Object.assign(active, { child, controller });
            if (active.cancelled) child.kill();
          },
          onSteering: (steer) => {
            if (active.cancelled || event.sender.isDestroyed?.()) return;
            active.steer = steer;
            event.sender.send("agent-runtime:event", {
              runId, runtime: request.runtime, steering: !!steer,
            });
          },
          onUpdate: (payload) => {
            if (event.sender.isDestroyed?.()) return;
            event.sender.send("agent-runtime:event", {
              runId,
              runtime: request.runtime,
              ...payload,
            });
          },
          onPermissionRequest: (params) => new Promise((resolve) => {
            if (event.sender.isDestroyed?.()) {
              resolve({ outcome: { outcome: "cancelled" } });
              return;
            }
            const permissionId = crypto.randomUUID();
            const onDestroyed = () => {
              settlePermission(permissionId, { outcome: { outcome: "cancelled" } });
            };
            externalPermissions.set(permissionId, {
              runId,
              sender: event.sender,
              senderId: event.sender.id,
              options: Array.isArray(params.options) ? params.options : [],
              onDestroyed,
              resolve,
            });
            event.sender.once?.("destroyed", onDestroyed);
            try {
              event.sender.send("agent-runtime:event", {
                runId,
                runtime: request.runtime,
                permissionRequest: {
                  id: permissionId,
                  options: Array.isArray(params.options) ? params.options : [],
                  toolCall: params.toolCall || null,
                },
              });
            } catch {
              settlePermission(permissionId, { outcome: { outcome: "cancelled" } });
            }
          }),
        });
        if (result.runtime === "antigravity") return result;
        // Some CLIs persist each steering message as a separate native turn.
        const limit = request.latestOnly ? 1 + (result.steerCount || 0) : false;
        const history = result.runtime === "claude"
          ? await readClaudeSession({
            configDir: getClaudeConfigDir(homePath),
            sessionId: result.sessionId,
            latestOnly: limit,
          })
          : await readKimiSession({
            configDir: getKimiConfigDir(homePath),
            sessionId: result.sessionId,
            latestOnly: limit,
          });
        return { ...history, steerCount: result.steerCount };
      } finally {
        cancelPermissionsForRun(runId);
        externalRuns.delete(runId);
      }
    }));
  handle("agent-runtime:permission-response", (event, {
    permissionId,
    optionId,
  } = {}) => {
    const id = String(permissionId || "");
    const pending = externalPermissions.get(id);
    if (!pending || pending.senderId !== event.sender.id) return false;
    const selected = pending.options.find((option) => option.optionId === optionId);
    settlePermission(id, selected
      ? { outcome: { outcome: "selected", optionId: selected.optionId } }
      : { outcome: { outcome: "cancelled" } });
    return true;
  });
  handle("agent-runtime:cancel", async (event, { runId } = {}) => {
    const id = String(runId || "");
    const active = externalRuns.get(id);
    if (!active || active.sender !== event.sender) return false;
    active.cancelled = true;
    if (!active.child) return true;
    cancelPermissionsForRun(id);
    if (typeof active.controller?.cancel === "function") {
      await active.controller.cancel();
      return true;
    }
    active.child.kill();
    return true;
  });
  return {
    enabled,
    async checkDue() {
      await providers.check();
      return providers.dueIn();
    },
    busy: () => updates.codexBusy() || externalRuns.size > 0
      || Object.keys(registry).some(providers.isInstalling),
  };
}

module.exports = { registerAgentRuntimeHandlers, createManagedCodex };
