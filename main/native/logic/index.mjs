import { appearance, host, nextTimer, post, receive, tick } from "./transport.mjs";
import { createComposer } from "@modules/conversations/native-composer";
import { conversationProgress, historyStatus, visibleTurn, waitingState, replyAction } from "@modules/conversations/native-presentation";
import { whileVisible } from "@app/lib/visibility.mjs";
import "./bridge.mjs";
import { useStore as store, runtimeConnected, selectAgentTheme, planLabel } from "@app/store.js";
import * as api from "@app/api.js";
import { readAppearance, writeAppearance, applyMotion } from "@app/lib/appearance.js";
import { watchHistoryCache } from "@modules/conversations/state";
import { RUNTIME_IDS } from "@modules/agent-runtimes/state";
import { persist } from "@modules/preferences/state";
import { selectProjectCatalog, selectDraftProject, hasChatProviders, historyRuntime } from "@modules/projects-navigation/state";
import { bindingFor, COMMANDS, eventToAccel, isAccelerator } from "@modules/shortcuts";
import { buildSidebarProjects, lastAgent } from "@modules/projects-navigation/catalog";
import { workspaceDirectories } from "@modules/projects-navigation/roots";
import { panelHook } from "@app/lib/panelHook.js";
import { review, agents } from "@modules/workspace-panels/native-review";
import { createOutputs } from "@modules/workspace-panels/native-outputs";
import { createPanelActions } from "@modules/workspace-panels/native-actions";
import { createCatalog } from "@modules/projects-navigation/native-catalog";
import { asMarkdown, moveChat, reorderSidebar, workspaceGit, worktree } from "@modules/projects-navigation/native-actions";
import { createUsage } from "@modules/projects-navigation/native-usage";
import { createNavigation } from "@modules/projects-navigation/native-navigation";
import { createProfile } from "@modules/settings/native-profile";
import { createSettings } from "@modules/settings/native-settings";

const keys = [
  "status", "codexHome", "codexOffline", "backendError", "binary", "binaryCandidates", "appInfo",
  "account", "accountChecked", "externalAuthChecked", "externalAuth", "externalAccounts", "externalProfileLoading", "profile",
  "externalAccountLoading", "externalAccountErrors", "localAvatar",
  "cliStatus", "cliActivity", "cliErrors",
  "loginStatus", "loginError", "loginId", "preparingAgents", "updateStatus", "ui", "runtime", "providers", "runtimeOrder",
  "models", "modelsByRuntime", "runtimeCatalog", "model", "effort", "mode", "planMode", "permission",
  "serviceTier", "activeThreadId", "cwd", "draftProjectId", "draftAt", "composerPrefill",
  "searchTerm", "threadsLoading", "threadsCursor", "pendingNewThread", "pendingChatRemoval",
  "queue", "approvals", "toasts", "chatVisibilityRevision", "projectLayout", "sidebarEdits",
  "pinnedThreadIds", "pinnedProjectIds", "pinnedProjectPaths", "renameRequest",
];
const composer = createComposer(store, api, host, post);
const outputs = createOutputs(api.rpc, post);
const panelActions = createPanelActions(api.rpc, post);
const usage = createUsage(store, api, () => host.invoke("agent-runtime:usage-prepare"));
host.on("agent-runtime:usage-changed", usage.afterTurn);
const navigation = createNavigation(store, api);
const profile = createProfile(api);
const settings = createSettings(store, api);
const catalogMenus = createCatalog(store, api, () => composer.invalidate());

// The CLI worker can exit between checks. Keep the deadline in the main
// window and use the shared provider cache for version and expiry decisions.
function watchProviderUpdates() {
  let due = Date.now() + 6000;
  let timer;
  let running = false;
  let visible = false;
  function schedule() {
    clearTimeout(timer);
    if (visible && !running) timer = setTimeout(check, Math.max(0, due - Date.now()));
  }
  async function check() {
    if (!visible) return;
    running = true;
    const providers = store.getState().providers;
    try {
      const delay = await host.invoke("provider:check-due");
      due = Date.now() + Math.max(60000, Number(delay) || 86400000);
    } catch {
      due = Date.now() + 86400000;
    } finally {
      if (providers !== store.getState().providers) due = 0;
      running = false;
      schedule();
    }
  }
  store.subscribe((state, prev) => {
    if (state.providers !== prev.providers || (prev.cliActivity && !state.cliActivity)) {
      due = 0;
      schedule();
    }
  });
  whileVisible(() => {
    visible = true;
    schedule();
    return () => {
      visible = false;
      clearTimeout(timer);
    };
  });
}

