import { create } from "zustand";
import * as api from "./api.js";
import { panelHook } from "./lib/panelHook.js";
import { applyAppearance, setDesktopAppearance } from "./lib/appearance.js";
import { DEFAULT_LANGUAGE, translate } from "./lib/i18n.mjs";
import { desktopVersion } from "./lib/desktopVersion.mjs";
import {
  EXTERNAL_RUNTIME_IDS,
  RUNTIME_IDS,
  createAgentRuntimeState,
  createProviderSlice,
  hasExternalProvider,
  normalizeProviders,
  runtimeConnected,
  runtimeLabel,
} from "@modules/agent-runtimes/state";
import {
  LEGACY_PREF_KEYS,
  PREF_KEYS,
  createPreferencesSlice,
  normalizeProjectLayout,
  normalizeRuntimeOrder,
  normalizeSidebarEdits,
  persist,
  prefValue,
  stored,
} from "@modules/preferences/state";
import {
  HANDOFF_KEY,
  allocateExternalTextSegment,
  boundary,
  canSwitchAgent,
  createConversationState,
  createHandoffSlice,
  createSteeringSlice,
  displayItem,
  enqueueConversationMessage,
  externalPrompt,
  fingerprint,
  nativeDigest,
  markExternalToolSegment,
  messageInput,
  preparePull,
  readHandoffs,
  reconcileExternalTurns,
  removeConversationQueueItem,
  turnStamp,
  validateSteeredTurns,
} from "@modules/conversations/state";
import { belongsToHistory, branchRow, createProjectsNavigationState, historyListPatch, historyRuntime } from "@modules/projects-navigation/state";

// ---------------------------------------------------------------------------
// Permission presets → (approvalPolicy, approvalsReviewer, sandbox, sandboxPolicy)
// `custom` omits all overrides so the app-server's config.toml applies.
// ---------------------------------------------------------------------------
export const PERMISSIONS = {
  ask: {
    label: "Ask for approval",
    approvalPolicy: "on-request",
    sandbox: "workspace-write",
    sandboxPolicy: { type: "workspaceWrite" },
  },
  approve: {
    label: "Approve for me",
    approvalPolicy: "on-request",
    approvalsReviewer: "auto_review",
    sandbox: "workspace-write",
    sandboxPolicy: { type: "workspaceWrite" },
  },
  full: {
    label: "Full access",
    approvalPolicy: "never",
    sandbox: "danger-full-access",
    sandboxPolicy: { type: "dangerFullAccess" },
  },
  custom: {
    label: "Custom (config.toml)",
    // No overrides: the user's config.toml decides.
  },
};

// Migrate a legacy stored value ("readonly" → "ask").
export function normalizePermission(p) {
  return PERMISSIONS[p] ? p : "ask";
}

// Whether a vendor is signed in and usable. Codex sign-in is the app-server
// account; external agents come from `externalAuth` (CLI credential checks).
export { runtimeConnected };

// Human-readable plan names for the raw account.planType ids.
const PLAN_LABELS = {
  free: "Free", go: "Go", plus: "Plus", pro: "Pro", prolite: "Pro Lite",
  team: "Team", business: "Business", enterprise: "Enterprise", edu: "Edu",
};
export function planLabel(planType) {
  if (!planType) return null;
  const key = String(planType).toLowerCase();
  return PLAN_LABELS[key] || key[0].toUpperCase() + key.slice(1);
}

const threadPlanKey = (threadId) => `thread.plan.${threadId}`;
const PERSISTED_UI_KEYS = [
  "sidebarOpen", "sidebarRatio", "rightOpen", "rightTab", "rightPanelRatio",
  "rightExpanded", "terminalLocation", "theme", "followAgentTheme", "language",
];

export function selectAgentTheme(state) {
  if (state.ui.followAgentTheme !== true) return null;
  return RUNTIME_IDS.includes(state.runtime) ? state.runtime : "codex";
}

// A new native session belongs to the visible chat while its first turn runs.
// Only finishHandoff persists ownership, after the response has been verified.
function sessionOwner(state, id) {
  return state.sessionOwners[id] || Object.values(state.externalRunContexts)
    .find((run) => run.pendingThreadId === id)?.threadId;
}

let toastSeq = 0;
let modelListSeq = 0;
let runtimeCatalogSeq = 0;
let externalAuthSeq = 0;
let accountSeq = 0;

function storedSidebarRatio() {
  const ratio = Number(stored("ui.sidebarRatio", Number.NaN));
  if (Number.isFinite(ratio)) return ratio;
  const legacyWidth = Number(stored("ui.sidebarWidth", Number.NaN));
  if (!Number.isFinite(legacyWidth)) return 0.16;
  const viewportWidth = Number(globalThis.innerWidth) || 1500;
  return legacyWidth / viewportWidth;
}

