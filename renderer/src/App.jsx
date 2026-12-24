import React, { useEffect, useState } from "react";
import DesktopShell from "@modules/desktop-shell";
import { COMMANDS, bindingsFor, matchAccel } from "@modules/shortcuts";
import { hasChatProviders, mostRecentThreadId } from "@modules/projects-navigation/state";
import { watchHistoryCache } from "@modules/conversations/state";
import * as api from "./api.js";
import { useStore, runtimeConnected, selectAgentTheme } from "./store.js";
import { cx } from "./lib/cx.js";
import { panelHook } from "./lib/panelHook.js";
import { pollWhileVisible, refreshOnFocus } from "./lib/visibility.mjs";
import {
  EXTERNAL_RUNTIMES,
  RUNTIMES,
  RUNTIME_IDS,
  hasExternalProvider,
  runtimeMeta,
} from "@modules/agent-runtimes";
import { Dialog, Toasts, Spinner } from "./components/ui.jsx";
import { IconChat, IconSearch, LucideIcon } from "./components/icons.jsx";
import { reportDiagnostic } from "@modules/diagnostics";
import { UpdatesDialog } from "@modules/updater";
import { useT } from "./i18n.jsx";

const Settings = React.lazy(() => import("@modules/settings"));

// Keep the palette independent of sidebar visibility and the conversation tree.
function AgentTheme() {
  const agent = useStore(selectAgentTheme);
  React.useInsertionEffect(() => {
    // Replace the old palette in one step. A layout read between cleanup and
    // setup would otherwise start the transition from the default colors.
    if (agent) document.body.dataset.agentTheme = agent;
    else delete document.body.dataset.agentTheme;
  }, [agent]);
  React.useInsertionEffect(() => () => { delete document.body.dataset.agentTheme; }, []);
  return null;
}