let hotkey = false;
let mainSurface = false;
let previous = {};
let previousConversation;
let observedFile, stopWatching, externalActivity, previousActivity;
let previousSidebar;
let previousStyles;
let previousTurnIds = [];
let previousPreferences;
const viewPrefs = ["browser.url", "panel.tabs.v2", "appearance.reduceMotion", "appearance.pointerCursors", "voice.microphone", "voice.gptLive.voice", "settings.preventSleep", "customInstructions"];
let awake = false;
const equal = (a, b) => a && a.length === b.length && b.every((item, i) => item === a[i]);
function sidebar(state, catalog) {
  const lists = [state.threads, ...state.runtimeOrder.filter((id) =>
    id !== "codex" && state.providers[id] === "enabled").map((id) => state[id + "Threads"])];
  const inputs = [catalog, ...lists, state.searchTerm, state.providers, state.handoffs, state.pinnedThreadIds];
  if (equal(previousSidebar, inputs)) return;
  previousSidebar = inputs;
  const view = buildSidebarProjects(catalog, lists, state.sidebarEdits, state.pinnedThreadIds,
    state.searchTerm, false, state.providers, state.handoffs);
  const row = (t) => {
    const project = view.location.get(t.id);
    const origin = t.gitInfo?.originUrl;
    return {
      id: t.id, name: t.name || t.preview?.split("\n")[0]?.slice(0, 150) || "",
      cwd: t.cwd, path: t.path, sessionId: t.sessionId, at: t.updatedAt || t.createdAt,
      runtime: lastAgent(t.id, state.handoffs), source: historyRuntime(t.id), running: t.status?.type === "active",
      parent: t.forkedFromId, project: project?.id, projectName: project?.kind === "virtual" ? null : project?.name,
      repo: origin ? origin.replace(/\.git$/, "").split("/").pop() : t.gitInfo?.branch,
    };
  };
  const project = (p) => ({
    id: p.id, name: p.name, path: p.path, kind: p.kind, roots: p.rootPaths,
    pinned: p.pinned, favorite: p.favorite, hidden: p.hidden, standalone: p.standalone, hostName: p.hostName,
  });
  return {
    pinnedThreads: view.pinnedThreads.map(row),
    local: catalog.visible.filter((p) => p.kind === "local" && p.path).map(project),
    projects: [...view.pinned, ...view.projects].map((p) => ({
      ...project(p), threads: p.threads.map(row).sort((a, b) => b.at - a.at),
    })),
    destinations: view.destinations.map(project),
  };
}