export const useStore = create((set, get) => ({
  // ---- connection ----
  status: "starting",
  codexHome: null,
  binary: null,
  binaryCandidates: [],
  backendError: null,
  appInfo: null,
  updateStatus: null,
  account: null,
  accountChecked: false,
  requiresOpenaiAuth: false,
  loginStatus: "idle",
  loginError: null,
  loginId: null,
  ...createAgentRuntimeState(),
  ...createProviderSlice(set, get, { stored, persist, key: PREF_KEYS.providers, translate, historyRuntime }),
  ...createProjectsNavigationState(set, get, api),
  ...createConversationState(stored),
  ...createHandoffSlice(set, get, { api, stored, persist, branchRow }),
  ...createSteeringSlice(set, get, { api, runtimeForThread, enqueue: enqueueConversationMessage }),

  // ---- ui ----
  ui: {
    sidebarOpen: stored("ui.sidebarOpen", true),
    sidebarRatio: storedSidebarRatio(),
    rightOpen: stored("ui.rightOpen", false),
    rightTab: stored("ui.rightTab", "review"),
    rightPanelRatio: stored("ui.rightPanelRatio", 0.28),
    rightExpanded: stored("ui.rightExpanded", false),
    terminalLocation: stored("ui.terminalLocation", "bottom"),
    theme: stored("ui.theme", "system"),
    followAgentTheme: stored("ui.followAgentTheme", false),
    language: stored("ui.language", DEFAULT_LANGUAGE),
    commandMenuOpen: false,
    settingsOpen: false,
    updatesOpen: false,
    settingsSection: null, // deep-link target section consumed on open
    pluginsTab: "plugins", // plugins | skills (header-band tabs)
    navView: "chats", // chats | pull-requests | scheduled | sites | plugins
    pinnedProjects: stored("ui.pinnedProjects", []), // cwd strings
    keybindings: stored("ui.keybindings", {}), // command id -> accelerator string
  },
  toasts: [],
  ...createPreferencesSlice(set, get, { runtimeIds: RUNTIME_IDS }),
  profile: null, // { name, username, photo(dataUrl) } from /wham/profiles/me
  renameRequest: 0, // bump to open the thread rename dialog (⌃R)
  draftAt: 0, // when the current new-chat draft was opened (seconds)
  composerPrefill: null, // { text, nonce } — Composer consumes and clears

  setKeybinding(commandId, accel) {
    const next = { ...get().ui.keybindings, [commandId]: accel };
    if (!accel) delete next[commandId];
    get().setUi({ keybindings: next });
    persist("ui.keybindings", next);
  },


  // =======================================================================
  // boot
  // =======================================================================
  async init() {
    await get().initChatHistory().catch((error) => get().toast(error.message, "error"));
    // Hydrate persisted prefs from the file backup first (localStorage may
    // have been wiped by a hard kill; the file mirror is authoritative).
    try {
      const prefs = await api.prefsRead();
      if (api.conversationJournal && prefs) {
        const links = await api.conversationJournal({ action: "read" });
        set(readHandoffs({ ...get().handoffs, ...prefs[HANDOFF_KEY], ...links }));
      }
      if (prefs && typeof prefs === "object") {
        for (const [k, v] of Object.entries(prefs)) {
          try { localStorage.setItem(k, JSON.stringify(v)); } catch {}
        }
        const uiPatch = {};
        for (const k of PERSISTED_UI_KEYS) {
          if (`ui.${k}` in prefs) uiPatch[k] = prefs[`ui.${k}`];
        }
        if (
          !("ui.sidebarRatio" in prefs)
          && Number.isFinite(Number(prefs["ui.sidebarWidth"]))
        ) {
          uiPatch.sidebarRatio = Number(prefs["ui.sidebarWidth"])
            / (Number(globalThis.innerWidth) || 1500);
        }
        set((s) => ({
          ...(!api.conversationJournal && HANDOFF_KEY in prefs && readHandoffs(prefs[HANDOFF_KEY])),
          runtime: "composer.runtime" in prefs ? prefs["composer.runtime"] : s.runtime,
          modelSelections: "composer.models" in prefs ? prefs["composer.models"] : s.modelSelections,
          model: "composer.model" in prefs ? prefs["composer.model"] : s.model,
          mode: "composer.mode" in prefs ? prefs["composer.mode"] : s.mode,
          effort: "composer.effort" in prefs ? prefs["composer.effort"] : s.effort,
          serviceTier: "composer.serviceTier" in prefs ? prefs["composer.serviceTier"] : s.serviceTier,
          permission: "composer.permission" in prefs ? prefs["composer.permission"] : s.permission,
          pinnedThreadIds: prefValue(prefs, "pinnedThreadIds", s.pinnedThreadIds),
          pinnedProjectIds: prefValue(prefs, "pinnedProjectIds", s.pinnedProjectIds),
          pinnedProjectPaths: prefValue(prefs, "pinnedProjectPaths", s.pinnedProjectPaths),
          runtimeOrder: normalizeRuntimeOrder(prefValue(prefs, "runtimeOrder", s.runtimeOrder), RUNTIME_IDS),
          providers: normalizeProviders(prefValue(prefs, "providers", s.providers)),
          projectLayout: normalizeProjectLayout(prefValue(prefs, "projectLayout", s.projectLayout)),
          sidebarEdits: normalizeSidebarEdits(prefValue(prefs, "sidebarEdits", s.sidebarEdits)),
          _pinsInitialized: s._pinsInitialized
            || PREF_KEYS.pinnedThreadIds in prefs
            || PREF_KEYS.pinnedProjectIds in prefs
            || PREF_KEYS.pinnedProjectPaths in prefs
            || LEGACY_PREF_KEYS.pinnedThreadIds in prefs
            || LEGACY_PREF_KEYS.pinnedProjectIds in prefs
            || LEGACY_PREF_KEYS.pinnedProjectPaths in prefs,
          ui: { ...s.ui, ...uiPatch },
        }));
        for (const name of Object.keys(LEGACY_PREF_KEYS)) {
          if (
            !(PREF_KEYS[name] in prefs) &&
            LEGACY_PREF_KEYS[name] in prefs
          ) {
            persist(PREF_KEYS[name], prefs[LEGACY_PREF_KEYS[name]]);
          }
        }
      }
    } catch {}
    get().selectAvailableProvider();
    window.addEventListener("storage", (event) => {
      if (event.key !== PREF_KEYS.providers) return;
      const providers = normalizeProviders(stored(event.key, null));
      for (const id of RUNTIME_IDS) get().setProviderStatus(id, providers[id], { remote: true });
    });
    const applyStatus = ({ status, codexHome, binary, binaryCandidates, error }) => {
      // A missing or disabled Codex must not block other providers.
      if (status === "starting" && get().codexOffline) return;
      const offline = status === "offline";
      set({
        status: offline ? "ready" : status,
        codexOffline: offline,
        ...(offline && { accountChecked: true, requiresOpenaiAuth: true, account: null, _booted: false }),
        codexHome,
        binary,
        binaryCandidates: binaryCandidates || [],
        backendError: error || null,
      });
      if (offline) get().selectAvailableProvider();
      else if (status === "ready") get().bootstrap();
    };
    api.onStatus(applyStatus);
    api.onNotification(({ method, params }) => get().handleNotification(method, params));
    api.onServerRequest((req) => get().handleServerRequest(req));
    api.onAgentRuntimeEvent?.((event) => get().handleAgentRuntimeEvent(event));
    api.onThemeUpdated(() => get().applyTheme());
    // Keep one renderer-side snapshot for every update surface. The main
    // process already caches the latest status, so late renderer loads hydrate
    // once and then follow broadcasts without each view making its own request.
    let receivedLiveUpdateStatus = false;
    let announcedVersion;
    const applyUpdateStatus = (s) => {
      if (!s) return;
      const previous = get().updateStatus;
      set({ updateStatus: s });
      if (s.manualDownload && s.status === "available" && s.version !== announcedVersion) {
        announcedVersion = s.version;
        if (!get().ui.updatesOpen) {
          get().toast(translate(get().ui.language, "Desktop app {version} is available", { version: desktopVersion(s.version) }), "info", {
            label: "View updates", onClick: () => get().setUi({ updatesOpen: true }),
          });
        }
      }
      if (!s.manualDownload && s.status === "downloaded" && previous?.status !== "downloaded") {
        get().toast(`Version ${desktopVersion(s.version) || ""} downloaded — restart to update (Settings → Updates)`);
      }
    };
    api.onUpdateStatus?.((s) => {
      receivedLiveUpdateStatus = true;
      applyUpdateStatus(s);
    });
    api.getUpdateStatus?.()
      .then((s) => {
        if (!receivedLiveUpdateStatus) applyUpdateStatus(s);
      })
      .catch(() => {});
    // Shared Codex state is read only for project metadata and assignments.
    // Pins are migrated once, then owned by the community client prefs file.
    const applyGlobalState = (value) => {
      const gs = value || {};
      if (!get()._pinsInitialized) {
        const pinnedThreadIds = [...new Set(gs["pinned-thread-ids"] || [])];
        const pinnedProjectIds = [...new Set(gs["pinned-project-ids"] || [])];
        const pinnedProjectPaths = [...new Set(get().ui.pinnedProjects || [])];
        set({
          gs,
          pinnedThreadIds,
          pinnedProjectIds,
          pinnedProjectPaths,
          _pinsInitialized: true,
        });
        persist(PREF_KEYS.pinnedThreadIds, pinnedThreadIds);
        persist(PREF_KEYS.pinnedProjectIds, pinnedProjectIds);
        persist(PREF_KEYS.pinnedProjectPaths, pinnedProjectPaths);
        return;
      }
      set({ gs });
    };
    api.gsRead().then(applyGlobalState).catch(() => {});
    api.onGsChanged(() => api.gsRead().then(applyGlobalState).catch(() => {}));
    const appInfo = await api.getAppInfo();
    set({ appInfo, cwd: get().cwd || appInfo.home });
    for (const id of EXTERNAL_RUNTIME_IDS) {
      if (get().providers[id] === "enabled") get().refreshHistory(id);
    }
    get().refreshExternalAuth();
    get().refreshRuntimeCatalog(false);
    get().applyTheme();
    applyAppearance();
    // Status may have become ready before we subscribed — pull it explicitly.
    const st = await api.getStatus().catch(() => null);
    if (st) applyStatus(st);
  },

  applyTheme() {
    const { ui, appInfo } = get();
    const sysDark =
      window.matchMedia?.("(prefers-color-scheme: dark)").matches ??
      appInfo?.theme === "dark";
    const dark = ui.theme === "dark" || (ui.theme === "system" && sysDark);
    document.documentElement.classList.toggle("dark", dark);
  },

  async bootstrap() {
    if (get()._booted) return;
    set({ _booted: true });
    // Appearance is independent of the account and the chat list.
    api.rpc("config/read", {}).then((configResult) => {
      const desktopConfig = configResult?.config?.desktop || {};
      const prefersDark =
        get().ui.theme === "dark"
        || (get().ui.theme === "system"
          && (window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? true));
      setDesktopAppearance(
        prefersDark
          ? desktopConfig.appearanceDarkChromeTheme
          : desktopConfig.appearanceLightChromeTheme,
      );
    }).catch(() => {});
    await get().loadCodexProvider();
  },

  async loadCodexProvider() {
    if (get().providers.codex !== "enabled") {
      set({ accountChecked: true, requiresOpenaiAuth: true });
      get().selectAvailableProvider();
      return;
    }
    try {
      // Startup should use the app-server's cached account state. Forcing a
      // credential refresh here makes the entire renderer wait on the network
      // before it can leave the account-check screen. Explicit sign-in
      // completion still requests a forced refresh below.
      if (get().codexOffline) {
        await api.agentRuntimePrepare("codex");
        return; // The ready notification bootstraps the newly started server.
      }
      const account = await get().refreshAccountAndModels(false);
      if (get().providers.codex === "enabled" && (account || !get().requiresOpenaiAuth)) {
        api.profileRead().then((p) => p && get().providers.codex === "enabled" && set({ profile: p })).catch(() => {});
        await get().loadThreads();
      }
    } catch (e) {
      api.reportDiagnostic("bootstrap_failed", {
        message: e.message,
      }, "error");
      get().toast(`Initialization failed: ${e.message}`, "error");
    }
  },

  async refreshAccountAndModels(refreshToken = false) {
    if (get().providers.codex !== "enabled") return null;
    const seq = ++accountSeq;
    api.reportDiagnostic("account_refresh_started", {
      forceCredentialRefresh: refreshToken,
    });
    const startedAt = Date.now();
    const accountRequest = api.rpc("account/read", { refreshToken });
    // Only the account response is required to decide whether to show sign-in.
    get().refreshCodexModels().catch((error) => {
      api.reportDiagnostic("model_list_failed", { message: error?.message || String(error) }, "warn");
    });
    let accountError = null;
    const acct = await accountRequest.catch((error) => {
      accountError = error?.message || String(error);
      return null;
    });
    if (seq !== accountSeq || get().providers.codex !== "enabled") return null;
    const account = acct?.account ?? null;
    api.reportDiagnostic("account_refresh_completed", {
      accountAvailable: !!account,
      accountError,
      durationMs: Date.now() - startedAt,
      requiresOpenaiAuth: acct?.requiresOpenaiAuth ?? null,
    }, accountError ? "warn" : "info");
    set({
      account,
      accountChecked: true,
      requiresOpenaiAuth: acct?.requiresOpenaiAuth ?? false,
    });
    get().selectAvailableProvider();
    return account;
  },

  async refreshCodexModels() {
    if (get().providers.codex !== "enabled") return;
    const seq = ++modelListSeq;
    const models = await api.rpc("model/list", { limit: 100 });
    if (seq !== modelListSeq || get().providers.codex !== "enabled") return;
    if (models?.data) {
      const visible = models.data
        .filter((m) => !m.hidden)
        .map((m) => ({ ...m, runtime: "codex", provider: "codex" }));
      set((s) => ({
        modelsByRuntime: { ...s.modelsByRuntime, codex: visible },
        runtimeCatalog: {
          ...s.runtimeCatalog,
          codex: { id: "codex", label: "Codex", available: true, models: visible },
        },
        ...(s.runtime === "codex" ? { models: visible } : {}),
      }));
      // A late catalog response must not switch the active provider.
      if (get().runtime !== "codex") return;
      const selected = get().modelSelections.codex || get().model;
      if (!selected || !visible.some((m) => m.model === selected)) {
        const def = visible.find((m) => m.isDefault) || visible[0];
        if (def) get().setModel(def.model, "codex");
      } else {
        set({ model: selected });
      }
    }
  },

  async refreshRuntimeCatalog(refresh = true) {
    const seq = ++runtimeCatalogSeq;
    const { providers } = get();
    const enabled = EXTERNAL_RUNTIME_IDS.filter((id) => providers[id] === "enabled");
    // agy models can wait on the network. Local catalogs should stay usable.
    const groups = [enabled.filter((id) => id !== "antigravity"), enabled.filter((id) => id === "antigravity")];
    await Promise.all(groups.filter((group) => group.length).map((group) => get()._loadRuntimeCatalog(group, refresh, seq)));
  },

  async _loadRuntimeCatalog(group, refresh, seq) {
    try {
      const catalog = await api.agentRuntimeCatalog(refresh, group);
      if (seq !== runtimeCatalogSeq) return;
      const available = Object.fromEntries(Object.entries(catalog || {}).filter(([id]) =>
        group.includes(id) && get().providers[id] === "enabled"));
      const external = Object.fromEntries(Object.entries(available).map(([id, entry]) => [id, entry?.models || []]));
      set((s) => ({
        runtimeCatalog: { ...s.runtimeCatalog, ...available },
        modelsByRuntime: { ...s.modelsByRuntime, ...external },
        ...(external[s.runtime] && { models: external[s.runtime] }),
      }));
      get().selectAvailableProvider();
      const runtime = get().runtime;
      if (external[runtime]) {
        get().setRuntime(runtime, { quiet: true, saveThreadPrefs: false });
        const id = get().activeThreadId;
        if (id && runtime === "antigravity") get()._restoreAntigravityModel(id);
      }
    } catch (error) {
      if (seq !== runtimeCatalogSeq) return;
      get().toast(`Could not load local model providers: ${error.message}`, "error");
    }
  },

  async startExternalLogin(runtime) {
    if (get().preparingAgents?.[runtime]) return;
    set((s) => ({ preparingAgents: { ...s.preparingAgents, [runtime]: true } }));
    api.reportDiagnostic("runtime_login_started", { runtime });
    try {
      await api.agentRuntimeLogin(runtime);
      get().refreshRuntimeCatalog(true);
      api.reportDiagnostic("runtime_login_window_opened", { runtime });
      get().toast(`Complete the ${runtimeLabel(runtime)} sign-in in the window that just opened`, "info");
    } catch (error) {
      api.reportDiagnostic("runtime_login_failed", {
        message: error.message,
        runtime,
      }, "error");
      get().toast(error.message, "error");
    } finally {
      set((s) => ({ preparingAgents: { ...s.preparingAgents, [runtime]: false } }));
    }
  },

  async connectExternalProfile(runtime) {
    api.reportDiagnostic("runtime_profile_login_started", { runtime });
    set((state) => ({
      externalProfileLoading: {
        ...state.externalProfileLoading,
        [runtime]: true,
      },
    }));
    try {
      const result = await api.agentRuntimeProfileLogin(runtime);
      if (result?.status === "connected" && result.profile) {
        set((state) => {
          const current = state.externalAccounts?.[runtime] || {};
          return {
            externalAccounts: {
              ...state.externalAccounts,
              [runtime]: {
                ...current,
                profile: result.profile,
                profileStatus: "connected",
                errors: {
                  ...current.errors,
                  profile: null,
                },
              },
            },
          };
        });
        api.reportDiagnostic("runtime_profile_login_completed", { runtime });
        get().toast(`${runtimeLabel(runtime)} profile connected`, "info");
      } else if (result?.status !== "cancelled") {
        const message = result?.error || `${runtimeLabel(runtime)} profile sign-in was not completed`;
        set((state) => {
          const current = state.externalAccounts?.[runtime] || {};
          return {
            externalAccounts: {
              ...state.externalAccounts,
              [runtime]: {
                ...current,
                profileStatus: result?.status || "unavailable",
                errors: {
                  ...current.errors,
                  profile: message,
                },
              },
            },
          };
        });
        get().toast(message, "error");
      }
      return result;
    } catch (error) {
      api.reportDiagnostic("runtime_profile_login_failed", {
        message: error.message,
        runtime,
      }, "error");
      set((state) => {
        const current = state.externalAccounts?.[runtime] || {};
        return {
          externalAccounts: {
            ...state.externalAccounts,
            [runtime]: {
              ...current,
              profileStatus: "unavailable",
              errors: {
                ...current.errors,
                profile: String(error?.message || error),
              },
            },
          },
        };
      });
      get().toast(error.message, "error");
      return null;
    } finally {
      set((state) => ({
        externalProfileLoading: {
          ...state.externalProfileLoading,
          [runtime]: false,
        },
      }));
    }
  },

  async disconnectExternalProfile(runtime) {
    api.reportDiagnostic("runtime_profile_logout_started", { runtime });
    set((state) => ({
      externalProfileLoading: {
        ...state.externalProfileLoading,
        [runtime]: true,
      },
    }));
    try {
      await api.agentRuntimeProfileLogout(runtime);
      set((state) => {
        const current = state.externalAccounts?.[runtime] || {};
        return {
          externalAccounts: {
            ...state.externalAccounts,
            [runtime]: {
              ...current,
              profile: null,
              profileStatus: "not_connected",
              errors: {
                ...current.errors,
                profile: null,
              },
            },
          },
        };
      });
      await get().refreshExternalAccount(runtime);
      api.reportDiagnostic("runtime_profile_logout_completed", { runtime });
      get().toast(`${runtimeLabel(runtime)} profile disconnected`, "info");
      return true;
    } catch (error) {
      api.reportDiagnostic("runtime_profile_logout_failed", {
        message: error.message,
        runtime,
      }, "error");
      get().toast(error.message, "error");
      return false;
    } finally {
      set((state) => ({
        externalProfileLoading: {
          ...state.externalProfileLoading,
          [runtime]: false,
        },
      }));
    }
  },

  async refreshExternalAuth() {
    const seq = ++externalAuthSeq;
    const { providers } = get();
    if (!hasExternalProvider(providers)) {
      if (!get().externalAuthChecked) set({ externalAuthChecked: true });
      get().selectAvailableProvider();
      return;
    }
    api.reportDiagnostic("external_auth_refresh_started");
    const status = await api.agentRuntimeAuthStatus().catch(() => null);
    if (seq !== externalAuthSeq) return;
    api.reportDiagnostic("external_auth_refresh_completed", {
      claudeLoggedIn: !!status?.claude?.loggedIn,
      antigravityLoggedIn: !!status?.antigravity?.loggedIn,
      kimiLoggedIn: !!status?.kimi?.loggedIn,
      statusAvailable: !!status,
    }, status ? "info" : "warn");
    set((state) => ({
      externalAuth: Object.fromEntries(EXTERNAL_RUNTIME_IDS.map((id) => [
        id, state.providers[id] === "enabled" ? status?.[id] || null : null,
      ])),
      externalAuthChecked: true,
      ...(!status?.kimi?.loggedIn
        ? {
          externalAccounts: { ...state.externalAccounts, kimi: null },
          externalAccountErrors: { ...state.externalAccountErrors, kimi: null },
        }
        : {}),
    }));
    get().selectAvailableProvider();
    const { runtime, models, model } = get();
    if (runtime && runtime !== "codex" && models.length && !models.some((entry) => entry.model === model)) {
      get().setRuntime(runtime, { quiet: true, saveThreadPrefs: false });
    }
  },

  async refreshExternalAccount(runtime, { refresh = false } = {}) {
    if (get().providers[runtime] !== "enabled") return;
    set((state) => ({
      externalAccountLoading: { ...state.externalAccountLoading, [runtime]: true },
      externalAccountErrors: { ...state.externalAccountErrors, [runtime]: null },
    }));
    try {
      const account = await api.agentRuntimeAccount(runtime, refresh);
      if (get().providers[runtime] !== "enabled") return;
      set((state) => ({
        externalAccounts: { ...state.externalAccounts, [runtime]: account },
      }));
      return account;
    } catch (error) {
      set((state) => ({
        externalAccountErrors: {
          ...state.externalAccountErrors,
          [runtime]: String(error?.message || error),
        },
      }));
      return null;
    } finally {
      set((state) => ({
        externalAccountLoading: { ...state.externalAccountLoading, [runtime]: false },
      }));
    }
  },

  async startChatgptLogin() {
    if (get().loginStatus === "starting") return;
    api.reportDiagnostic("chatgpt_login_started");
    set({ loginStatus: "starting", loginError: null, loginId: null });
    try {
      const result = await api.rpc("account/login/start", { type: "chatgpt" });
      if (result?.type !== "chatgpt" || !result.authUrl || !result.loginId) {
        throw new Error("The ChatGPT Desktop Community backend returned an invalid login response.");
      }
      set({ loginId: result.loginId, loginStatus: "waiting" });
      api.reportDiagnostic("chatgpt_login_waiting_for_browser");
      await api.openExternal(result.authUrl);
    } catch (error) {
      api.reportDiagnostic("chatgpt_login_failed", {
        message: error.message,
      }, "error");
      set({ loginStatus: "idle", loginError: error.message, loginId: null });
    }
  },

  async cancelChatgptLogin() {
    const loginId = get().loginId;
    set({ loginStatus: "idle", loginError: null, loginId: null });
    if (loginId) {
      await api.rpc("account/login/cancel", { loginId }).catch(() => {});
    }
  },

  // =======================================================================
  // thread list
  // =======================================================================
  async loadThreads({ append = false, refresh = false, background = false } = {}) {
    if (get().codexOffline || get().providers.codex !== "enabled") return;
    if (background && get()._threadListRequest) return;
    const { threadsCursor, archivedView, searchTerm } = get();
    const request = Symbol();
    const isCurrent = () => get()._threadListRequest === request
      && get().archivedView === archivedView && get().searchTerm === searchTerm;
    api.reportDiagnostic("thread_list_started", { append, archived: archivedView, hasSearch: !!searchTerm });
    set({ _threadListRequest: request, threadsLoading: !background });
    try {
      const rows = new Map(append ? get().threads.map((row) => [row.id, row]) : []);
      const target = refresh ? get().threads.length : 0;
      const seen = new Set();
      let cursor = append ? threadsCursor : null;
      let added = 0;
      do {
        seen.add(cursor);
        const page = await api.rpc("thread/list", {
          archived: archivedView,
          limit: 60,
          sortKey: "updated_at",
          sortDirection: "desc",
          useStateDbOnly: true,
          ...(cursor ? { cursor } : {}),
          ...(searchTerm ? { searchTerm } : {}),
        });
        if (!isCurrent()) return;
        for (const row of page?.data || []) {
          if (get().sessionOwners[row.id] || get().chatVisibility[row.id] || (!archivedView && !belongsToHistory(row, "codex"))) continue;
          if (!rows.has(row.id)) added++;
          rows.set(row.id, row);
        }
        cursor = page?.nextCursor ?? null;
        if (seen.has(cursor)) cursor = null;
      } while (cursor && (!added || rows.size < target));
      const data = [...rows.values()];
      set((s) => ({
        ...(archivedView ? { threads: data } : historyListPatch(s, "codex", data, !append && !searchTerm && !cursor)),
        threadsCursor: cursor,
        _threadListRequest: null,
        threadsLoading: false,
      }));
      api.reportDiagnostic("thread_list_completed", { append, count: added, hasNextPage: !!cursor });
    } catch (e) {
      if (!isCurrent()) return;
      api.reportDiagnostic("thread_list_failed", { append, message: e.message }, "error");
      set({ _threadListRequest: null, threadsLoading: false });
      if (!refresh) get().toast(`Failed to load chats: ${e.message}`, "error");
    }
  },

  loadClaudeThreads(options) {
    return get()._loadExternalHistory("claude", api.claudeHistoryList, options);
  },

  loadKimiThreads(options) {
    return get()._loadExternalHistory("kimi", api.kimiHistoryList, options);
  },

  loadAntigravityThreads(options) {
    return get()._loadExternalHistory("antigravity", api.antigravityHistoryList, options);
  },

  async _loadExternalHistory(runtime, load, { background = false } = {}) {
    if (get().providers[runtime] !== "enabled") return;
    const request = Symbol();
    const requestKey = `_${runtime}ListRequest`;
    const loadingKey = `${runtime}ThreadsLoading`;
    const errorKey = `${runtime}ThreadsError`;
    if (background && get()[requestKey]) return;
    set({ [requestKey]: request, [loadingKey]: !background, [errorKey]: null });
    try {
      const result = await load();
      if (get()[requestKey] !== request) return;
      const sessions = result?.sessions || [];
      const pending = new Set(Object.values(get().externalRunContexts)
        .filter((run) => run.runtime === runtime && run.pendingThreadId)
        .map((run) => run.pendingThreadId));
      set((s) => ({
        ...historyListPatch(s, runtime, pending.size ? sessions.filter((row) => !pending.has(row.id)) : sessions, true),
        [`${runtime}ConfigDir`]: result?.configDir || null,
        [requestKey]: null,
        [loadingKey]: false,
      }));
    } catch (error) {
      if (get()[requestKey] !== request) return;
      set({ [requestKey]: null, [loadingKey]: false, [errorKey]: error.message });
    }
  },

  setArchivedView(v) {
    set({ archivedView: v, activeThreadId: null, threads: [], threadsCursor: null });
    get().loadThreads();
  },

  setSearchTerm(term) {
    set({ searchTerm: term });
    clearTimeout(get()._searchTimer);
    set({
      _searchTimer: setTimeout(() => get().loadThreads(), 250),
    });
  },

  upsertThread({ turns: _turns, ...thread }) {
    if (get().providers.codex !== "enabled") return;
    if (!belongsToHistory(thread, "codex") || get().sessionOwners[thread.id] || get().isChatHidden(thread.id) || get().archivedView) return;
    set((s) => {
      const rest = s.threads.filter((t) => t.id !== thread.id);
      const existing = s.threads.find((t) => t.id === thread.id);
      const merged = existing ? { ...existing, ...thread } : thread;
      const next = [merged, ...rest].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
      return { threads: next };
    });
  },

  // =======================================================================
  // conversation open / create
  // =======================================================================
  _restoreComposer(threadId, runtime) {
    get().setRuntime(runtime, { quiet: true, force: true, saveThreadPrefs: false });
    const current = get().conversations[threadId];
    if (current?.handoffTarget && !current.activeTurnId) {
      get()._mutateConv(threadId, (conv) => ({ ...conv, handoffTarget: null }));
    }
    const prefs = stored(`thread.prefs.${threadId}`, null);
    const models = get().modelsByRuntime[runtime] || [];
    const preferred = prefs?.runtime === runtime && models.find((entry) => entry.model === prefs.model);
    const effort = preferred?.supportedReasoningEfforts?.some((entry) => entry.reasoningEffort === prefs.effort)
      ? prefs.effort : preferred?.defaultReasoningEffort || null;
    set((s) => ({
      activeThreadId: threadId,
      ...(preferred && {
        model: preferred.model,
        modelSelections: { ...s.modelSelections, [runtime]: preferred.model },
        effort,
      }),
      serviceTier: prefs?.serviceTier ?? s.serviceTier,
      permission: prefs?.permission ?? s.permission,
    }));
    if (get().queue.some((item) => item.threadId === threadId)) get().flushQueue(threadId);
  },

  async openThread(threadId) {
    threadId = sessionOwner(get(), threadId) || threadId;
    if (get().isChatHidden(threadId)) return;
    const cur = get().activeThreadId;
    if (cur !== threadId && get().ui.navView === "chats" && !get()._navigating) {
      get().pushNavLocation({ type: "thread", threadId });
    }
    // opening a thread always lands on the chat view (reference behavior)
    get().setUi({ navView: "chats" });
    const link = get().handoffs[threadId];
    if (link) return get().openLinkedThread(threadId, link);
    const running = get().conversations[threadId]?.runRuntime;
    if (running) {
      get()._restoreComposer(threadId, running);
      return;
    }
    if (isExternalThreadId(threadId)) return get()._openExternalThread(threadId, historyRuntime(threadId));
    get()._restoreComposer(threadId, "codex");
    const conv = get().conversations[threadId];
    if (conv?.loaded) return;
    set((s) => ({
      conversations: {
        ...s.conversations,
        [threadId]: {
          thread: s.threads.find((t) => t.id === threadId) || null,
          turns: [],
          activeTurnId: null,
          plan: stored(threadPlanKey(threadId), null),
          tokenUsage: null,
          diff: null,
          loaded: false,
          loading: true,
          error: null,
        },
      },
    }));
    try {
      const res = await api.rpc("thread/read", { threadId, includeTurns: true });
      if (get().isChatHidden(threadId)) return;
      const { turns: rawTurns, ...summary } = res?.thread || {};
      const thread = res?.thread && summary;
      const turns = normalizeTurns(rawTurns);
      const resumedTurnId = [...turns].reverse().find((turn) => turn.status === "inProgress")?.id ?? null;
      // Existing goal, if any.
      api.rpc("thread/goal/get", { threadId })
        .then((g) => {
          const goal = g?.goal ?? (g?.objective ? g : null);
          if (goal) get()._mutateConv(threadId, (c) => ({ ...c, goal }));
        })
        .catch(() => {});
      set((s) => ({
        conversations: {
          ...s.conversations,
          [threadId]: {
            ...(s.conversations[threadId] || {}),
            thread: thread || s.conversations[threadId]?.thread,
            turns,
            activeTurnId: s.conversations[threadId]?.activeTurnId || resumedTurnId,
            loaded: true,
            loading: false,
          },
        },
      }));
      if (thread) get().upsertThread(thread);
    } catch (e) {
      set((s) => ({
        conversations: {
          ...s.conversations,
          [threadId]: { ...(s.conversations[threadId] || {}), loading: false, error: e.message },
        },
      }));
    }
  },

  async _openExternalThread(threadId, runtime) {
    const key = runtime + "Threads";
    get()._restoreComposer(threadId, runtime);
    const existing = get().conversations[threadId];
    if (existing?.loaded || existing?.loading) return;
    const summary = get()[key].find((thread) => thread.id === threadId) || {
      id: threadId,
      sessionId: threadId.slice(runtime.length + 1),
      source: runtime,
      runtime,
      readOnly: false,
      name: runtimeLabel(runtime) + " session",
    };
    set((s) => ({
      conversations: {
        ...s.conversations,
        [threadId]: {
          thread: summary,
          turns: [],
          activeTurnId: null,
          plan: null,
          tokenUsage: null,
          diff: null,
          source: runtime,
          runtime,
          readOnly: false,
          loaded: false,
          loading: true,
          error: null,
        },
      },
    }));
    try {
      const result = await api[runtime + "HistoryRead"](threadId);
      if (get().isChatHidden(threadId) || sessionOwner(get(), threadId)) return;
      const { turns: _turns, ...info } = result?.thread || {};
      const thread = { ...summary, ...info, source: runtime, runtime, readOnly: false };
      if (get().activeThreadId === threadId && get().runtime === runtime) {
        const models = get().modelsByRuntime[runtime];
        if (runtime === "kimi" && thread.model && models.some((m) => m.model === thread.model)) {
          get().setModel(thread.model, runtime);
        } else if (runtime === "antigravity") get()._restoreAntigravityModel(threadId, thread.modelId);
      }
      set((s) => ({
        [key]: [
          thread,
          ...s[key].filter((candidate) => candidate.id !== threadId),
        ].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)),
        conversations: {
          ...s.conversations,
          [threadId]: {
            ...(s.conversations[threadId] || {}),
            thread,
            turns: normalizeTurns(result?.turns),
            nativeVersion: result?.version,
            activeTurnId: null,
            source: runtime,
            runtime,
            readOnly: false,
            loaded: true,
            loading: false,
            error: null,
          },
        },
      }));
    } catch (error) {
      if (!sessionOwner(get(), threadId)) {
        get()._mutateConv(threadId, (conv) => ({ ...conv, loading: false, error: error.message }));
      }
    }
  },

  _restoreAntigravityModel(threadId, modelId = get().conversations[threadId]?.thread?.modelId) {
    if (get().conversations[threadId]?.activeTurnId) return;
    const prefs = stored("thread.prefs." + threadId, null);
    const models = get().modelsByRuntime.antigravity;
    const preferred = prefs?.runtime === "antigravity" && models.find((m) => m.model === prefs.model);
    const selected = preferred || (modelId && models.find((m) => Object.values(m.variants || {}).includes(modelId)));
    if (!selected) return;
    const effort = preferred ? prefs.effort : Object.keys(selected.variants).find((key) => selected.variants[key] === modelId);
    set((state) => ({
      model: selected.model,
      modelSelections: { ...state.modelSelections, antigravity: selected.model },
      effort: selected.supportedReasoningEfforts?.some((e) => e.reasoningEffort === effort)
        ? effort : selected.defaultReasoningEffort || null,
    }));
  },

  newChat() {
    set({ activeThreadId: null, pendingNewThread: false, draftAt: Date.now() / 1000 });
  },

  // Open a fresh draft with the composer prefilled (e.g. skill "Try now").
  newChatWithPrefill(text, skills) {
    set({
      activeThreadId: null,
      pendingNewThread: false,
      draftAt: Date.now() / 1000,
      composerPrefill: { text, skills: skills || null, nonce: Date.now() },
    });
    get().setUi({ navView: "chats" });
  },

  closeThread(threadId) {
    set((s) => {
      const conversations = { ...s.conversations };
      delete conversations[threadId];
      return {
        conversations,
        activeThreadId: s.activeThreadId === threadId ? null : s.activeThreadId,
      };
    });
  },

  // =======================================================================
  // sending
  // =======================================================================
  activeConversation() {
    const { activeThreadId, conversations } = get();
    return activeThreadId ? conversations[activeThreadId] : null;
  },

  isTurnActive(threadId) {
    const conv = threadId ? get().conversations[threadId] : get().activeConversation();
    return !!conv?.activeTurnId;
  },

  async sendMessage(text, images = [], mentions = [], { steer = true } = {}) {
    text = text.trim();
    if (!text && images.length === 0 && mentions.length === 0) return;
    const { activeThreadId, runtime } = get();
    if (get().providers[runtime] !== "enabled") return;
    const current = get().activeConversation();
    if (activeThreadId && (!current?.loaded || get().isChatHidden(activeThreadId))) return;
    if (current?.readOnly) {
      get().toast("This conversation is read-only", "info");
      return;
    }

    if (activeThreadId && current.activeTurnId) {
      return get().sendDuringTurn({
        id: crypto.randomUUID(), threadId: activeThreadId, runtime, text, images, mentions,
        steerTurnId: steer ? current.activeTurnId : null,
      });
    }

    const input = messageInput(text, images, mentions);

    let perm = PERMISSIONS[normalizePermission(get().permission)] || PERMISSIONS.ask;
    const link = get().handoffs[activeThreadId];
    const origin = link?.origin || (activeThreadId ? runtimeForThread(current.thread, activeThreadId) : runtime);
    const previous = link?.hops.at(-1)?.runtime || origin;
    const switching = runtime !== previous;
    if (switching && (current?.handoffTarget !== runtime || current.activeTurnId)) return;
    const cwd = current?.thread?.cwd || (activeThreadId ? undefined : get().cwd || undefined);
    const communityProjectId = get().workspaceId(activeThreadId ? { id: activeThreadId, cwd } : null);
    const model = get().model;
    const effort = get().effort;
    const allowedModels = get().modelsByRuntime[runtime] || [];
    if (!allowedModels.some((candidate) => candidate.model === model)) {
      get().toast(`The selected model does not belong to ${runtimeLabel(runtime)}`, "error");
      return;
    }

    // Optimistic echo: render the user's message and the running state
    // instantly instead of waiting for the app-server's turn/started
    // notification. The local turn is replaced by the real one when
    // turn/started arrives (see handleNotification).
    const localTurnId = `local-turn:${crypto.randomUUID()}`;
    const optimisticTurn = {
      id: localTurnId,
      runtime,
      items: [{ id: `local-item:${crypto.randomUUID()}`, type: "userMessage", content: input }],
    };
    const linked = !!link || switching;
    let plan;
    let reserved = false;
    let threadId = activeThreadId;
    const tempThreadId = activeThreadId ? null : `local-thread:${crypto.randomUUID()}`;
    const shownId = activeThreadId || tempThreadId;
    set((s) => {
      const conv = s.conversations[shownId] || {
        thread: threadId ? null : { cwd: s.cwd, source: runtime, runtime },
        turns: [],
        activeTurnId: null,
        plan: null,
        tokenUsage: null,
        diff: null,
        loaded: true,
        loading: false,
        error: null,
      };
      return {
        activeThreadId: shownId,
        conversations: {
          ...s.conversations,
          [shownId]: {
            ...conv,
            renderKey: conv.renderKey || shownId,
            runRuntime: runtime,
            handoffPhase: switching ? "prepare" : null,
            ...(switching && { plan: null, diff: null, tokenUsage: null }),
            activeTurnId: localTurnId,
            turns: upsertTurn(conv.turns, optimisticTurn),
          },
        },
      };
    });

    try {
      if (linked) {
        const profile = runtime === "codex" ? get().account : get().externalAuth[runtime];
        const account = fingerprint([JSON.stringify([profile?.email, profile?.accountId, profile?.username,
          get()[runtime + "ConfigDir"], get().runtimeCatalog[runtime]?.path])]);
        const workspace = cwd && api.conversationJournal
          ? await api.conversationJournal({ action: "workspace", cwd, communityProjectId }) : get().projectLayout?.links;
        const scope = fingerprint([JSON.stringify([account, cwd, get().permission, workspace])]);
        const prior = link?.hops.slice(link.shared || 0).findLast((part) => part.runtime === runtime);
        if (prior?.account != null && prior.account !== account &&
          !window.confirm("The agent account or configuration changed. Share this conversation with the new profile?")) {
          throw new Error("Sharing cancelled");
        }
        const refresh = current.turns.at(-1)?.items?.some((item) => item.type === "contextCompaction");
        plan = await preparePull(api, current, shownId, origin, runtime, link, { request: text, scope, refresh });
        if (!plan.segment.count) plan.segment.account = account;
        plan.operation = crypto.randomUUID();
        if (plan.readOnly) perm = { approvalPolicy: "never", sandbox: "read-only", sandboxPolicy: { type: "readOnly" } };
        if (get().conversations[shownId]?.activeTurnId !== localTurnId || get().isChatHidden(shownId)) {
          throw new Error("The conversation changed during the handoff");
        }
        if (api.conversationJournal) {
          const receipt = await api.conversationJournal({
            action: "begin", operation: plan.operation, root: shownId, revision: link?.revision,
            pending: { runtime, target: plan.sessionId, boundary: plan.segment.id, inputDigest: fingerprint([text]) },
          });
          if (receipt.unresolved) {
            if (window.confirm("A previous send has no final receipt. Check the agent and your files for completed work. Clear the pending send without retrying it?")) {
              await api.conversationJournal({ action: "release", operation: receipt.unresolved, root: shownId });
            }
            throw new Error("Previous delivery was uncertain. No message was sent.");
          }
          reserved = true;
        }
        threadId = plan.sessionId;
        if (switching || !threadId) {
          get()._mutateConv(shownId, (conv) => conv.activeTurnId === localTurnId
            ? { ...conv, handoffPhase: threadId ? "sync" : "fork" } : conv);
        }
      }
      const context = plan?.context;
      if (runtime !== "codex") {
        const runId = crypto.randomUUID();
        const sessionId = threadId ? threadId.slice(`${runtime}:`.length) : null;
        set((s) => ({
          pendingNewThread: !!tempThreadId,
          externalRunContexts: {
            ...s.externalRunContexts,
            [runId]: {
              runId,
              runtime,
              threadId: shownId,
              turnId: localTurnId,
              newHandoff: linked && !sessionId,
              streamSegmentIndex: 0,
              activeTextKind: null,
              activeTextItemId: null,
              seenToolCallIds: [],
            },
          },
        }));
        const result = await api.agentRuntimeSend({
          runId,
          runtime,
          sessionId,
          latestOnly: linked,
          ...(linked && (switching || !sessionId) && { handoff: true }),
          ...(plan?.nativeHistory && { nativeHistory: plan.nativeHistory }),
          ...(runtime === "antigravity" && sessionId && {
            nativeVersion: linked ? plan.nativeVersion ?? plan.segment.version : current.nativeVersion,
            nativeCount: linked ? plan.segment.offset + plan.segment.count : current.turns.length,
          }),
          prompt: externalPrompt(text, images, mentions, context),
          cwd,
          communityProjectId,
          model,
          effort: effort || undefined,
          permission: plan?.readOnly ? "ask" : normalizePermission(get().permission),
          planMode: !!get().planMode || !!plan?.readOnly,
        });
        const thread = {
          ...(result?.thread || {}),
          source: runtime,
          runtime,
          readOnly: false,
        };
        if (!thread.id?.startsWith(`${runtime}:`) || (threadId && thread.id !== threadId)) {
          throw new Error(`${runtimeLabel(runtime)} returned an invalid session`);
        }
        const latest = result?.turns?.at(-1);
        let added = result.appendOnly ? result.turns.length : 1;
        if (plan) {
          const { segment } = plan;
          added = (result.turnCount ?? result.turns.length) - segment.offset - segment.count;
          if (!latest || added < 1 || added > result.turns.length || added > 1 + (result.steerCount || 0)
            || (context && boundary(result.turns.at(-added)) !== segment.id)
            || (added > 1 && !validateSteeredTurns(result.turns.slice(1 - added), get().conversations[shownId].turns.at(-1)))) {
            throw new Error("The native chat changed while the agent was running");
          }
          get().finishHandoff(shownId, plan, thread.id, latest, result.version, added, result.turns);
        }
        const realThreadId = linked ? shownId : thread.id;
        if (tempThreadId) get().bindWorkspace(realThreadId, communityProjectId);
        set((s) => {
          const conv = s.conversations[shownId] || {};
          const conversations = { ...s.conversations };
          const externalRunContexts = { ...s.externalRunContexts };
          delete externalRunContexts[runId];
          // A steered run may have produced several new native turns.
          const turns = linked || result.appendOnly
            ? [...conv.turns.slice(0, -1), ...reconcileExternalTurns(
                normalizeTurns(result.turns.slice(-added)), conv.turns.slice(-1), localTurnId,
              ).map((turn, i) => {
                const raw = result.turns.at(i - added);
                return { ...turn, runtime, threadId: thread.id, id: thread.id + "/" + raw.id,
                  nativeStamp: turnStamp(runtime, raw), nativeDigest: nativeDigest(raw) };
              })]
            : reconcileExternalTurns(normalizeTurns(result?.turns), conv.turns, localTurnId);
          if (!linked && latest) {
            turns[turns.length - 1] = { ...turns.at(-1), nativeStamp: turnStamp(runtime, latest) };
          }
          if (shownId !== realThreadId) delete conversations[shownId];
          conversations[realThreadId] = {
            ...conv,
            thread: linked ? { ...conv.thread, updatedAt: thread.updatedAt } : thread,
            nativeVersion: result?.version,
            turns,
            activeTurnId: null,
            runRuntime: null,
            handoffTarget: null,
            handoffPhase: null,
            source: origin,
            runtime: origin,
            readOnly: false,
            loaded: true,
            loading: false,
            error: null,
          };
          return {
            activeThreadId: s.activeThreadId === shownId ? realThreadId : s.activeThreadId,
            conversations,
            pendingNewThread: false,
            externalRunContexts,
            approvals: s.approvals.filter((approval) => approval.runId !== runId),
            queue: s.queue.map((queued) => queued.threadId === shownId ? { ...queued, threadId: realThreadId } : queued),
            ...(get().isChatHidden(realThreadId) ? {} : linked
              ? updatedChat(s, realThreadId, origin) : {
                  [runtime + "Threads"]: [thread, ...s[runtime + "Threads"].filter((candidate) => candidate.id !== realThreadId)]
                    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)),
                }),
          };
        });
        if (get().activeThreadId === realThreadId) get()._saveThreadPrefs();
        get().flushQueue(realThreadId);
        return;
      }

      let startedThread;
      if (!threadId) {
        if (tempThreadId) set({ pendingNewThread: true });
        const startParams = {
          model: model || undefined,
          cwd,
          communityProjectId,
          serviceTier: get().serviceTier || undefined,
          serviceName: `chatgpt-desktop-${get().mode === "chatgpt" ? "chatgpt" : "codex"}`,
          threadSource: get().mode === "chatgpt" ? "chatgpt" : "codex",
        };
        if (perm.approvalPolicy) startParams.approvalPolicy = perm.approvalPolicy;
        if (perm.approvalsReviewer) startParams.approvalsReviewer = perm.approvalsReviewer;
        if (perm.sandbox) startParams.sandbox = perm.sandbox;
        const res = await api.rpc("thread/start", startParams);
        startedThread = res?.thread;
        threadId = startedThread?.id;
        set({ pendingNewThread: false });
        if (!threadId) throw new Error("thread/start returned no thread");
        if (plan && (startedThread.turns?.length || threadId === shownId || threadId === plan.base.sessionId
          || get().sessionOwners[threadId] || get().handoffs[threadId])) {
          throw new Error("Expected a new Codex session");
        }
      }
      if (tempThreadId) {
        get().bindWorkspace(threadId, communityProjectId);
        get().upsertThread(startedThread);
        // move the optimistic conversation onto the real thread id
        set((s) => {
          const conv = s.conversations[tempThreadId];
          const conversations = { ...s.conversations };
          delete conversations[tempThreadId];
          conversations[threadId] = { ...(conv || {}), thread: startedThread };
          return {
            activeThreadId: s.activeThreadId === shownId ? threadId : s.activeThreadId,
            conversations,
            queue: s.queue.map((item) => item.threadId === shownId ? { ...item, threadId } : item),
          };
        });
        if (get().activeThreadId === threadId) get()._saveThreadPrefs();
      } else if (plan) {
        set((s) => ({
          pendingCodex: { ...s.pendingCodex, [threadId]: { root: shownId, plan } },
        }));
      }

      const turnParams = {
        threadId,
        input,
        cwd,
        communityProjectId,
        model: model || undefined,
        effort: effort || undefined,
        serviceTier: get().serviceTier || undefined,
        clientUserMessageId: crypto.randomUUID(),
        responsesapiClientMetadata: {
          desktop_mode: get().mode === "chatgpt" ? "chatgpt" : "codex",
        },
      };
      if (perm.approvalPolicy) turnParams.approvalPolicy = perm.approvalPolicy;
      if (perm.approvalsReviewer) turnParams.approvalsReviewer = perm.approvalsReviewer;
      if (perm.sandboxPolicy) turnParams.sandboxPolicy = perm.sandboxPolicy;
      if (get().planMode && model) {
        turnParams.collaborationMode = {
          mode: "plan",
          settings: { model, reasoning_effort: effort || null },
        };
      }
      // thread/read can inspect an unloaded thread. Resume on demand and
      // retry only the failed RPC, never an already accepted context import.
      const request = async (method, params) => {
        try {
          return await api.rpc(method, params);
        } catch (e) {
          if (!/thread not found/i.test(e?.message || "")) throw e;
          const resumed = await api.rpc("thread/resume", { threadId });
          if (resumed?.thread?.id !== threadId) throw new Error("Could not resume the selected Codex thread");
          return api.rpc(method, params);
        }
      };
      if (plan?.codexItems?.length) {
        const result = await request("thread/inject_items", { threadId, items: plan.codexItems });
        if (!result || typeof result !== "object") throw new Error("Codex did not acknowledge native history");
      }
      const started = await request("turn/start", turnParams);
      if (plan && get().pendingCodex[threadId]?.plan === plan) {
        get().finishHandoff(shownId, plan, threadId, started?.turn);
      }
    } catch (e) {
      if (reserved) api.conversationJournal({ action: "unknown", root: shownId, operation: plan.operation }).catch(() => {});
      set((s) => {
        const externalRunContexts = { ...s.externalRunContexts };
        const failedRunId = Object.values(externalRunContexts)
          .find((context) => context.threadId === shownId && context.turnId === localTurnId)
          ?.runId;
        if (failedRunId) delete externalRunContexts[failedRunId];
        return {
          pendingNewThread: false,
          externalRunContexts,
          approvals: failedRunId
            ? s.approvals.filter((approval) => approval.runId !== failedRunId)
            : s.approvals,
        };
      });
      // roll back the optimistic turn (and the temp draft conversation)
      set((s) => {
        const conversations = { ...s.conversations };
        const failedId = tempThreadId && threadId ? threadId : shownId;
        const conv = conversations[failedId];
        if (conv) {
          conversations[failedId] = {
            ...conv,
            runRuntime: null,
            handoffPhase: null,
            activeTurnId: conv.activeTurnId === localTurnId ? null : conv.activeTurnId,
            turns: conv.turns.filter((t) => t.id !== localTurnId),
          };
        }
        if (tempThreadId) delete conversations[tempThreadId];
        return { conversations, activeThreadId: tempThreadId && s.activeThreadId === tempThreadId ? null : s.activeThreadId };
      });
      get().toast(`Send failed: ${e.message}`, "error");
      return false;
    } finally {
      if (plan && get().pendingCodex[threadId]?.plan === plan) {
        const pendingCodex = { ...get().pendingCodex };
        delete pendingCodex[threadId];
        set({ pendingCodex });
      }
    }
  },

  async interrupt() {
    const conv = get().activeConversation();
    const threadId = get().activeThreadId;
    if (conv?.readOnly) return;
    if (!conv?.activeTurnId || !threadId) return;
    try {
      const runtime = conv.runRuntime || get().handoffs[threadId]?.hops.at(-1)?.runtime || runtimeForThread(conv.thread, threadId);
      if (runtime === "codex") {
        const id = get().handoffs[threadId]?.sessions.codex || threadId;
        if (!conv.activeTurnId.startsWith("local-turn:")) await api.rpc("turn/interrupt", { threadId: id, turnId: conv.activeTurnId });
      } else {
        const context = Object.values(get().externalRunContexts || {})
          .find((candidate) => candidate.threadId === threadId);
        if (context?.runId) {
          await api.agentRuntimeCancel(context.runId);
          set((s) => ({
            approvals: s.approvals.filter((approval) => approval.runId !== context.runId),
          }));
        }
      }
    } catch (e) {
      get().toast(`Stop failed: ${e.message}`, "error");
    }
  },

  flushQueue(threadId) {
    const { queue } = get();
    const next = queue.find((q) => q.threadId === threadId);
    if (!next) return;
    // A deferred message must never use another chat or a newly selected agent.
    setTimeout(() => {
      const state = get();
      if (state.activeThreadId !== threadId || !state.conversations[threadId]?.loaded || state.isTurnActive(threadId)
        || !state.queue.includes(next) || (next.runtime && next.runtime !== state.runtime)) return;
      set({ queue: state.queue.filter((q) => q !== next) });
      state.sendMessage(next.text, next.images, next.mentions);
    }, 60);
  },

  clearQueue(threadId) {
    set((s) => ({ queue: s.queue.filter((q) => q.threadId !== threadId) }));
  },

  removeQueuedMessage(threadId, id) {
    set((s) => ({
      queue: removeConversationQueueItem(s.queue, threadId, id),
    }));
  },

  // =======================================================================
  // thread actions
  // =======================================================================
  async renameThread(threadId, name) {
    if (isExternalThreadId(threadId)) {
      get().setSidebarEdit("threadNames", threadId, name);
      return;
    }
    try {
      await api.rpc("thread/name/set", { threadId, name });
      set((s) => ({
        threads: s.threads.map((t) => (t.id === threadId ? { ...t, name } : t)),
        conversations: {
          ...s.conversations,
          ...(s.conversations[threadId]
            ? { [threadId]: { ...s.conversations[threadId], thread: { ...s.conversations[threadId].thread, name } } }
            : {}),
        },
      }));
    } catch (e) {
      get().toast(`Rename failed: ${e.message}`, "error");
    }
  },

  // =======================================================================
  // composer prefs
  // =======================================================================
  setRuntime(runtime, { quiet = false, force = false, saveThreadPrefs = true } = {}) {
    if (get().providers[runtime] !== "enabled") return false;
    const activeId = get().activeThreadId;
    const catalog = get().runtimeCatalog[runtime];
    if (!force && catalog && catalog.available === false) {
      if (!quiet) get().toast(catalog.error || `${runtimeLabel(runtime)} is unavailable`, "error");
      return false;
    }
    if (!force && !runtimeConnected(get(), runtime)) {
      if (!quiet) get().toast(`Sign in to ${runtimeLabel(runtime)} first (Settings → Account)`, "info");
      return false;
    }
    const models = get().modelsByRuntime[runtime] || [];
    if (!force && !models.length) {
      if (!quiet) get().toast(`${runtimeLabel(runtime)} has no available models`, "error");
      return false;
    }
    if (!force && activeId && runtime !== get().runtime) {
      if (quiet || !canSwitchAgent(get())) return false;
      const link = get().handoffs[activeId];
      const origin = link?.origin || runtimeForThread(get().activeConversation()?.thread, activeId);
      const previous = link?.hops.at(-1)?.runtime || origin;
      // Picking a model previews the agent. Only sendMessage may start a transfer.
      get()._mutateConv(activeId, (conv) => ({
        ...conv, handoffTarget: runtime === previous ? null : runtime,
      }));
    }
    const selections = { ...get().modelSelections };
    const selected = models.length
      ? models.some((m) => m.model === selections[runtime])
        ? selections[runtime]
        : (models.find((m) => m.isDefault) || models[0]).model
      : selections[runtime] || null;
    selections[runtime] = selected;
    const selectedModel = models.find((m) => m.model === selected);
    const currentEffort = get().effort;
    const supportsEffort = selectedModel?.supportedReasoningEfforts?.some((entry) => entry.reasoningEffort === currentEffort);
    const effort = selectedModel
      ? supportsEffort ? currentEffort : selectedModel.defaultReasoningEffort || null
      : null;
    set({ runtime, models, model: selected, modelSelections: selections, effort });
    persist("composer.runtime", runtime);
    persist("composer.models", selections);
    if (selected) persist("composer.model", selected);
    persist("composer.effort", effort);
    if (saveThreadPrefs) get()._saveThreadPrefs();
    return true;
  },
  setModel(model, requestedRuntime = null) {
    // A model name is not a provider identity. Unqualified choices stay local.
    const runtime = requestedRuntime || get().runtime;
    if (get().providers[runtime] !== "enabled") return false;
    const models = get().modelsByRuntime[runtime] || [];
    const m = models.find((x) => x.model === model);
    if (!m) {
      get().toast(`Model "${model}" does not belong to ${runtimeLabel(runtime)}`, "error");
      return false;
    }
    if (runtime !== get().runtime && !get().setRuntime(runtime, { saveThreadPrefs: false })) return false;
    const selections = { ...get().modelSelections, [runtime]: model };
    set({ model, modelSelections: selections, models });
    persist("composer.runtime", runtime);
    persist("composer.models", selections);
    persist("composer.model", model);
    if (m && !m.supportedReasoningEfforts?.some((e) => e.reasoningEffort === get().effort)) {
      get().setEffort(m.defaultReasoningEffort || null);
    }
    get()._saveThreadPrefs();
    return true;
  },
  setEffort(effort) {
    set({ effort });
    persist("composer.effort", effort);
    get()._saveThreadPrefs();
  },
  setServiceTier(tier) {
    set({ serviceTier: tier });
    persist("composer.serviceTier", tier);
    get()._saveThreadPrefs();
  },
  setPermission(p) {
    set({ permission: p });
    persist("composer.permission", p);
    get()._saveThreadPrefs();
  },
  // Per-thread composer prefs: the official client remembers model / effort /
  // tier / permission per conversation. Saved whenever they change while a
  // thread is active, restored on openThread.
  _saveThreadPrefs() {
    const id = get().activeThreadId;
    if (!id || get().conversations[id]?.readOnly || get().conversations[id]?.handoffTarget) return;
    persist(`thread.prefs.${id}`, {
      runtime: get().runtime,
      model: get().model,
      effort: get().effort,
      serviceTier: get().serviceTier,
      permission: get().permission,
    });
  },
  setMode(mode) {
    set({ mode });
    persist("composer.mode", mode);
  },
  setPlanMode(v) {
    set({ planMode: !!v });
    persist("composer.planMode", !!v);
  },
  setCwd(cwd, draftProjectId = null) {
    set({ cwd, draftProjectId });
    persist("composer.cwd", cwd);
    persist("composer.projectId", draftProjectId);
  },
  async pickCwd() {
    const dir = await api.pickDirectory(get().cwd);
    if (!dir) return;
    const project = get().addLocalProject(dir);
    get().setCwd(dir, project?.id);
  },

  // =======================================================================
  // approvals
  // =======================================================================
  handleServerRequest({ id, method, params }) {
    const threadId = get().pendingCodex[params.threadId]?.root || get().sessionOwners[params.threadId] || params.threadId;
    const base = { reqId: id, method, raw: params, threadId, turnId: params.turnId, itemId: params.itemId };
    let approval = null;
    switch (method) {
      case "item/commandExecution/requestApproval":
      case "execCommandApproval": {
        const command = params.command ?? (Array.isArray(params.parsedCmd) ? params.parsedCmd.map((c) => c.command).join(" && ") : "");
        approval = {
          ...base,
          kind: "command",
          legacy: method === "execCommandApproval",
          title: "Allow this command?",
          command: Array.isArray(command) ? command.join(" ") : command,
          cwd: params.cwd,
          reason: params.reason,
        };
        break;
      }
      case "item/fileChange/requestApproval":
      case "applyPatchApproval": {
        approval = {
          ...base,
          kind: "fileChange",
          legacy: method === "applyPatchApproval",
          title: "Allow file changes?",
          reason: params.reason,
          files: params.fileChanges ? Object.keys(params.fileChanges) : null,
        };
        break;
      }
      case "item/permissions/requestApproval": {
        approval = { ...base, kind: "permissions", title: "Grant permissions?", reason: params.reason, permissions: params.permissions };
        break;
      }
      case "item/tool/requestUserInput": {
        approval = { ...base, kind: "userInput", title: "Input requested", questions: params.questions || [] };
        break;
      }
      case "mcpServer/elicitation/request": {
        approval = { ...base, kind: "elicitation", title: params.message || "Request", mode: params.mode };
        break;
      }
      case "item/tool/call": {
        const message = "Dynamic tool calls are not supported by this client";
        const contentItems = [{ type: "inputText", text: message }];
        if (params.threadId && params.turnId && params.callId) {
          get()._upsertItem(params.threadId, params.turnId, {
            id: `dynamic-tool:${params.callId}`,
            type: "dynamicToolCall",
            tool: params.tool || "tool",
            namespace: params.namespace ?? null,
            arguments: params.arguments,
            status: "failed",
            success: false,
            contentItems,
            error: { message },
          }, true);
        }
        api.respond(id, { success: false, contentItems });
        return;
      }
      default: {
        api.respond(id, null, `Unsupported server request: ${method}`);
        return;
      }
    }
    set((s) => ({ approvals: [...s.approvals, approval] }));
  },

  answerApproval(reqId, decision, extra) {
    const a = get().approvals.find((x) => x.reqId === reqId);
    if (!a) return;
    if (a.kind === "externalPermission") {
      api.agentRuntimePermissionResponse(a.permissionId, decision).catch((error) => {
        get().toast(`Approval failed: ${error.message}`, "error");
      });
      set((s) => ({ approvals: s.approvals.filter((x) => x.reqId !== reqId) }));
      return;
    }
    let result;
    if (a.kind === "userInput") {
      result = { answers: extra?.answers ?? {} };
    } else if (a.kind === "elicitation") {
      result = { action: decision }; // accept | decline | cancel
    } else if (a.kind === "permissions") {
      result = { permissions: a.raw?.permissions ?? {}, scope: decision === "acceptForSession" ? "session" : "turn" };
      if (decision === "decline" || decision === "cancel") result = { permissions: {}, scope: "turn" };
    } else {
      // command / fileChange
      let d = decision; // accept | acceptForSession | acceptWithAmendment | decline | cancel
      if (d === "acceptWithAmendment") {
        const amendment = a.raw?.proposedExecpolicyAmendment || [];
        result = a.legacy
          ? { decision: { approved_execpolicy_amendment: { proposed_execpolicy_amendment: amendment } } }
          : { decision: { acceptWithExecpolicyAmendment: { execpolicy_amendment: amendment } } };
      } else {
        if (a.legacy) {
          d = { accept: "approved", acceptForSession: "approved_for_session", decline: "denied", cancel: "abort" }[d] || "denied";
        }
        result = { decision: d };
      }
    }
    api.respond(reqId, result);
    set((s) => ({ approvals: s.approvals.filter((x) => x.reqId !== reqId) }));
  },

  // =======================================================================
  // notifications
  // =======================================================================
  handleAgentRuntimeEvent(event) {
    const context = get().externalRunContexts?.[event?.runId];
    if (
      !context ||
      !event ||
      event.runId !== context.runId ||
      event.runtime !== context.runtime
    ) {
      return;
    }
    if (event.handoffReady) {
      get()._mutateConv(context.threadId, (conv) =>
        conv.activeTurnId === context.turnId && conv.handoffPhase ? { ...conv, handoffPhase: null } : conv);
      return;
    }
    if (typeof event.steering === "boolean") {
      set((s) => ({ externalRunContexts: {
        ...s.externalRunContexts,
        [context.runId]: { ...context, steering: event.steering },
      } }));
      if (event.steering) get().drainSteering(context.threadId, context.turnId);
      return;
    }
    if (context.newHandoff && event.createdSessionId) {
      const id = context.runtime + ":" + event.createdSessionId;
      const key = context.runtime + "Threads";
      if (context.pendingThreadId || sessionOwner(get(), id) || get().handoffs[id] || id === context.threadId
        || get().conversations[id]?.activeTurnId) return;
      set((s) => {
        const conversations = { ...s.conversations };
        delete conversations[id];
        return {
          conversations,
          activeThreadId: s.activeThreadId === id ? context.threadId : s.activeThreadId,
          [key]: s[key].filter((row) => row.id !== id),
          externalRunContexts: {
            ...s.externalRunContexts,
            [context.runId]: { ...context, pendingThreadId: id },
          },
        };
      });
      return;
    }
    if (context.runtime === "claude" && event.activityItem?.id) {
      const item = event.activityItem;
      get()._upsertItem(context.threadId, context.turnId, {
        ...item,
        id: `claude-live:${context.runId}:${item.id}`,
      }, item.status !== "inProgress");
      return;
    }
    if (event.permissionRequest?.id) {
      const request = event.permissionRequest;
      set((s) => {
        const reqId = `external-permission:${request.id}`;
        if (s.approvals.some((approval) => approval.reqId === reqId)) return {};
        return {
          approvals: [...s.approvals, {
            reqId,
            permissionId: request.id,
            runId: context.runId,
            providerLabel: runtimeLabel(context.runtime),
            kind: "externalPermission",
            title: request.toolCall?.title
              ? `Allow ${request.toolCall.title}?`
              : `${runtimeLabel(context.runtime)} requests permission`,
            threadId: context.threadId,
            turnId: context.turnId,
            itemId: request.toolCall?.toolCallId || null,
            options: request.options || [],
            toolCall: request.toolCall || null,
          }],
        };
      });
      return;
    }
    const update = event.update;
    if (!update?.sessionUpdate) return;
    const { threadId, turnId } = context;

    switch (update.sessionUpdate) {
      case "agent_message_chunk": {
        const delta = acpText(update.content);
        if (!delta) return;
        const segment = allocateExternalTextSegment(
          get().externalRunContexts[event.runId],
          "message",
        );
        if (segment.context !== context) {
          set((s) => ({
            externalRunContexts: {
              ...s.externalRunContexts,
              [event.runId]: segment.context,
            },
          }));
        }
        get()._appendToItem(
          threadId,
          turnId,
          segment.itemId,
          "agentMessage",
          (item) => ({ ...item, text: (item.text || "") + delta }),
        );
        break;
      }
      case "agent_thought_chunk": {
        const delta = acpText(update.content);
        if (!delta) return;
        const segment = allocateExternalTextSegment(
          get().externalRunContexts[event.runId],
          "reasoning",
        );
        if (segment.context !== context) {
          set((s) => ({
            externalRunContexts: {
              ...s.externalRunContexts,
              [event.runId]: segment.context,
            },
          }));
        }
        get()._appendToItem(
          threadId,
          turnId,
          segment.itemId,
          "reasoning",
          (item) => {
            const content = [...(item.content || [])];
            content[0] = (content[0] || "") + delta;
            return { ...item, summary: item.summary || [], content };
          },
        );
        break;
      }
      case "tool_call":
      case "tool_call_update": {
        if (!update.toolCallId) return;
        const latestContext = get().externalRunContexts[event.runId];
        const nextContext = markExternalToolSegment(latestContext, update.toolCallId);
        if (nextContext !== latestContext) {
          set((s) => ({
            externalRunContexts: {
              ...s.externalRunContexts,
              [event.runId]: nextContext,
            },
          }));
        }
        const itemId = `external-tool:${context.runId}:${update.toolCallId}`;
        const status = acpToolStatus(update.status);
        const item = {
          id: itemId,
          type: "dynamicToolCall",
          status,
        };
        if (update.kind) item.kind = update.kind;
        if (update.locations?.[0]?.path) item.path = update.locations[0].path;
        if (update.namespace !== undefined) item.namespace = update.namespace;
        const argumentsValue = acpToolArguments(update);
        if (argumentsValue !== undefined) item.arguments = argumentsValue;
        const name = update.title || update.tool || update.name;
        if (name) item.tool = name;
        const completed = status === "completed" || status === "failed";
        if (completed) {
          const output = update.rawOutput !== undefined
            ? update.rawOutput
            : acpToolOutput(update.content);
          item.success = status === "completed";
          item.contentItems = dynamicToolContentItems(output);
          item.result = { content: output ?? "" };
          if (status === "failed") {
            item.error = {
              message: typeof output === "string" ? output : runtimeLabel(context.runtime) + " tool call failed",
            };
          }
        }
        get()._upsertItem(threadId, turnId, item, completed);
        break;
      }
      case "plan": {
        const steps = (update.entries || []).map((entry) => ({
          step: entry.content || "",
          status: entry.status === "completed" ? "completed" : entry.status || "pending",
        }));
        get()._mutateConv(threadId, (conversation) => ({
          ...conversation,
          plan: { steps, explanation: null },
        }));
        break;
      }
      default:
        break;
    }
  },

  handleNotification(method, params) {
    const s = get();
    const nativeId = params?.threadId;
    const pending = s.pendingCodex[nativeId];
    const root = pending?.root || s.sessionOwners[nativeId];
    // Names, archive and deletion events belong to the native session only.
    if (root && !["thread/name/updated", "thread/archived", "thread/deleted", "thread/unarchived"].includes(method)) {
      params = { ...params, threadId: root };
    }
    const linked = s.handoffs[params?.threadId];
    const hop = pending?.plan.segment || linked?.hops.at(-1);
    // A detached native thread may still emit events from another client.
    if (linked && !pending && (method.startsWith("turn/") || method.startsWith("item/")
      || method === "thread/tokenUsage/updated" || method === "error")) {
      const conv = s.conversations[params.threadId];
      const turnId = params.turn?.id || params.turnId;
        if (linked.sessions.codex !== nativeId || hop?.runtime !== "codex"
        || conv?.runRuntime !== "codex" || (turnId && turnId !== hop.tail)) return;
    }
    const clean = (item) => hop?.runtime === "codex" && !hop.codexContext && item?.type === "userMessage"
      ? displayItem(item, (id) => id === hop.id) : item;
    switch (method) {
      case "thread/started":
        if (params.thread) s.upsertThread(params.thread);
        break;
      case "thread/name/updated": {
        const { threadId, threadName } = params;
        set((st) => ({
          threads: st.threads.map((t) => (t.id === threadId ? { ...t, name: threadName } : t)),
          conversations: st.conversations[threadId]
            ? { ...st.conversations, [threadId]: { ...st.conversations[threadId], thread: { ...st.conversations[threadId].thread, name: threadName } } }
            : st.conversations,
        }));
        break;
      }
      case "thread/status/changed": {
        set((st) => ({
          threads: st.threads.map((t) => (t.id === params.threadId ? { ...t, status: params.status } : t)),
        }));
        break;
      }
      case "thread/archived":
      case "thread/deleted":
        set({ _threadListRequest: null, threadsLoading: false });
        s.forgetSourceChat(params.threadId);
        break;
      case "thread/unarchived":
        s.loadThreads({ refresh: true });
        break;
      case "turn/started": {
        const localTurnId = s.conversations[params.threadId]?.activeTurnId;
        if (pending) {
          s.finishHandoff(root, pending.plan, nativeId, params.turn);
          const pendingCodex = { ...get().pendingCodex };
          delete pendingCodex[nativeId];
          set({ pendingCodex });
        }
        s._mutateConv(params.threadId, (c) => {
          const turn = { ...params.turn, threadId: nativeId, runtime: "codex", items: normalizeItems(params.turn?.items).map(clean) };
          // An early steer can arrive before the server echoes the initial
          // prompt. Reserve its position so corrections stay below it.
          if (!turn.items.length && localTurnId?.startsWith("local-turn:") && c.turns.at(-1)?.id === localTurnId) {
            turn.items = c.turns.at(-1).items;
          }
          return {
            ...c,
            runRuntime: "codex",
            handoffTarget: null,
            handoffPhase: null,
            activeTurnId: params.turn?.id,
            // the real turn replaces the optimistic local echo
            turns: upsertTurn(c.turns.filter((t) => t.id !== c.activeTurnId || !String(t.id).startsWith("local-turn:")), turn),
          };
        });
        if (pending && get().activeThreadId === params.threadId) get()._saveThreadPrefs();
        s.drainSteering(params.threadId, localTurnId);
        break;
      }
      case "turn/completed": {
        // Codex may deliver the user message only via item/completed. Hash
        // the same full exchange that thread/read will return after restart.
        const live = s.conversations[params.threadId]?.turns.findLast((t) => t.id === params.turn.id);
        const completed = mergeCodexCompletion(params.turn, live);
        if (linked) s.completeCodexHandoff(params.threadId, completed);
        s._mutateConv(params.threadId, (c) => {
          const turn = { ...completed, threadId: nativeId, runtime: "codex", items: completed.items.map(clean),
            ...(completed.items.length && { nativeDigest: nativeDigest(completed) }) };
          return {
            ...c,
            runRuntime: c.activeTurnId === params.turn?.id ? null : c.runRuntime,
            activeTurnId: c.activeTurnId === params.turn?.id ? null : c.activeTurnId,
            turns: upsertTurn(c.turns, turn),
          };
        });
        set((st) => updatedChat(st, params.threadId, runtimeForThread(null, params.threadId)));
        s.flushQueue(params.threadId);
        break;
      }
      case "turn/plan/updated": {
        const plan = { steps: params.plan || [], explanation: params.explanation };
        persist(threadPlanKey(params.threadId), plan);
        s._mutateConv(params.threadId, (c) => ({ ...c, plan }));
        break;
      }
      case "turn/diff/updated":
        s._mutateConv(params.threadId, (c) => ({ ...c, diff: params.diff }));
        break;
      case "thread/tokenUsage/updated":
        s._mutateConv(params.threadId, (c) => ({ ...c, tokenUsage: params.tokenUsage }));
        break;
      case "thread/goal/updated":
        s._mutateConv(params.threadId, (c) => ({ ...c, goal: params.goal ?? { objective: params.objective, status: params.status, tokenBudget: params.tokenBudget } }));
        break;
      case "thread/goal/cleared":
        persist(threadPlanKey(params.threadId), null);
        s._mutateConv(params.threadId, (c) => ({ ...c, goal: null, plan: null }));
        break;
      case "item/started":
      case "item/completed": {
        const completed = method === "item/completed";
        const item = clean(params.item);
        const needsStatus = !item?.status && ["commandExecution", "fileChange", "webSearch", "mcpToolCall", "dynamicToolCall"].includes(item?.type);
        s._upsertItem(params.threadId, params.turnId, needsStatus
          ? { ...item, status: completed ? "completed" : "inProgress" }
          : item, completed);
        break;
      }
      case "item/agentMessage/delta":
        s._appendToItem(params.threadId, params.turnId, params.itemId, "agentMessage", (it) => ({
          ...it,
          text: (it.text || "") + params.delta,
        }));
        break;
      case "item/plan/delta":
        s._appendToItem(params.threadId, params.turnId, params.itemId, "plan", (it) => ({
          ...it,
          text: (it.text || "") + params.delta,
        }));
        break;
      case "item/reasoning/summaryTextDelta":
        s._appendToItem(params.threadId, params.turnId, params.itemId, "reasoning", (it) => {
          const summary = [...(it.summary || [])];
          summary[params.summaryIndex] = (summary[params.summaryIndex] || "") + params.delta;
          return { ...it, summary };
        });
        break;
      case "item/reasoning/textDelta":
        s._appendToItem(params.threadId, params.turnId, params.itemId, "reasoning", (it) => {
          const content = [...(it.content || [])];
          content[params.contentIndex] = (content[params.contentIndex] || "") + params.delta;
          return { ...it, content };
        });
        break;
      case "item/commandExecution/outputDelta":
        s._appendToItem(params.threadId, params.turnId, params.itemId, "commandExecution", (it) => ({
          ...it,
          aggregatedOutput: (it.aggregatedOutput || "") + params.delta,
        }));
        break;
      case "item/fileChange/outputDelta":
        s._appendToItem(params.threadId, params.turnId, params.itemId, "fileChange", (it) => ({
          ...it,
          output: (it.output || "") + params.delta,
        }));
        break;
      case "item/fileChange/patchUpdated":
        s._appendToItem(params.threadId, params.turnId, params.itemId, "fileChange", (it) => ({
          ...it,
          changes: params.changes,
        }));
        break;
      case "item/mcpToolCall/progress":
        s._appendToItem(params.threadId, params.turnId, params.itemId, "mcpToolCall", (it) => ({
          ...it,
          progressMessage: params.message,
          status: it.status || "inProgress",
        }));
        break;
      case "error":
        s.toast(params.error?.message || "Unknown error", "error");
        s._mutateConv(params.threadId, (c) => params.willRetry ? c : { ...c, activeTurnId: null, runRuntime: null });
        break;
      case "warning":
        // the app-server nags about experimental feature flags on every boot;
        // the reference client doesn't surface that one.
        if (!/under-development features/i.test(params.message || "")) {
          s.toast(params.message || "Warning", "warn");
        }
        break;
      case "account/login/completed":
        api.reportDiagnostic("chatgpt_login_completed_notification", {
          message: params.success ? null : params.error,
          success: !!params.success,
        }, params.success ? "info" : "error");
        if (!params.success) {
          set({
            loginStatus: "idle",
            loginError: params.error || "ChatGPT sign-in failed.",
            loginId: null,
          });
          break;
        }
        set({ loginStatus: "completing", loginError: null });
        s.refreshAccountAndModels(true)
          .then((account) => {
            if (!account) throw new Error("Sign-in completed, but no local account was returned.");
            api.reportDiagnostic("chatgpt_login_account_ready");
            set({ loginStatus: "idle", loginId: null });
            s.setMode("chatgpt");
            api.showMainWindow();
            api.profileRead(true).then((p) => p && set({ profile: p })).catch(() => {});
            s.loadThreads();
          })
          .catch((error) => {
            api.reportDiagnostic("chatgpt_login_account_failed", {
              message: error.message,
            }, "error");
            set({ loginStatus: "idle", loginError: error.message, loginId: null });
          });
        break;
      case "account/rateLimits/updated":
        s.notifyCodexRateLimits(params?.rateLimits);
        break;
      case "account/updated":
        s.refreshAccountAndModels(false);
        break;
      default:
        break;
    }
  },

  _mutateConv(threadId, fn) {
    if (!threadId) return;
    set((s) => {
      const cur = s.conversations[threadId] || {
        thread: s.threads.find((t) => t.id === threadId) || null,
        turns: [],
        activeTurnId: null,
        plan: null,
        tokenUsage: null,
        diff: null,
        loaded: false,
        loading: false,
        error: null,
      };
      return { conversations: { ...s.conversations, [threadId]: fn(cur) } };
    });
  },

  _upsertItem(threadId, turnId, item, completed = false) {
    if (!item?.id) return;
    get()._mutateConv(threadId, (c) => {
      const turns = [...c.turns];
      let ti = turns.findIndex((t) => t.id === turnId);
      if (ti < 0) {
        turns.push({ id: turnId, status: "inProgress", items: [] });
        ti = turns.length - 1;
      }
      const turn = { ...turns[ti] };
      const items = [...(turn.items || [])];
      const echo = item.type === "userMessage" && item.clientId ? "steer:" + item.clientId : null;
      let ii = items.findIndex((i) => i.id === item.id || (echo && i.id === echo));
      if (ii < 0 && item.type === "userMessage" && !item.id.startsWith("steer:")
        && items[0]?.id?.startsWith("local-item:")) ii = 0;
      items[ii < 0 ? items.length : ii] = ii < 0 ? item : { ...items[ii], ...item };
      turn.items = items;
      turns[ti] = turn;
      return { ...c, turns, activeTurnId: completed ? c.activeTurnId : turnId };
    });
  },

  _appendToItem(threadId, turnId, itemId, type, fn) {
    get()._mutateConv(threadId, (c) => {
      const turns = [...c.turns];
      let ti = turns.findIndex((t) => t.id === turnId);
      if (ti < 0) {
        turns.push({ id: turnId, status: "inProgress", items: [] });
        ti = turns.length - 1;
      }
      const turn = { ...turns[ti] };
      const items = [...(turn.items || [])];
      let ii = items.findIndex((i) => i.id === itemId);
      if (ii < 0) {
        items.push({ id: itemId, type });
        ii = items.length - 1;
      }
      items[ii] = fn(items[ii]);
      turn.items = items;
      turns[ti] = turn;
      return { ...c, turns, activeTurnId: turnId };
    });
  },

  // =======================================================================
  // ui
  // =======================================================================
  setUi(patch) {
    // rightTab is a legacy alias: route through the side panel tab store.
    if (patch.rightTab) {
      try { panelHook.open?.(patch.rightTab); } catch {}
      const { rightTab, ...rest } = patch;
      patch = { ...rest, rightOpen: true };
    }
    if (
      "navView" in patch
      && patch.navView !== get().ui.navView
      && !get()._navigating
      && typeof get().pushNavLocation === "function"
    ) {
      const nextLocation = patch.navView === "chats" && get().activeThreadId
        ? { type: "thread", threadId: get().activeThreadId }
        : { type: "view", navView: patch.navView };
      get().pushNavLocation(nextLocation);
    }
    set((s) => {
      const ui = { ...s.ui, ...patch };
      for (const k of PERSISTED_UI_KEYS) {
        if (k in patch) persist(`ui.${k}`, ui[k]);
      }
      return { ui };
    });
    if ("theme" in patch) get().applyTheme();
  },

  toast(message, kind = "info", action = null) {
    const id = ++toastSeq;
    set((s) => ({ toasts: [...s.toasts, { id, message, kind, action }] }));
    setTimeout(() => {
      set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
    }, 4500);
  },
  dismissToast(id) {
    set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
  },
}));