export default function App() {
  const init = useStore((state) => state.init);
  const status = useStore((state) => state.status);
  const accountChecked = useStore((state) => state.accountChecked);
  const externalAuthChecked = useStore((state) => state.externalAuthChecked);
  const anyConnected = useStore((state) =>
    RUNTIME_IDS.some((id) => runtimeConnected(state, id)));
  const connectedRuntimes = useStore((state) =>
    RUNTIME_IDS.filter((id) => runtimeConnected(state, id)).join(","));
  const setUi = useStore((state) => state.setUi);
  const settingsOpen = useStore((state) => state.ui.settingsOpen);

  useEffect(() => {
    init();
    return watchHistoryCache(useStore, document);
  }, []);

  // A different client can archive or delete a session while we are away.
  // Refresh on returning to this window without polling in the background.
  useEffect(() => {
    if (status !== "ready" || !accountChecked || !anyConnected) return;
    return refreshOnFocus(() => {
      const state = useStore.getState();
      for (const runtime of RUNTIME_IDS) {
        if (state.providers[runtime] !== "enabled") continue;
        if (runtime !== "codex" || runtimeConnected(state, runtime)) {
          state.refreshHistory(runtime, { background: true });
        }
      }
    }, 10000);
  }, [status, accountChecked, anyConnected]);

  useEffect(() => {
    reportDiagnostic("app_state", {
      accountChecked,
      connectedRuntimes: connectedRuntimes ? connectedRuntimes.split(",") : [],
      externalAuthChecked,
      status,
    });
  }, [accountChecked, connectedRuntimes, externalAuthChecked, status]);

  useEffect(() => {
    if (status !== "ready") return;
    const threadId = new URLSearchParams(window.location.search).get("thread");
    if (threadId) useStore.getState().openThread(threadId);
  }, [status]);

  useEffect(() => {
    const onKeyDown = (event) => {
      // Both shortcut implementations require at least one modifier.
      if (!event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) return;
      const state = useStore.getState();
      const overrides = state.ui.keybindings;
      const matches = (command) =>
        bindingsFor(command, overrides).some((binding) => matchAccel(event, binding));
      const run = (command) => {
        switch (command) {
          case "newChat":
            state.setUi({ navView: "chats" });
            state.newChat();
            break;
          case "newStandaloneChat":
            state.setCwd(null);
            state.setUi({ navView: "chats" });
            state.newChat();
            break;
          case "quickChat":
            api.toggleQuickChat();
            break;
          case "archiveChat":
            if (state.activeThreadId && !state.activeConversation?.()?.readOnly) {
              state.archiveThread(state.activeThreadId);
            }
            break;
          case "openInNewWindow":
            if (state.activeThreadId) api.openThreadWindow(state.activeThreadId);
            break;
          case "nextRecentChat": {
            const threadId = mostRecentThreadId(state.navBack, state.activeThreadId);
            if (threadId) state.openThread(threadId);
            break;
          }
          case "nextTab": {
            const order = ["chats", "pull-requests", "scheduled", "sites", "plugins"];
            const index = order.indexOf(state.ui.navView);
            state.setUi({ navView: order[(index + 1) % order.length] });
            break;
          }
          case "renameChat":
            if (state.activeThreadId && !state.activeConversation?.()?.readOnly) {
              useStore.setState({ renameRequest: Date.now() });
            }
            break;
          case "togglePin": {
            if (state.activeConversation?.()?.readOnly) break;
            const cwd = state.activeConversation?.()?.thread?.cwd || state.cwd;
            if (cwd) state.togglePinnedProject(cwd);
            break;
          }
          case "focusBrowserAddress":
            panelHook.open?.("browser");
            setTimeout(() =>
              document.getElementById("browser-address-input")?.focus(), 150);
            break;
          case "commandMenu":
            setUi({ commandMenuOpen: !state.ui.commandMenuOpen });
            break;
          case "toggleSidebar":
            setUi({ sidebarOpen: !state.ui.sidebarOpen });
            break;
          case "toggleSidePanel":
            setUi({ rightOpen: !state.ui.rightOpen });
            break;
          case "toggleBottomPanel":
            if (state.ui.terminalLocation === "right") panelHook.open?.("terminal");
            else setUi({ bottomOpen: !state.ui.bottomOpen });
            break;
          case "findInThread":
            setUi({ findOpen: !state.ui.findOpen });
            break;
          case "openFilesTab":
            panelHook.open?.("files");
            break;
          case "openBrowserTab":
            panelHook.open?.("browser");
            break;
          case "openSideChatTab":
            panelHook.open?.("sidechat");
            break;
          case "openReviewTab":
            panelHook.open?.("review");
            break;
          case "back":
            state.goBack();
            break;
          case "forward":
            state.goForward();
            break;
          case "closeWindow":
            window.close();
            break;
          case "settings":
            setUi({ settingsOpen: true });
            break;
        }
      };

      for (const [command] of COMMANDS) {
        if (!matches(command)) continue;
        event.preventDefault();
        run(command);
        return;
      }
    };
    const onMouseUp = (event) => {
      if (event.button !== 3 && event.button !== 4) return;
      event.preventDefault();
      const state = useStore.getState();
      if (event.button === 3) state.goBack();
      else state.goForward();
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("mouseup", onMouseUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("mouseup", onMouseUp);
    };
  }, []);

  if (status !== "ready") return <BootScreen status={status} />;
  if (!accountChecked || !externalAuthChecked) {
    return <BootScreen status="checking-account" />;
  }
  if (!anyConnected && !settingsOpen) return (
    <>
      <AuthScreen />
      <UpdatesDialog />
      <Toasts />
    </>
  );

  const overlays = (
    <>
      <AgentTheme />
      <CommandMenu />
      {settingsOpen && (
        <React.Suspense fallback={null}>
          <Settings />
        </React.Suspense>
      )}
      <ChatRemovalDialog />
      <UpdatesDialog />
      <Toasts />
    </>
  );
  return <DesktopShell overlays={overlays} />;
}

function ChatRemovalDialog() {
  const t = useT();
  const thread = useStore((s) => s.pendingChatRemoval);
  if (!thread) return null;
  const close = () => useStore.getState().requestChatRemoval(null);
  return (
    <Dialog open title="Remove chat from this app?" onClose={close}>
      <div className="mb-2 truncate text-[0.875rem] font-medium">
        {thread.name || thread.title || thread.preview || t("New chat")}
      </div>
      <div className="text-[0.8125rem] text-(--fg-secondary)">
        {t("This chat will disappear from this app, including search and archived chats. The original client keeps its copy.")}
      </div>
      <div className="mt-4 flex justify-end gap-2">
        <button autoFocus className="rounded-lg border border-(--border) px-3 py-1.5 text-[0.8125rem]" onClick={close}>
          {t("Cancel")}
        </button>
        <button className="rounded-lg bg-(--danger) px-3 py-1.5 text-[0.8125rem] font-medium text-white" onClick={() => {
          close();
          useStore.getState().deleteThread(thread.id);
        }}>
          {t("Remove from this app")}
        </button>
      </div>
    </Dialog>
  );
}

function BootScreen({ status }) {
  const t = useT();
  const binary = useStore((state) => state.binary);
  const binaryCandidates = useStore((state) => state.binaryCandidates);
  const backendError = useStore((state) => state.backendError);
  return (
    <div className="flex h-full w-full flex-col items-center justify-center gap-3 bg-(--surface)">
      {status === "crashed" ? (
        <>
          <div className="text-[0.9375rem] font-medium text-(--danger)">
            {t("ChatGPT Desktop Community backend failed to start")}
          </div>
          <div className="max-w-[26.25rem] text-center text-[0.8125rem] text-(--fg-tertiary)">
            {t("Tried to launch:")} <span className="font-mono">{binary || "codex"}</span>
            <br />
            {backendError || t("The bundled Codex runtime could not be started.")}
          </div>
          {binaryCandidates.length > 0 && (
            <details className="max-w-[35rem] text-[0.75rem] text-(--fg-tertiary)">
              <summary className="cursor-pointer text-center">{t("Show searched locations")}</summary>
              <div className="mt-2 break-all rounded-lg bg-(--surface-secondary) px-3 py-2 font-mono">
                {binaryCandidates.join("\n")}
              </div>
            </details>
          )}
          <button
            className="mt-2 rounded-lg bg-(--accent) px-4 py-2 text-[0.8125rem] font-medium text-(--accent-fg)"
            onClick={() => api.restartAppServer()}
          >
            {t("Retry")}
          </button>
        </>
      ) : (
        <>
          <Spinner size={22} className="text-(--fg-tertiary)" />
          <div className="text-[0.8125rem] text-(--fg-tertiary)">
            {status === "starting"
              ? t("Starting ChatGPT Desktop Community…")
              : status === "checking-account"
                ? t("Checking account…")
                : t("Connecting…")}
          </div>
        </>
      )}
    </div>
  );
}

function AuthScreen() {
  const t = useT();
  const loginError = useStore((state) => state.loginError);
  const providers = useStore((state) => state.providers);
  const enabled = RUNTIMES.filter(({ id }) => providers[id] === "enabled");

  useEffect(() => {
    if (!hasExternalProvider(providers)) return;
    return pollWhileVisible(() => useStore.getState().refreshExternalAuth(), 4000);
  }, [providers]);

  return (
    <div className="app-drag flex h-full w-full items-center justify-center bg-(--surface)">
      <div className="app-no-drag flex w-[25rem] flex-col items-center text-center">
        <div className="mb-5 flex size-12 items-center justify-center rounded-2xl border border-(--border) bg-(--surface-raised)">
          <IconChat size={24} />
        </div>
        <h1 className="text-[1.375rem] font-semibold">ChatGPT Desktop Community</h1>
        <p className="mt-2 max-w-[21.25rem] text-[0.8125rem] leading-5 text-(--fg-tertiary)">
          {t(enabled.length ? "Sign in with any provider below to use its account and models." : "Enable a provider to start chatting.")}
        </p>
        <div className="mt-6 flex w-full flex-col gap-2">
          {enabled.map((runtime) => (
            <AuthVendorRow key={runtime.id} meta={runtime} />
          ))}
          <button type="button" className="mt-2 text-[0.8125rem] text-(--accent) hover:underline"
            onClick={() => useStore.getState().setUi({ settingsOpen: true, settingsSection: "providers" })}>
            {t("Manage providers")}
          </button>
        </div>
        {loginError && (
          <div className="mt-4 text-[0.75rem] leading-5 text-(--danger)">
            {loginError}
          </div>
        )}
        <p className="mt-6 text-[0.6875rem] leading-4 text-(--fg-faint)">
          {t("Credentials are handled and stored locally by each provider's runtime.")}
        </p>
      </div>
    </div>
  );
}

function AuthVendorRow({ meta }) {
  const t = useT();
  const preparing = useStore((state) => state.preparingAgents?.[meta.id]);
  const connected = useStore((state) => runtimeConnected(state, meta.id));
  const loginStatus = useStore((state) => state.loginStatus);
  const startLogin = useStore((state) => state.startChatgptLogin);
  const cancelLogin = useStore((state) => state.cancelChatgptLogin);
  const startExternalLogin = useStore((state) => state.startExternalLogin);
  const codex = meta.id === "codex";
  const waiting = codex && [
    "starting",
    "waiting",
    "completing",
  ].includes(loginStatus);
  const label = loginStatus === "starting"
    ? t("Starting…")
    : loginStatus === "waiting"
      ? t("In browser…")
      : loginStatus === "completing"
        ? t("Finishing…")
        : t("Connect");

  return (
    <div className="flex items-center gap-3 rounded-xl border border-(--border-light) bg-(--surface-under) px-4 py-3 text-left">
      <span className="flex h-6 w-6 shrink-0 items-center justify-center">
        {meta.icon(20)}
      </span>
      <div className="min-w-0 flex-1">
        <div className="text-[0.8125rem] font-medium">{meta.label}</div>
        <div className="text-[0.6875rem] text-(--fg-tertiary)">
          {connected
            ? t("Connected")
            : codex
              ? t("Sign in with your ChatGPT account")
              : t("Sign in via the {provider} CLI (opens a window)", { provider: meta.label })}
        </div>
      </div>
      {connected ? (
        <LucideIcon name="Check" size={16} className="shrink-0 text-(--success)" />
      ) : (
        <button
          className="flex h-7 shrink-0 items-center rounded-lg bg-(--fg) px-3 text-[0.75rem] font-medium text-(--surface) disabled:opacity-60"
          disabled={waiting || preparing}
          onClick={() => (codex ? startLogin() : startExternalLogin(meta.id))}
        >
          {codex ? label : preparing ? t("Starting…") : t("Connect")}
        </button>
      )}
      {!connected && codex && loginStatus === "waiting" && (
        <button
          className="shrink-0 text-xs text-(--fg-tertiary) hover:text-(--fg)"
          onClick={cancelLogin}
        >
          {t("Cancel")}
        </button>
      )}
    </div>
  );
}

function CommandMenu() {
  const t = useT();
  const open = useStore((state) => state.ui.commandMenuOpen);
  const setUi = useStore((state) => state.setUi);
  const threads = useStore((state) => state.threads);
  const threadNames = useStore((state) => state.sidebarEdits.threadNames);
  const providers = useStore((state) => state.providers);
  const handoffs = useStore((state) => state.handoffs);
  const externalThreads = EXTERNAL_RUNTIMES.map((runtime) =>
    useStore((state) => state[runtime.stateKeys.threads]));
  const openThread = useStore((state) => state.openThread);
  const newChat = useStore((state) => state.newChat);
  const [query, setQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setSelectedIndex(0);
  }, [open]);
  if (!open) return null;

  const filtered = [...threads, ...externalThreads.flat()]
    .filter((thread) => {
      if (!hasChatProviders(thread.id, providers, handoffs)) return false;
      const text = `${threadNames[thread.id] || thread.name || ""} ${thread.preview || ""} ${thread.cwd || ""}`;
      return text.toLowerCase().includes(query.toLowerCase());
    })
    .slice(0, 12);
  const pick = (thread) => {
    setUi({ commandMenuOpen: false });
    if (thread) openThread(thread.id);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/30 pt-[18vh]"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) setUi({ commandMenuOpen: false });
      }}
    >
      <div
        className="fade-in w-[32.5rem] overflow-hidden rounded-2xl border border-(--border) bg-(--surface-raised)"
        style={{ boxShadow: "var(--shadow-menu)" }}
      >
        <div className="flex items-center gap-2 border-b border-(--border-light) px-4 py-3">
          <IconSearch size={14} className="text-(--fg-tertiary)" />
          <input
            autoFocus
            className="w-full bg-transparent text-[0.875rem] outline-none placeholder:text-(--fg-faint)"
            placeholder={t("Search chats…")}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setSelectedIndex(0);
            }}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                setSelectedIndex(Math.min(selectedIndex + 1, filtered.length - 1));
              } else if (event.key === "ArrowUp") {
                event.preventDefault();
                setSelectedIndex(Math.max(selectedIndex - 1, 0));
              } else if (event.key === "Enter") {
                event.preventDefault();
                pick(filtered[selectedIndex]);
              } else if (event.key === "Escape") {
                setUi({ commandMenuOpen: false });
              }
            }}
          />
          <span className="rounded border border-(--border-light) px-1.5 py-0.5 text-[0.625rem] text-(--fg-faint)">
            esc
          </span>
        </div>
        <div className="max-h-[20rem] overflow-y-auto py-1">
          <button
            className="flex w-full items-center gap-2.5 px-4 py-2 text-left text-[0.8125rem] hover:bg-(--surface-hover)"
            onClick={() => {
              setUi({ commandMenuOpen: false });
              newChat();
            }}
          >
            <span className="flex h-6 w-6 items-center justify-center rounded-md bg-(--accent-soft) text-(--accent)">
              ＋
            </span>
            {t("New chat")}
          </button>
          {filtered.map((thread, index) => {
            const meta = runtimeMeta(thread.source);
            return (
              <button
                key={thread.id}
                className={cx(
                  "flex w-full items-center gap-2.5 px-4 py-2 text-left text-[0.8125rem]",
                  index === selectedIndex
                    ? "bg-(--surface-active)"
                    : "hover:bg-(--surface-hover)",
                )}
                onMouseEnter={() => setSelectedIndex(index)}
                onClick={() => pick(thread)}
              >
                {meta
                  ? meta.icon(14, "shrink-0")
                  : <IconChat size={14} className="shrink-0 text-(--fg-tertiary)" />}
                <span className="truncate">
                  {threadNames[thread.id] || thread.name || (thread.preview || "").split("\n")[0] || t("New chat")}
                </span>
                {meta && (
                  <span className="ml-auto shrink-0 text-[0.625rem] text-(--fg-faint)">
                    {meta.label}
                  </span>
                )}
              </button>
            );
          })}
          {filtered.length === 0 && (
            <div className="px-4 py-6 text-center text-[0.8125rem] text-(--fg-tertiary)">
              {t("No matches")}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
