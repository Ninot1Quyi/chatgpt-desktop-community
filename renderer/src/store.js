import { create } from "zustand";
import * as api from "./api.js";
import { panelHook } from "./lib/panelHook.js";
import { applyAppearance, setDesktopAppearance } from "./lib/appearance.js";
import { DEFAULT_LANGUAGE } from "./lib/i18n.mjs";
import {
  RUNTIME_IDS,
  createAgentRuntimeState,
  externalProjectId,
  isProjectPathInside,
  normalizeProjectPath,
} from "@modules/agent-runtimes/state";
import {
  LEGACY_PREF_KEYS,
  PREF_KEYS,
  createPreferencesSlice,
  normalizeRuntimeIds,
  normalizeRuntimeOrder,
  normalizeSidebarEdits,
  persist,
  prefValue,
  stored,
} from "@modules/preferences/state";
import {
  allocateExternalTextSegment,
  createConversationState,
  enqueueConversationMessage,
  markExternalToolSegment,
  reconcileExternalTurns,
  removeConversationQueueItem,
} from "@modules/conversations/state";
import { belongsToHistory, createProjectsNavigationState, historyListPatch } from "@modules/projects-navigation/state";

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
// account; claude/kimi come from `externalAuth` (CLI credential checks).
export function runtimeConnected(s, runtime) {
  if (runtime === "codex") return !s.requiresOpenaiAuth || !!s.account;
  return !!s.externalAuth?.[runtime]?.loggedIn;
}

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
let toastSeq = 0;
let modelListSeq = 0;
let runtimeCatalogSeq = 0;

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
  ...createProjectsNavigationState(set, get, api),
  ...createConversationState(stored),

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
    language: stored("ui.language", DEFAULT_LANGUAGE),
    commandMenuOpen: false,
    settingsOpen: false,
    settingsSection: null, // deep-link target section consumed on open
    pluginsTab: "plugins", // plugins | skills (header-band tabs)
    navView: "chats", // chats | pull-requests | scheduled | sites | plugins
    pinnedProjects: stored("ui.pinnedProjects", []), // cwd strings
    keybindings: stored("ui.keybindings", {}), // command id -> accelerator string
  },
  toasts: [],
  ...createPreferencesSlice(set, get, {
    externalProjectId,
    isProjectPathInside,
    normalizeProjectPath,
    runtimeForThread,
    runtimeIds: RUNTIME_IDS,
    samePath,
  }),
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
      if (prefs && typeof prefs === "object") {
        for (const [k, v] of Object.entries(prefs)) {
          try { localStorage.setItem(k, JSON.stringify(v)); } catch {}
        }
        const uiPatch = {};
        for (const k of ["sidebarOpen", "sidebarRatio", "rightOpen", "rightTab", "rightPanelRatio", "rightExpanded", "terminalLocation", "theme", "language"]) {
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
          favoriteRuntimeIds: normalizeRuntimeIds(prefValue(prefs, "favoriteRuntimeIds", s.favoriteRuntimeIds), RUNTIME_IDS),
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
    api.onStatus(({ status, codexHome, binary, binaryCandidates, error }) => {
      set({
        status,
        codexHome,
        binary,
        binaryCandidates: binaryCandidates || [],
        backendError: error || null,
      });
      if (status === "ready") get().bootstrap();
    });
    api.onNotification(({ method, params }) => get().handleNotification(method, params));
    api.onServerRequest((req) => get().handleServerRequest(req));
    api.onAgentRuntimeEvent?.((event) => get().handleAgentRuntimeEvent(event));
    api.onThemeUpdated(() => get().applyTheme());
    // Keep one renderer-side snapshot for every update surface. The main
    // process already caches the latest status, so late renderer loads hydrate
    // once and then follow broadcasts without each view making its own request.
    let receivedLiveUpdateStatus = false;
    const applyUpdateStatus = (s) => {
      if (!s) return;
      const previous = get().updateStatus;
      set({ updateStatus: s });
      if (s.status === "downloaded" && previous?.status !== "downloaded") {
        get().toast(`Version ${s.version || ""} downloaded — restart to update (Settings → Updates)`);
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
    get().loadClaudeThreads();
    get().loadKimiThreads();
    get().refreshExternalAuth();
    get().refreshRuntimeCatalog();
    get().applyTheme();
    applyAppearance();
    // Status may have become ready before we subscribed — pull it explicitly.
    const st = await api.getStatus().catch(() => null);
    if (st) {
      set({
        status: st.status,
        codexHome: st.codexHome,
        binary: st.binary,
        binaryCandidates: st.binaryCandidates || [],
        backendError: st.error || null,
      });
      if (st.status === "ready") get().bootstrap();
    }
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
    try {
      // Startup should use the app-server's cached account state. Forcing a
      // credential refresh here makes the entire renderer wait on the network
      // before it can leave the account-check screen. Explicit sign-in
      // completion still requests a forced refresh below.
      const account = await get().refreshAccountAndModels(false);
      if (account || !get().requiresOpenaiAuth) {
        api.profileRead().then((p) => p && set({ profile: p })).catch(() => {});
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
    return account;
  },

  async refreshCodexModels() {
    const seq = ++modelListSeq;
    const models = await api.rpc("model/list", { limit: 100 });
    if (seq !== modelListSeq) return;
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

  async refreshRuntimeCatalog() {
    const seq = ++runtimeCatalogSeq;
    try {
      const catalog = await api.agentRuntimeCatalog();
      if (seq !== runtimeCatalogSeq) return;
      const external = {
        claude: catalog?.claude?.models || [],
        kimi: catalog?.kimi?.models || [],
      };
      set((s) => ({
        runtimeCatalog: { ...s.runtimeCatalog, ...(catalog || {}) },
        modelsByRuntime: {
          ...s.modelsByRuntime,
          claude: external.claude,
          kimi: external.kimi,
        },
        ...(s.runtime !== "codex" ? { models: external[s.runtime] || [] } : {}),
      }));
      const runtime = get().runtime;
      if (runtime !== "codex") get().setRuntime(runtime, { quiet: true });
    } catch (error) {
      if (seq !== runtimeCatalogSeq) return;
      get().toast(`Could not load local model providers: ${error.message}`, "error");
    }
  },

  async startExternalLogin(runtime) {
    api.reportDiagnostic("runtime_login_started", { runtime });
    try {
      await api.agentRuntimeLogin(runtime);
      api.reportDiagnostic("runtime_login_window_opened", { runtime });
      get().toast(`Complete the ${runtimeLabel(runtime)} sign-in in the window that just opened`, "info");
    } catch (error) {
      api.reportDiagnostic("runtime_login_failed", {
        message: error.message,
        runtime,
      }, "error");
      get().toast(error.message, "error");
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
    api.reportDiagnostic("external_auth_refresh_started");
    const status = await api.agentRuntimeAuthStatus().catch(() => null);
    api.reportDiagnostic("external_auth_refresh_completed", {
      claudeLoggedIn: !!status?.claude?.loggedIn,
      kimiLoggedIn: !!status?.kimi?.loggedIn,
      statusAvailable: !!status,
    }, status ? "info" : "warn");
    set((state) => ({
      externalAuth: {
        claude: status?.claude || null,
        kimi: status?.kimi || null,
      },
      externalAuthChecked: true,
      ...(!status?.kimi?.loggedIn
        ? {
          externalAccounts: { ...state.externalAccounts, kimi: null },
          externalAccountErrors: { ...state.externalAccountErrors, kimi: null },
        }
        : {}),
    }));
  },

  async refreshExternalAccount(runtime, { refresh = false } = {}) {
    set((state) => ({
      externalAccountLoading: { ...state.externalAccountLoading, [runtime]: true },
      externalAccountErrors: { ...state.externalAccountErrors, [runtime]: null },
    }));
    try {
      const account = await api.agentRuntimeAccount(runtime, refresh);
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
  async loadThreads({ append = false, refresh = false } = {}) {
    const { threadsCursor, archivedView, searchTerm } = get();
    const request = Symbol();
    const isCurrent = () => get()._threadListRequest === request
      && get().archivedView === archivedView && get().searchTerm === searchTerm;
    api.reportDiagnostic("thread_list_started", { append, archived: archivedView, hasSearch: !!searchTerm });
    set({ _threadListRequest: request, threadsLoading: true });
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
          if (get().chatVisibility[row.id] || (!archivedView && !belongsToHistory(row, "codex"))) continue;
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
        threadsLoading: false,
      }));
      api.reportDiagnostic("thread_list_completed", { append, count: added, hasNextPage: !!cursor });
    } catch (e) {
      if (!isCurrent()) return;
      api.reportDiagnostic("thread_list_failed", { append, message: e.message }, "error");
      set({ threadsLoading: false });
      if (!refresh) get().toast(`Failed to load chats: ${e.message}`, "error");
    }
  },

  loadClaudeThreads() {
    return get()._loadExternalHistory("claude", api.claudeHistoryList);
  },

  loadKimiThreads() {
    return get()._loadExternalHistory("kimi", api.kimiHistoryList);
  },

  async _loadExternalHistory(runtime, load) {
    const request = Symbol();
    const requestKey = `_${runtime}ListRequest`;
    const loadingKey = `${runtime}ThreadsLoading`;
    const errorKey = `${runtime}ThreadsError`;
    set({ [requestKey]: request, [loadingKey]: true, [errorKey]: null });
    try {
      const result = await load();
      if (get()[requestKey] !== request) return;
      set((s) => ({
        ...historyListPatch(s, runtime, result?.sessions || [], true),
        [`${runtime}ConfigDir`]: result?.configDir || null,
        [loadingKey]: false,
      }));
    } catch (error) {
      if (get()[requestKey] !== request) return;
      set({ [loadingKey]: false, [errorKey]: error.message });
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

  upsertThread(thread) {
    if (!belongsToHistory(thread, "codex") || get().isChatHidden(thread.id) || get().archivedView) return;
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
  async openThread(threadId) {
    if (get().isChatHidden(threadId)) return;
    const cur = get().activeThreadId;
    if (cur !== threadId && get().ui.navView === "chats" && !get()._navigating) {
      get().pushNavLocation({ type: "thread", threadId });
    }
    // opening a thread always lands on the chat view (reference behavior)
    get().setUi({ navView: "chats" });
    if (isClaudeThreadId(threadId)) {
      return get()._openClaudeThread(threadId);
    }
    if (isKimiThreadId(threadId)) {
      return get()._openKimiThread(threadId);
    }
    get().setRuntime("codex", { quiet: true, force: true, saveThreadPrefs: false });
    set({ activeThreadId: threadId });
    // restore this thread's composer prefs (model/effort/tier/permission)
    const tp = stored(`thread.prefs.${threadId}`, null);
    const codexModels = get().modelsByRuntime.codex || [];
    if (tp?.runtime === "codex") {
      const restoredModel = codexModels.some((candidate) => candidate.model === tp.model)
        ? tp.model
        : get().model;
      const restoredMeta = codexModels.find((candidate) => candidate.model === restoredModel);
      const restoredEffort = restoredMeta?.supportedReasoningEfforts?.some(
        (candidate) => candidate.reasoningEffort === tp.effort,
      )
        ? tp.effort
        : restoredMeta?.defaultReasoningEffort || null;
      set((s) => ({
        model: restoredModel,
        modelSelections: { ...s.modelSelections, codex: restoredModel },
        effort: restoredEffort,
        serviceTier: tp.serviceTier ?? s.serviceTier,
        permission: tp.permission ?? s.permission,
      }));
    }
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
      const thread = res?.thread;
      const turns = normalizeTurns(thread?.turns);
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

  async _openClaudeThread(threadId) {
    get().setRuntime("claude", { quiet: true, force: true, saveThreadPrefs: false });
    set({ activeThreadId: threadId });
    const existing = get().conversations[threadId];
    if (existing?.loaded) return;
    const summary = get().claudeThreads.find((thread) => thread.id === threadId) || {
      id: threadId,
      sessionId: threadId.slice("claude:".length),
      source: "claude",
      runtime: "claude",
      readOnly: false,
      name: "Claude Code session",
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
          source: "claude",
          runtime: "claude",
          readOnly: false,
          loaded: false,
          loading: true,
          error: null,
        },
      },
    }));
    try {
      const result = await api.claudeHistoryRead(threadId);
      if (get().isChatHidden(threadId)) return;
      const thread = { ...summary, ...(result?.thread || {}), source: "claude", runtime: "claude", readOnly: false };
      set((s) => ({
        claudeThreads: [
          thread,
          ...s.claudeThreads.filter((candidate) => candidate.id !== threadId),
        ].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)),
        conversations: {
          ...s.conversations,
          [threadId]: {
            ...(s.conversations[threadId] || {}),
            thread,
            turns: normalizeTurns(result?.turns),
            activeTurnId: null,
            source: "claude",
            runtime: "claude",
            readOnly: false,
            loaded: true,
            loading: false,
            error: null,
          },
        },
      }));
    } catch (error) {
      set((s) => ({
        conversations: {
          ...s.conversations,
          [threadId]: {
            ...(s.conversations[threadId] || {}),
            loading: false,
            error: error.message,
          },
        },
      }));
    }
  },

  async _openKimiThread(threadId) {
    get().setRuntime("kimi", { quiet: true, force: true, saveThreadPrefs: false });
    set({ activeThreadId: threadId });
    const existing = get().conversations[threadId];
    if (existing?.loaded) return;
    const summary = get().kimiThreads.find((thread) => thread.id === threadId) || {
      id: threadId,
      sessionId: threadId.slice("kimi:".length),
      source: "kimi",
      runtime: "kimi",
      readOnly: false,
      name: "Kimi Code session",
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
          source: "kimi",
          runtime: "kimi",
          readOnly: false,
          loaded: false,
          loading: true,
          error: null,
        },
      },
    }));
    try {
      const result = await api.kimiHistoryRead(threadId);
      if (get().isChatHidden(threadId)) return;
      const thread = { ...summary, ...(result?.thread || {}), source: "kimi", runtime: "kimi", readOnly: false };
      if (thread.model && get().modelsByRuntime.kimi.some((m) => m.model === thread.model)) {
        get().setModel(thread.model, "kimi");
      }
      set((s) => ({
        kimiThreads: [
          thread,
          ...s.kimiThreads.filter((candidate) => candidate.id !== threadId),
        ].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)),
        conversations: {
          ...s.conversations,
          [threadId]: {
            ...(s.conversations[threadId] || {}),
            thread,
            turns: normalizeTurns(result?.turns),
            activeTurnId: null,
            source: "kimi",
            runtime: "kimi",
            readOnly: false,
            loaded: true,
            loading: false,
            error: null,
          },
        },
      }));
    } catch (error) {
      set((s) => ({
        conversations: {
          ...s.conversations,
          [threadId]: {
            ...(s.conversations[threadId] || {}),
            loading: false,
            error: error.message,
          },
        },
      }));
    }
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

  async sendMessage(text, images = [], mentions = [], { steer = false } = {}) {
    text = text.trim();
    if (!text && images.length === 0 && mentions.length === 0) return;
    const { activeThreadId } = get();
    if (activeThreadId && get().conversations[activeThreadId]?.readOnly) {
      get().toast("This conversation is read-only", "info");
      return;
    }

    // Queue while a turn is running on this thread (unless steering).
    if (activeThreadId && get().isTurnActive(activeThreadId) && !steer) {
      set((s) => ({
        queue: enqueueConversationMessage(
          s.queue,
          { threadId: activeThreadId, text, images, mentions },
          crypto.randomUUID(),
        ),
      }));
      return;
    }

    const input = [];
    if (text) input.push({ type: "text", text, text_elements: [] });
    for (const m of mentions) input.push({ type: "mention", name: m.name, path: m.path });
    for (const img of images) input.push({ type: "localImage", path: img });

    const perm = PERMISSIONS[normalizePermission(get().permission)] || PERMISSIONS.ask;
    const runtime = activeThreadId
      ? runtimeForThread(get().conversations[activeThreadId]?.thread, activeThreadId)
      : get().runtime;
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
      items: [{ id: `local-item:${crypto.randomUUID()}`, type: "userMessage", content: input }],
    };
    let threadId = activeThreadId;
    const tempThreadId = threadId ? null : `local-thread:${crypto.randomUUID()}`;
    const shownId = threadId || tempThreadId;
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
            activeTurnId: localTurnId,
            turns: upsertTurn(conv.turns, optimisticTurn),
          },
        },
      };
    });

    try {
      if (runtime !== "codex") {
        const runId = crypto.randomUUID();
        const sessionId = threadId ? threadId.slice(`${runtime}:`.length) : null;
        const promptParts = [text];
        if (mentions.length) {
          promptParts.push(`Referenced paths:\n${mentions.map((mention) => mention.path || mention.name).filter(Boolean).join("\n")}`);
        }
        if (images.length) promptParts.push(`Attached local images:\n${images.join("\n")}`);
        set((s) => ({
          pendingNewThread: !threadId,
          externalRunContexts: {
            ...s.externalRunContexts,
            [runId]: {
              runId,
              runtime,
              threadId: shownId,
              turnId: localTurnId,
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
          prompt: promptParts.filter(Boolean).join("\n\n"),
          cwd: get().conversations[threadId]?.thread?.cwd || get().cwd || undefined,
          model,
          effort: effort || undefined,
          permission: normalizePermission(get().permission),
          planMode: !!get().planMode,
        });
        const thread = {
          ...(result?.thread || {}),
          source: runtime,
          runtime,
          readOnly: false,
        };
        const realThreadId = thread.id;
        if (!realThreadId || !realThreadId.startsWith(`${runtime}:`)) {
          throw new Error(`${runtimeLabel(runtime)} returned an invalid session`);
        }
        set((s) => {
          const conv = s.conversations[shownId] || {};
          const conversations = { ...s.conversations };
          const externalRunContexts = { ...s.externalRunContexts };
          delete externalRunContexts[runId];
          const parsedTurns = normalizeTurns(result?.turns);
          const turns = reconcileExternalTurns(
            parsedTurns,
            conv.turns,
            localTurnId,
          );
          if (shownId !== realThreadId) delete conversations[shownId];
          conversations[realThreadId] = {
            ...conv,
            thread,
            turns,
            activeTurnId: null,
            source: runtime,
            runtime,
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
            ...(get().isChatHidden(realThreadId) ? {} : runtime === "claude"
              ? {
                  claudeThreads: [thread, ...s.claudeThreads.filter((candidate) => candidate.id !== realThreadId)]
                    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)),
                }
              : {
                  kimiThreads: [thread, ...s.kimiThreads.filter((candidate) => candidate.id !== realThreadId)]
                    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)),
                }),
          };
        });
        get()._saveThreadPrefs();
        get().flushQueue(realThreadId);
        return;
      }

      if (!threadId) {
        set({ pendingNewThread: true });
        const startParams = {
          model: model || undefined,
          cwd: get().cwd || undefined,
          serviceTier: get().serviceTier || undefined,
          serviceName: `chatgpt-desktop-${get().mode === "chatgpt" ? "chatgpt" : "codex"}`,
          threadSource: get().mode === "chatgpt" ? "chatgpt" : "codex",
        };
        if (perm.approvalPolicy) startParams.approvalPolicy = perm.approvalPolicy;
        if (perm.approvalsReviewer) startParams.approvalsReviewer = perm.approvalsReviewer;
        if (perm.sandbox) startParams.sandbox = perm.sandbox;
        const res = await api.rpc("thread/start", startParams);
        threadId = res?.thread?.id;
        set({ pendingNewThread: false });
        if (!threadId) throw new Error("thread/start returned no thread");
        if (res.thread) get().upsertThread(res.thread);
        // move the optimistic conversation onto the real thread id
        set((s) => {
          const conv = s.conversations[tempThreadId];
          const conversations = { ...s.conversations };
          delete conversations[tempThreadId];
          conversations[threadId] = { ...(conv || {}), thread: res.thread || null };
          return { activeThreadId: threadId, conversations };
        });
        get()._saveThreadPrefs();
      }

      const turnParams = {
        threadId,
        input,
        cwd: get().conversations[threadId]?.thread?.cwd || get().cwd || undefined,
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
      try {
        await api.rpc("turn/start", turnParams);
      } catch (e) {
        // After an app-server restart, previously opened threads are gone from
        // its memory ("thread not found"). Resume from the rollout file and
        // retry the turn once.
        if (!/thread not found/i.test(e?.message || "")) throw e;
        await api.rpc("thread/resume", { threadId });
        await api.rpc("turn/start", turnParams);
      }
    } catch (e) {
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
        const conv = conversations[shownId];
        if (conv) {
          conversations[shownId] = {
            ...conv,
            activeTurnId: conv.activeTurnId === localTurnId ? null : conv.activeTurnId,
            turns: conv.turns.filter((t) => t.id !== localTurnId),
          };
        }
        if (tempThreadId) delete conversations[tempThreadId];
        return { conversations, activeThreadId: tempThreadId ? null : s.activeThreadId };
      });
      get().toast(`Send failed: ${e.message}`, "error");
    }
  },

  async interrupt() {
    const conv = get().activeConversation();
    const threadId = get().activeThreadId;
    if (conv?.readOnly) return;
    if (!conv?.activeTurnId || !threadId) return;
    try {
      const runtime = runtimeForThread(conv.thread, threadId);
      if (runtime === "codex") {
        await api.rpc("turn/interrupt", { threadId, turnId: conv.activeTurnId });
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
    set({ queue: queue.filter((q) => q !== next) });
    // Defer so turn/completed state settles first.
    setTimeout(() => get().sendMessage(next.text, next.images, next.mentions), 60);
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
    if (!["codex", "claude", "kimi"].includes(runtime)) return false;
    const activeId = get().activeThreadId;
    const lockedRuntime = activeId && !activeId.startsWith("local-thread:")
      ? runtimeForThread(get().conversations[activeId]?.thread, activeId)
      : null;
    if (!force && lockedRuntime && lockedRuntime !== runtime) {
      if (!quiet) get().toast(`This conversation is locked to ${runtimeLabel(lockedRuntime)}`, "info");
      return false;
    }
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
    const runtime = requestedRuntime
      || Object.keys(get().modelsByRuntime).find((key) => get().modelsByRuntime[key].some((entry) => entry.model === model))
      || get().runtime;
    if (runtime !== get().runtime && !get().setRuntime(runtime)) return false;
    const models = get().modelsByRuntime[runtime] || [];
    const m = models.find((x) => x.model === model);
    if (!m) {
      get().toast(`Model "${model}" does not belong to ${runtimeLabel(runtime)}`, "error");
      return false;
    }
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
    if (!id || get().conversations[id]?.readOnly) return;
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
  setCwd(cwd) {
    set({ cwd });
    persist("composer.cwd", cwd);
  },
  // Register a folder as a local project in the shared global-state file,
  // like the official client does — otherwise no picker can match the cwd
  // and the chip keeps reading "Select project".
  addLocalProject(dir) {
    if (!dir) return;
    const norm = (p) => (p || "").replace(/\\/g, "/");
    const dirN = norm(dir);
    const local = { ...(get().gs?.["local-projects"] || {}) };
    const known = Object.values(local).some((p) =>
      (p.rootPaths || []).some((rp) => {
        const r = norm(rp);
        return r && (dirN === r || dirN.startsWith(r + "/"));
      })
    );
    if (known) return;
    const now = Date.now();
    const id = `local-${crypto.randomUUID().replaceAll("-", "")}`;
    local[id] = { id, name: dirN.split("/").pop() || dirN, rootPaths: [dir], createdAt: now, updatedAt: now };
    set((s) => ({ gs: { ...s.gs, "local-projects": local } }));
    api.gsPatch({ "local-projects": local });
  },
  async pickCwd() {
    const dir = await api.pickDirectory(get().cwd);
    if (!dir) return;
    get().addLocalProject(dir);
    get().setCwd(dir);
  },

  // =======================================================================
  // approvals
  // =======================================================================
  handleServerRequest({ id, method, params }) {
    const base = { reqId: id, method, raw: params, threadId: params.threadId, turnId: params.turnId, itemId: params.itemId };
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
        if (update.namespace !== undefined) item.namespace = update.namespace;
        const argumentsValue = acpToolArguments(update);
        if (argumentsValue !== undefined) item.arguments = argumentsValue;
        if (update.sessionUpdate === "tool_call" || update.rawInput !== undefined) {
          item.tool = update.title || update.tool || update.name || "tool";
        }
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
              message: typeof output === "string" ? output : "Kimi tool call failed",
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
      case "turn/started":
        s._mutateConv(params.threadId, (c) => {
          const turn = { ...params.turn, items: normalizeItems(params.turn?.items) };
          return {
            ...c,
            activeTurnId: params.turn?.id,
            // the real turn replaces the optimistic local echo
            turns: upsertTurn(c.turns.filter((t) => !String(t.id).startsWith("local-turn:")), turn),
          };
        });
        break;
      case "turn/completed": {
        s._mutateConv(params.threadId, (c) => {
          const turn = { ...params.turn, items: normalizeItems(params.turn?.items) };
          return {
            ...c,
            activeTurnId: c.activeTurnId === params.turn?.id ? null : c.activeTurnId,
            turns: upsertTurn(c.turns, turn),
          };
        });
        set((st) => ({
          threads: st.threads.map((t) =>
            t.id === params.threadId ? { ...t, updatedAt: Math.floor(Date.now() / 1000) } : t
          ),
        }));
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
        s._upsertItem(params.threadId, params.turnId, params.item);
        break;
      case "item/completed":
        s._upsertItem(params.threadId, params.turnId, params.item, true);
        break;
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
        s._mutateConv(params.threadId, (c) => ({ ...c, activeTurnId: params.willRetry ? c.activeTurnId : null }));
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
      const ii = items.findIndex((i) => i.id === item.id);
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
      for (const k of ["sidebarOpen", "sidebarRatio", "rightOpen", "rightTab", "rightPanelRatio", "rightExpanded", "terminalLocation", "theme", "language"]) {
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
function isClaudeThreadId(threadId) {
  return typeof threadId === "string" && threadId.startsWith("claude:");
}

function isKimiThreadId(threadId) {
  return typeof threadId === "string" && threadId.startsWith("kimi:");
}

function isExternalThreadId(threadId) {
  return isClaudeThreadId(threadId) || isKimiThreadId(threadId);
}

function runtimeForThread(thread, threadId) {
  if (thread?.runtime) return thread.runtime;
  if (thread?.source === "claude" || isClaudeThreadId(threadId)) return "claude";
  if (thread?.source === "kimi" || isKimiThreadId(threadId)) return "kimi";
  return "codex";
}

function runtimeLabel(runtime) {
  return runtime === "claude" ? "Claude Code" : runtime === "kimi" ? "Kimi Code" : "Codex";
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

function samePath(left, right) {
  return normalizeProjectPath(left).toLowerCase() === normalizeProjectPath(right).toLowerCase();
}

function normalizeTurns(turns) {
  if (!Array.isArray(turns)) return [];
  return turns.map((t) => ({ ...t, items: normalizeItems(t.items) }));
}
function normalizeItems(items) {
  return Array.isArray(items) ? items : [];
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