// ---------------------------------------------------------------------------
function isExternalThreadId(threadId) {
  return historyRuntime(threadId) !== "codex";
}

function runtimeForThread(thread, threadId) {
  if (thread?.runtime) return thread.runtime;
  return EXTERNAL_RUNTIME_IDS.includes(thread?.source) ? thread.source : historyRuntime(threadId);
}

function updatedChat(state, id, origin) {
  const key = origin === "codex" ? "threads" : `${origin}Threads`;
  return {
    [key]: state[key].map((row) => row.id === id ? { ...row, updatedAt: Math.floor(Date.now() / 1000) } : row),
  };
}

function acpText(content) {
  if (typeof content === "string") return content;
  if (content?.type === "text") return String(content.text || "");
  if (content?.type === "inputText") return String(content.text || "");
  if (content?.text != null) return String(content.text);
  return "";
}

function acpContentText(content) {
  if (!Array.isArray(content)) return acpText(content);
  return content
    .map((entry) => acpText(entry?.content ?? entry))
    .filter(Boolean)
    .join("\n");
}

function acpToolArguments(update) {
  if (update.rawInput !== undefined) return update.rawInput;
  if (
    update.sessionUpdate !== "tool_call" &&
    update.status !== "pending" &&
    update.status !== "in_progress"
  ) {
    return undefined;
  }
  const text = acpContentText(update.content).trim();
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function acpToolOutput(content) {
  const text = acpContentText(content);
  return text || null;
}

function dynamicToolContentItems(output) {
  if (Array.isArray(output)) {
    const contentItems = output.filter((item) => item?.type === "inputText" || item?.type === "inputImage");
    if (contentItems.length) return contentItems;
  }
  return [{ type: "inputText", text: safeJson(output ?? "") }];
}

function safeJson(value) {
  try { return typeof value === "string" ? value : JSON.stringify(value); } catch { return String(value); }
}

function acpToolStatus(status) {
  if (status === "completed") return "completed";
  if (status === "failed") return "failed";
  return "inProgress";
}

function normalizeTurns(turns) {
  if (!Array.isArray(turns)) return [];
  return turns.map((t) => ({ ...t, items: normalizeItems(t.items) }));
}
function normalizeItems(items) {
  return Array.isArray(items) ? items : [];
}
function mergeCodexCompletion(turn, live) {
  const items = normalizeItems(turn.items);
  if (!items.length) return { ...turn, items: live?.items || [] };
  if (!live || items.some((item) => item.type === "userMessage")) return { ...turn, items };
  const users = live.items.filter((item) => item.type === "userMessage");
  return { ...turn, items: [...users, ...items] };
}
function upsertTurn(turns, turn) {
  if (!turn?.id) return turns;
  const i = turns.findIndex((t) => t.id === turn.id);
  if (i < 0) return [...turns, turn];
  // Merge: keep streamed items if the completed turn ships none.
  const merged = { ...turns[i], ...turn };
  if (!turn.items || turn.items.length === 0) merged.items = turns[i].items;
  const next = [...turns];
  next[i] = merged;
  return next;
}