// Forward structural differences. A token delta must not copy the history,
// the project index, or previously completed turns into the UI again.
function snapshot() {
  const state = store.getState();
  const patch = {};
  const agentTheme = selectAgentTheme(state);
  if (!previous.ui || agentTheme !== selectAgentTheme(previous)) patch.agentTheme = agentTheme;
  if (!previous.ui || state.ui.keybindings !== previous.ui.keybindings) {
    patch.bindings = Object.fromEntries(COMMANDS.map(([id]) => [id, bindingFor(id, state.ui.keybindings)]));
    patch.customBindings = COMMANDS.map(([id]) => id).filter((id) => {
      const value = state.ui.keybindings?.[id];
      return value && isAccelerator(value);
    });
  }
  const prefs = viewPrefs.map((key) => localStorage.getItem(key));
  if (!equal(previousPreferences, prefs)) {
    patch.preferences = Object.fromEntries(viewPrefs.map((key, i) => {
      try { return [key, JSON.parse(prefs[i])]; } catch { return [key, prefs[i]]; }
    }));
    previousPreferences = prefs;
  }
  for (const key of keys) {
    if (previous[key] !== state[key]) patch[key] = state[key] ?? null;
  }
  const catalog = selectProjectCatalog(state);
  const tree = sidebar(state, catalog);
  if (tree) patch.sidebar = tree;
  if (state.threads !== previous.threads) {
    patch.recentThreads = state.threads.slice(0, 4).map((t) => ({
      id: t.id, name: t.name || t.preview?.split("\n", 1)[0], at: t.updatedAt,
    }));
  }
  if (tree || state.cwd !== previous.cwd || state.draftProjectId !== previous.draftProjectId) {
    patch.draftProject = selectDraftProject(state)?.id || null;
  }
  if (state.providers !== previous.providers || state.cliStatus !== previous.cliStatus || state.externalAuth !== previous.externalAuth ||
      state.account !== previous.account || state.requiresOpenaiAuth !== previous.requiresOpenaiAuth) {
    patch.connected = RUNTIME_IDS.filter((id) => runtimeConnected(state, id));
  }
  if (state.navBack !== previous.navBack || state.navFwd !== previous.navFwd ||
      state.activeThreadId !== previous.activeThreadId) {
    patch.back = state.navBack.length;
    patch.forward = state.navFwd.length;
    patch.recent = state.navBack.findLast((it) => it.threadId && it.threadId !== state.activeThreadId)?.threadId || null;
  }
  if (state.conversations !== previous.conversations) {
    patch.running = Object.keys(state.conversations).filter((id) => state.conversations[id].activeTurnId);
  }
  if (patch.running || patch.preferences) {
    const next = localStorage.getItem("settings.preventSleep") === "true" &&
      Object.values(state.conversations).some((chat) => chat.activeTurnId);
    if (awake !== next) {
      awake = next;
      api.togglePreventSleep(awake).catch((e) => store.getState().toast(e.message, "error"));
    }
  }
  const styles = JSON.stringify([appearance.styles, [...appearance.classes]]);
  if (styles !== previousStyles) {
    patch.appearance = readAppearance();
    patch.styles = appearance.styles;
    patch.dark = appearance.classes.has("dark");
    previousStyles = styles;
  }
  const chat = state.activeConversation();
  const file = !chat?.readOnly && !state.ui.settingsOpen && state.ui.navView === "chats" && chat?.thread?.path || null;
  if (file !== observedFile) {
    stopWatching?.();
    observedFile = file;
    externalActivity = null;
    stopWatching = file && whileVisible(() => {
      externalActivity = null;
      const stop = api.watchRolloutActivity(file, (item) => { externalActivity = item; });
      return () => { stop(); externalActivity = null; };
    });
  }
  const locale = state.ui.language !== previous.ui?.language;
  const changedChat = chat !== previousConversation || state.activeThreadId !== previous.activeThreadId;
  if (changedChat || state.handoffs !== previous.handoffs) {
    patch.threadAgent = state.activeThreadId ? lastAgent(state.activeThreadId, state.handoffs) : null;
    patch.threadSource = state.activeThreadId ? historyRuntime(state.activeThreadId) : null;
  }
  if (changedChat || tree) {
    const project = state.activeThreadId && !chat?.turns?.length
      ? catalog.workspaceFor({ id: state.activeThreadId, cwd: chat?.thread?.cwd || state.cwd }) : null;
    patch.threadProject = project?.kind === "local" ? project.name : null;
  }
  if (changedChat || locale || previousActivity !== externalActivity) {
    patch.waiting = waitingState(chat, externalActivity, state.ui.language);
    previousActivity = externalActivity;
  }
  if (changedChat || locale) {
    const { turns: all = [], ...details } = chat || {};
    const turns = hotkey ? all.slice(-2) : all;
    const reset = !chat || state.activeThreadId !== previous.activeThreadId;
    patch.chat = chat ? details : null;
    patch.historyStatus = historyStatus(chat, state.ui.language);
    if (reset || chat?.plan !== previousConversation?.plan || chat?.diff !== previousConversation?.diff
        || chat?.goal !== previousConversation?.goal) patch.progress = conversationProgress(chat);
    patch.turns = { reset, length: turns.length, changed: [] };
    for (let i = 0; i < turns.length; ++i) {
      const turn = turns[i];
      const latest = i === turns.length - 1;
      const activeChanged = previousConversation?.activeTurnId !== chat.activeTurnId
        && (turn.id === chat.activeTurnId || turn.id === previousConversation?.activeTurnId);
      if (reset || locale || previousTurnIds[i] !== turn || activeChanged
        || latest !== (i === previousTurnIds.length - 1) || (latest && chat.diff !== previousConversation?.diff)
        || chat.thread?.source !== previousConversation?.thread?.source) {
        patch.turns.changed.push([i, visibleTurn(state, chat, turn, all.length - turns.length + i)]);
      }
    }
    previousTurnIds = turns.slice();
    previousConversation = chat;
  }
  composer.snapshot(state, patch);
  if (previous.account !== state.account) patch.planLabel = planLabel(state.account?.planType);
  usage.sync(state, patch, mainSurface);
  navigation.sync(state, patch, mainSurface);
  profile.sync(state, patch);
  settings.sync(state, patch);
  catalogMenus.sync(state, patch, mainSurface);
  outputs(state, patch);
  panelActions(state, patch);
  previous = state;
  if (Object.keys(patch).length) post({ patch });
  return nextTimer();
}

watchHistoryCache(store, document);
api.onProviderChanged((value) => post({ reply: "provider-status", value }));
api.onNotification(({ method, params }) => {
  if (method === "remoteControl/status/changed") settings.changed(params);
  if (method === "command/exec/outputDelta") post({ terminal: params });
  if (method.includes("realtime/")) post({ realtime: { method, params } });
});
panelHook.open = (name) => post({ panel: name });

async function call(name, args) {
  const s = store.getState();
  switch (name) {
    case "init": {
      mainSurface = !args[0] || args[0] === "main";
      hotkey = args[0] === "hotkey";
      if (args[0] === "quick") store.setState({ mode: "chatgpt" });
      await store.getState().init();
      if (mainSurface) watchProviderUpdates();
      if (args[0] === "quick") store.setState({ mode: "chatgpt" });
      return;
    }
    case "draft": return composer.save(...args);
    case "dismissUsage": return usage.dismiss();
    case "getUsage": return usage.refresh();
    case "prepareUsage": return usage.prepare();
    case "navReload": return navigation.reload();
    case "navReview": return navigation.review(args[0]);
    case "openSites": return navigation.sites(args[0]);
    case "resetUsage": return usage.consume(args[0]);
    case "profileMode": return profile.select(args[0]);
    case "device": return settings.device(...args);
    case "instructions": return settings.instructions(args[0]);
    case "defaults": return settings.defaults(...args);
    case "providerOpen": return usage.provider(args[0]);
    case "compose": return composer.submit(...args);
    case "additions": return composer.additions();
    case "complete": return composer.complete(...args);
    case "goal": return composer.goal(...args);
    case "replyAction": return replyAction(s, api, ...args);
    case "prompt": return host.invoke("native:prompts", args[0]);
    case "openEditor": return host.invoke("shell:open-editor", args[0]);
    case "ui": return s.setUi(args[0]);
    case "selectPanel": {
      // setUi({rightTab}) requests an open via panelHook. Here the native
      // tab already exists, so publish the selection without a second open.
      const rightTab = args[0];
      s.setUi({ rightOpen: true, navView: "chats", outputsOpen: false });
      store.setState((state) => ({ ui: { ...state.ui, rightTab } }));
      return persist("ui.rightTab", rightTab);
    }
    case "navigate": return s.setUi({ navView: args[0] });
    case "asMarkdown": return asMarkdown(s);
    case "worktree": return worktree(store, api, ...args);
    case "workspaceGit": return workspaceGit(api, ...args);
    case "moveChat": return moveChat(store, ...args);
    case "reorderSidebar": return reorderSidebar(s, ...args);
    case "toastAction": {
      const toast = s.toasts.find((entry) => entry.id === args[0]);
      if (toast) {
        s.dismissToast(toast.id);
        return toast.action?.onClick?.();
      }
      return;
    }
    case "commandSearch": {
      const q = args[0].toLowerCase();
      const matches = [];
      for (const id of RUNTIME_IDS) {
        for (const thread of (id === "codex" ? s.threads : s[id + "Threads"]) || []) {
          if (!hasChatProviders(thread.id, s.providers, s.handoffs)) continue;
          const name = s.sidebarEdits.threadNames[thread.id] || thread.name || "";
          if (![name, thread.preview, thread.cwd].some((field) => (field || "").toLowerCase().includes(q))) continue;
          matches.push({ id: thread.id, name: name || thread.preview?.split("\n", 1)[0], cwd: thread.cwd, runtime: id });
          if (matches.length === 12) return matches;
        }
      }
      return matches;
    }
    case "captureBinding": {
      const accel = eventToAccel(args[1]);
      if (accel) s.setKeybinding(args[0], accel);
      return;
    }
    case "resetBindings":
      s.setUi({ keybindings: {} });
      persist("ui.keybindings", {});
      return s.toast("Shortcuts reset to defaults");
    case "voiceThread": {
      const cwd = s.activeConversation()?.thread?.cwd || s.cwd || s.appInfo.home;
      const communityProjectId = s.workspaceId(s.activeThreadId ? { id: s.activeThreadId, cwd } : null);
      const response = await api.rpc("thread/start", { cwd, communityProjectId, ephemeral: true });
      if (!response?.thread?.id) throw new Error("Could not create voice thread");
      return response.thread.id;
    }
    case "stopVoice":
      return api.rpc("thread/realtime/stop", { threadId: args[0] }).catch(() => {});
    case "catalog": return catalogMenus.action(...args);
    case "project": {
      const project = selectProjectCatalog(s).resolve(args[0]);
      if (project) {
        s.newChat();
        s.setCwd(project.path, project.id);
        s.setUi({ navView: "chats" });
      }
      return;
    }
    case "pickRepository": {
      const path = await api.pickDirectory();
      if (path) return s.linkRepository(args[0], path);
      return;
    }
    case "addProject": {
      const path = args[0] || await api.pickDirectory();
      if (!path) return;
      const project = s.addLocalProject(path);
      if (project) return call("project", [project.id]);
      return;
    }
    case "hideProject": {
      const project = selectProjectCatalog(s).resolve(args[0]);
      if (!project) return;
      s.setProjectHidden(project, args[1]);
      if (args[1] && args[2] === "sidebar") {
        s.toast("Project removed from sidebar", "info", {
          label: "Undo", onClick: () => store.getState().setProjectHidden(project, false),
        });
      }
      return;
    }
    case "history": return settings.history(...args);
    case "reloadWindow": {
      // Reload data sources in place. The native window owns unsaved buffers,
      // terminal handles and subscriptions that must survive a refresh.
      const sources = [s.refreshCliStatus(), s.refreshRuntimeCatalog(true), s.refreshExternalAuth()];
      if (!s.codexOffline && s.status === "ready") sources.push(s.refreshAccountAndModels(false));
      await Promise.allSettled(sources);
      return call("refresh", []);
    }
    case "refresh":
      return Promise.all(s.runtimeOrder.filter((id) => s.providers[id] === "enabled")
        .map((id) => s.refreshHistory(id, { background: true })));
    case "setAppearance": {
      const next = writeAppearance(args[0]);
      persist("appearance", next);
      previousStyles = undefined;
      return;
    }
    case "preference":
      if (args[0] === "appearance.reduceMotion") applyMotion(args[1]);
      return persist(args[0], args[1]);
    case "prefillConsumed": return store.setState({ composerPrefill: null });
    case "visibility": {
      const resumed = document.hidden && !args[0];
      if (resumed) settings.history("reload");
      document.hidden = args[0];
      receive({ channel: "document:visibilitychange" });
      if (resumed) usage.resume();
      return;
    }
    case "terminalControl": {
      if (!["resize", "write", "terminate"].includes(args[0])) throw new Error("Invalid terminal action");
      return api.rpc("command/exec/" + args[0], args[1]).catch(() => {});
    }
    case "review": return review(s, api.rpc);
    case "panelAgents": return agents(s);
    case "sendSide": {
      await s.sendMessage(args[0], [], [], { steer: !!s.activeThreadId && s.isTurnActive(s.activeThreadId) });
      s.toast("Sent to main chat");
      return true;
    }
    case "api": {
      const [key, ...params] = args;
      if (key === "rpc" && params[0] === "skills/config/write") composer.invalidate();
      if (!Object.hasOwn(api, key)) throw new Error("Unknown API method " + key);
      return api[key](...params);
    }
    default:
      if (!Object.hasOwn(s, name) || typeof s[name] !== "function" || name.startsWith("_")) {
        throw new Error("Unknown state action " + name);
      }
      return s[name](...args);
  }
}

globalThis.dispatch = (raw) => {
  const message = JSON.parse(raw);
  if (message.action) {
    call(message.action, message.args || []).then(
      (value) => { if (message.reply) post({ reply: message.reply, value }); },
      (error) => {
        if (message.reply) post({ reply: message.reply, error: String(error.message || error) });
        else store.getState().toast(String(error.message || error), "error");
      },
    );
  } else if (message.tick) tick();
  else if (message.channel === "approval:resolved") {
    store.setState((s) => ({ approvals: s.approvals.filter((a) => a.reqId !== message.data) }));
  } else {
    if (message.channel === "appserver:status" && message.data.status === "crashed") {
      store.setState((state) => ({
        _booted: false,
        approvals: state.approvals.filter((a) => a.kind === "externalPermission"),
      }));
    }
    if (message.channel === "window:storage") {
      const { key, value } = message.data;
      if (key.startsWith("composer.draft.") && value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, JSON.stringify(value));
    }
    receive(message);
  }
};
globalThis.snapshot = snapshot;
globalThis.workspace = (raw) => JSON.stringify(workspaceDirectories(JSON.parse(raw)));
