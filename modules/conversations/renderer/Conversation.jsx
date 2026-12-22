// Center column: thread header, scrollable message list, plan widget,
// approvals, composer. Also the new-chat home screen.
import React, { useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "@app/store.js";
import { cx } from "@app/lib/cx.js";
import { rem } from "@app/lib/cssUnits.js";
import { pollWhileVisible, whileVisible } from "@app/lib/visibility.mjs";
import { useT } from "@app/i18n.jsx";
import * as api from "@app/api.js";
import { basename, formatDuration } from "@app/lib/time.js";
import { commandActivity } from "@app/lib/commandActivity.mjs";
import vscodeIcon from "@app/assets/vscode.png";
import Composer from "./Composer.jsx";
import { ItemView, PlanWidget, ApprovalCard, TurnActionRow, TurnDiffCard } from "./items.jsx";
import { ActivityDisclosure, Menu, Dialog, IconButton, Spinner } from "@app/components/ui.jsx";
import { IconBranch, IconFolder, IconMore, IconChevronRight, IconChevronDown, IconX, IconFile, IconTerminal, IconGlobe, IconSparkle, IconFolderFilled, IconDots21, IconHeaderSidebar, IconHeaderOutputs, IconHeaderPanelBottom, IconHeaderChevronDown, IconCmdGoal, IconBookOpen, IconCodeSearching, IconEditFiles, IconGoalEdit, IconGoalPause, IconGoalResume, IconGoalTrash, IconGoalChevron, IconListFiles, IconMcpSource, IconRunCommand, IconWebSearch, IconClaude, IconKimi, LucideIcon } from "@app/components/icons.jsx";
import { panelHook } from "@app/lib/panelHook.js";
import { usePanelStore } from "@modules/workspace-panels/state";
import { CodexMark } from "@app/components/icons.jsx";
import {
  revealInFileManager,
  showInFileManager,
} from "@modules/host-copy";

const IconArrowDown = (p) => <LucideIcon name="ArrowDown" size={p.size || 16} className={p.className} style={p.style} />;
const IconBot = (p) => <LucideIcon name="Bot" size={p.size || 16} className={p.className} style={p.style} />;
const OutputsPanel = React.lazy(() =>
  import("@modules/workspace-panels").then((module) => ({
    default: module.OutputsPanel,
  })));

// ---------------------------------------------------------------------------
export default function Conversation() {
  const t = useT();
  const activeThreadId = useStore((s) => s.activeThreadId);
  const conv = useStore((s) => (s.activeThreadId ? s.conversations[s.activeThreadId] : null));
  const gs = useStore((s) => s.gs);
  const hasTurns = (conv?.turns || []).length > 0;
  const readOnly = !!conv?.readOnly;

  if (!activeThreadId) {
    return (
      <div className="flex h-full min-w-0 flex-1 flex-col">
        <Home />
      </div>
    );
  }

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col">
      {conv?.loading ? (
        <div className="flex flex-1 items-center justify-center text-(--fg-tertiary)"><Spinner size={18} /></div>
      ) : conv?.error ? (
        <div className="flex flex-1 items-center justify-center px-8 text-center text-[0.8125rem] text-(--danger)">{conv.error}</div>
      ) : !hasTurns ? (
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
          <div className="my-auto flex flex-col items-center px-4 py-6">
            {readOnly ? (
              <>
                <IconClaude size={48} className="text-[#d97757] opacity-70" />
                <div className="mt-5 text-center text-[1.25rem] leading-8 font-medium">{t("No displayable messages")}</div>
                <div className="mt-1 text-center text-[0.8125rem] text-(--fg-tertiary)">
                  {t("This Claude Code transcript is available as read-only history.")}
                </div>
              </>
            ) : (
              <>
                <CodexMark size={56} className="text-(--fg) opacity-[0.24]" />
                <div className="mt-5 text-center text-[1.75rem] leading-9 font-medium">
                  {t("What should we build in {project}?", {
                    project: matchProjectName(gs, threadCwdOf(conv)) || basename(threadCwdOf(conv)) || t("this folder"),
                  })}
                </div>
              </>
            )}
          </div>
        </div>
      ) : (
        <MessageList key={conv?.renderKey || activeThreadId} conv={conv} />
      )}
      {!hasTurns && !readOnly && <BottomArea plan={conv?.plan} goal={conv?.goal} />}
    </div>
  );
}

function threadCwdOf(conv) {
  return conv?.thread?.cwd || useStore.getState().cwd;
}

// ---------------------------------------------------------------------------
// Header content rendered inside the app's global header (see App.jsx).
// ---------------------------------------------------------------------------
export function ConversationHeaderContent() {
  const activeThreadId = useStore((s) => s.activeThreadId);
  if (!activeThreadId) return null;
  return <ThreadHeaderContent />;
}

function ThreadHeaderContent() {
  const t = useT();
  const thread = useStore((s) => {
    const id = s.activeThreadId;
    return id ? s.conversations[id]?.thread || s.threads.find((t) => t.id === id) : null;
  });

  return (
    <div className="flex items-center gap-2">
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <div className="flex min-w-0 items-center gap-0.5">
          <span className="flex h-7 w-7 shrink-0 items-center justify-center">
            {thread?.source === "claude"
              ? <IconClaude size={16} className="text-[#d97757]" />
              : thread?.source === "kimi"
                ? <IconKimi size={16} className="text-[#7777e8]" />
                : <IconFolderFilled size={16} className="text-(--fg-secondary)" />}
          </span>
          <div className="max-w-[20rem] truncate text-[0.875rem] font-medium">{thread?.name || t("New chat")}</div>
          {(thread?.source === "claude" || thread?.source === "kimi") && (
            <span className={cx(
              "shrink-0 rounded-full px-1.5 py-0.5 text-[0.625rem]",
              thread.source === "claude"
                ? "bg-[#d97757]/10 text-[#b85f43] dark:text-[#e39a80]"
                : "bg-[#7777e8]/10 text-[#6262ce] dark:text-[#aaaaf4]",
            )}>
              {thread.source === "claude" ? "Claude Code" : "Kimi Code"}
            </span>
          )}
        </div>
        {(thread?.source === "claude" || thread?.source === "kimi")
          ? <RuntimeThreadMenu thread={thread} />
          : <ThreadMenu thread={thread} />}
      </div>
    </div>
  );
}

// Conversation-side header buttons (middle column, right edge): the editor
// shortcut and the Context toggle live here in the reference app — NOT in
// the side panel's tab strip.
export function HeaderContextButtons() {
  const activeThreadId = useStore((s) => s.activeThreadId);
  const readOnly = useStore((s) => !!s.activeConversation()?.readOnly);
  const hasCwd = useStore((s) => !!s.activeConversation()?.thread?.cwd);
  const ui = useStore((s) => s.ui);
  const setUi = useStore((s) => s.setUi);
  // New chat has no conversation context: only the panel toggles show then
  // (reference new-chat page).
  if (!activeThreadId) return null;
  return (
    <div className="flex shrink-0 translate-x-0.5 items-center gap-1.5">
      {(!readOnly || hasCwd) && <OpenInEditorButton />}
      {!readOnly && (
        <IconButton
          icon={<IconHeaderOutputs />}
          size={16}
          title="Toggle pinned summary"
          active={!!ui.outputsOpen}
          onClick={() => setUi({ outputsOpen: !ui.outputsOpen })}
        />
      )}
    </div>
  );
}

// Window-level panel toggles (bottom panel, side panel).
export function HeaderPanelButtons() {
  const ui = useStore((s) => s.ui);
  const setUi = useStore((s) => s.setUi);
  return (
    <div className="flex shrink-0 translate-x-1 items-center gap-1.5">
      <IconButton
        icon={<IconHeaderPanelBottom />}
        size={16}
        title="Toggle bottom panel"
        active={!!ui.bottomOpen}
        onClick={() => setUi({ bottomOpen: !ui.bottomOpen })}
      />
      <IconButton
        icon={<IconHeaderSidebar style={{ transform: "rotate(180deg)" }} />}
        size={16}
        title="Toggle side panel"
        active={!!ui.rightOpen}
        onClick={() => setUi({ rightOpen: !ui.rightOpen })}
      />
    </div>
  );
}

// "Open in VS Code" split button (main action + dropdown), as in the
// reference app's window header.
function OpenInEditorButton() {
  const cwd = useStore((s) => {
    const conv = s.activeThreadId ? s.conversations[s.activeThreadId] : null;
    if (conv?.readOnly) return conv?.thread?.cwd || "";
    return conv?.thread?.cwd || s.cwd || "";
  });
  const [menuOpen, setMenuOpen] = useState(false);
  const chevRef = useRef(null);
  const openVSCode = () => {
    if (!cwd) return;
    api.openExternal(`vscode://file${cwd}`);
  };
  return (
    <div className="app-no-drag flex h-7 w-[3.25rem] items-stretch overflow-hidden rounded-[0.78125rem]">
      <button
        className="flex h-7 w-[1.8125rem] items-center rounded-l-[0.78125rem] border border-r-0 border-(--border) bg-black/[0.03] pl-2 pr-1 text-(--fg-secondary) hover:bg-(--surface-hover) hover:text-(--fg) dark:bg-white/[0.03]"
        title="Open in"
        onClick={openVSCode}
      >
        <img src={vscodeIcon} alt="VS Code" className="size-4" />
      </button>
      <button
        ref={chevRef}
        className="flex h-7 w-[1.4375rem] items-center rounded-r-[0.78125rem] border border-l-0 border-(--border) bg-black/[0.03] pl-0.5 pr-1.5 text-(--fg-tertiary) hover:bg-(--surface-hover) hover:text-(--fg) dark:bg-white/[0.03]"
        title="Open options"
        onClick={() => setMenuOpen(true)}
      >
        <IconHeaderChevronDown size={12} className="opacity-50" />
      </button>
      <Menu
        open={menuOpen}
        anchor={() => chevRef.current?.getBoundingClientRect()}
        onClose={() => setMenuOpen(false)}
        align="end"
        items={[
          { id: "vscode", label: "Open in VS Code", onSelect: openVSCode },
          { id: "finder", label: revealInFileManager, onSelect: () => cwd && api.showItemInFolder(cwd) },
          { id: "copy", label: "Copy path", onSelect: () => cwd && navigator.clipboard.writeText(cwd) },
        ]}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// "…" menu: rename / archive / copy working directory / copy session id.
// ---------------------------------------------------------------------------
function RuntimeThreadMenu({ thread }) {
  const toast = useStore((s) => s.toast);
  const pinned = useStore((s) => s.pinnedThreadIds.includes(thread?.id));
  const agentName = thread?.source === "kimi" ? "Kimi" : "Claude";
  const btnRef = useRef(null);
  const [menuOpen, setMenuOpen] = useState(false);

  const copy = (text, label) => {
    if (!text) return;
    navigator.clipboard.writeText(text);
    toast(`${label} copied to clipboard`);
  };
  const copyMarkdown = () => {
    const conv = useStore.getState().activeConversation?.();
    const lines = [];
    for (const turn of conv?.turns || []) {
      for (const item of turn.items || []) {
        if (item.type === "userMessage") {
          const text = (item.content || [])
            .filter((content) => content.type === "text")
            .map((content) => content.text)
            .join("\n");
          if (text) lines.push("## User\n", text);
        } else if (item.type === "agentMessage" && item.text) {
          lines.push(`## ${agentName}\n`, item.text);
        }
      }
    }
    if (lines.length) copy(lines.join("\n"), "Markdown");
    else toast("Nothing to copy", "info");
  };

  return (
    <>
      <button
        ref={btnRef}
        aria-label={`${agentName} session actions`}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        className="app-no-drag flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-(--fg-tertiary) hover:bg-(--surface-hover) hover:text-(--fg)"
        onClick={() => setMenuOpen((open) => !open)}
      >
        <IconDots21 size={18} />
      </button>
      <Menu
        open={menuOpen}
        anchor={() => btnRef.current?.getBoundingClientRect()}
        align="end"
        onClose={() => setMenuOpen(false)}
        items={[
          {
            id: "pin",
            label: pinned ? "Unpin chat" : "Pin chat",
            onSelect: () => useStore.getState().togglePinnedThread(thread?.id),
          },
          { id: "archive", label: "Archive chat", onSelect: () => useStore.getState().archiveThread(thread.id) },
          { id: "remove", label: "Remove from this app", danger: true, onSelect: () => useStore.getState().requestChatRemoval(thread) },
          { sep: true },
          {
            id: "show-transcript",
            label: showInFileManager,
            disabled: !thread?.path,
            onSelect: () => thread?.path && api.showItemInFolder(thread.path),
          },
          { sep: true },
          {
            id: "copy-cwd",
            label: "Copy working directory",
            disabled: !thread?.cwd,
            onSelect: () => copy(thread.cwd, "Working directory"),
          },
          {
            id: "copy-id",
            label: "Copy session ID",
            disabled: !thread?.sessionId,
            onSelect: () => copy(thread.sessionId, "Session ID"),
          },
          {
            id: "copy-md",
            label: "Copy as Markdown",
            onSelect: copyMarkdown,
          },
        ]}
      />
    </>
  );
}

function ThreadMenu({ thread }) {
  const t = useT();
  const activeThreadId = useStore((s) => s.activeThreadId);
  const pinned = useStore((s) => s.pinnedThreadIds.includes(s.activeThreadId));
  const renameThread = useStore((s) => s.renameThread);
  const archiveThread = useStore((s) => s.archiveThread);
  const toast = useStore((s) => s.toast);
  const renameRequest = useStore((s) => s.renameRequest);
  const btnRef = useRef(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [worktreeOpen, setWorktreeOpen] = useState(false);
  const [name, setName] = useState("");

  // ⌃R (Rename chat command) opens the same dialog.
  useEffect(() => {
    if (!renameRequest || !activeThreadId) return;
    setName(thread?.name || "");
    setRenameOpen(true);
  }, [renameRequest]);

  const copy = (text, label) => {
    if (!text) return;
    navigator.clipboard.writeText(text);
    toast(`${label} copied to clipboard`);
  };

  const copyMarkdown = () => {
    const conv = useStore.getState().activeConversation?.();
    const lines = [];
    for (const t of conv?.turns || []) {
      for (const it of t.items || []) {
        if (it.type === "userMessage") {
          lines.push("## User\n", (it.content || []).filter((c) => c.type === "text").map((c) => c.text).join("\n"));
        } else if (it.type === "agentMessage") {
          lines.push("## Assistant\n", it.text || "");
        }
      }
    }
    if (lines.length) copy(lines.join("\n"), "Markdown");
    else toast("Nothing to copy yet", "warn");
  };

  return (
    <>
      <button
        ref={btnRef}
        aria-label={t("Chat actions")}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        data-state={menuOpen ? "open" : "closed"}
        className="app-no-drag flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-(--fg-tertiary) hover:bg-(--surface-hover) hover:text-(--fg)"
        onClick={() => setMenuOpen((open) => !open)}
      >
        <IconDots21 size={18} />
      </button>
      <Menu
        open={menuOpen}
        anchor={() => btnRef.current?.getBoundingClientRect()}
        onClose={() => setMenuOpen(false)}
        items={[
          {
            id: "pin",
            label: pinned ? "Unpin chat" : "Pin chat",
            hint: "⌥⌘P",
            onSelect: () => useStore.getState().togglePinnedThread(activeThreadId),
          },
          {
            id: "rename",
            label: "Rename chat",
            hint: "⌥⌘R",
            onSelect: () => {
              setName(thread?.name || "");
              setRenameOpen(true);
            },
          },
          { id: "archive", label: "Archive chat", hint: "⇧⌘A", onSelect: () => setArchiveOpen(true) },
          { id: "remove", label: "Remove from this app", danger: true, onSelect: () => useStore.getState().requestChatRemoval(thread || { id: activeThreadId }) },
          { sep: true },
          {
            id: "sidechat",
            label: "Open side chat",
            hint: "⌥⌘S",
            onSelect: () => panelHook.open?.("sidechat"),
          },
          {
            id: "copy",
            label: "Copy",
            children: [
              { id: "copy-cwd", label: "Copy working directory", disabled: !thread?.cwd, onSelect: () => copy(thread?.cwd, "Working directory") },
              { id: "copy-id", label: "Copy session ID", disabled: !activeThreadId, onSelect: () => copy(activeThreadId, "Session ID") },
              { id: "copy-link", label: "Copy deeplink", disabled: !activeThreadId, onSelect: () => copy(`codex://local/${activeThreadId}`, "Deeplink") },
              { id: "copy-md", label: "Copy as Markdown", onSelect: copyMarkdown },
            ],
          },
          {
            id: "continue",
            label: "Continue in…",
            children: [
              {
                id: "fork",
                label: "New chat",
                disabled: !activeThreadId,
                onSelect: async () => {
                  try {
                    const r = await api.rpc("thread/fork", { threadId: activeThreadId });
                    if (r?.thread?.id) useStore.getState().openThread(r.thread.id);
                  } catch (e) {
                    toast(`Fork failed: ${e.message}`, "error");
                  }
                },
              },
              {
                id: "fork-worktree",
                label: "New worktree",
                disabled: !activeThreadId || (!thread?.gitInfo?.originUrl && !thread?.gitInfo?.branch),
                onSelect: () => setWorktreeOpen(true),
              },
            ],
          },
          { sep: true },
          {
            id: "new-window",
            label: "Open in new window",
            disabled: !activeThreadId,
            onSelect: () => api.openThreadWindow(activeThreadId),
          },
        ]}
      />

      <Dialog open={renameOpen} title="Rename chat" onClose={() => setRenameOpen(false)}>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const v = name.trim();
            if (v && activeThreadId) renameThread(activeThreadId, v);
            setRenameOpen(false);
          }}
        >
          <input
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="w-full rounded-lg border border-(--border) bg-(--surface) px-3 py-2 text-[0.875rem] outline-none focus:border-(--accent)"
            placeholder={t("Chat name")}
          />
          <div className="mt-4 flex justify-end gap-2">
            <button
              type="button"
              className="rounded-lg border border-(--border) px-3 py-1.5 text-[0.8125rem] hover:bg-(--surface-hover)"
              onClick={() => setRenameOpen(false)}
            >
              {t("Cancel")}
            </button>
            <button
              type="submit"
              disabled={!name.trim()}
              className="rounded-lg bg-(--fg) px-3 py-1.5 text-[0.8125rem] font-medium text-(--surface) hover:opacity-85 disabled:opacity-40"
            >
              {t("Save")}
            </button>
          </div>
        </form>
      </Dialog>

      <Dialog open={archiveOpen} title="Archive chat?" onClose={() => setArchiveOpen(false)}>
        <div className="text-[0.8125rem] text-(--fg-secondary)">{t("You can find it later in your archived chats.")}</div>
        <div className="mt-4 flex justify-end gap-2">
          <button
            className="rounded-lg border border-(--border) px-3 py-1.5 text-[0.8125rem] hover:bg-(--surface-hover)"
            onClick={() => setArchiveOpen(false)}
          >
            {t("Cancel")}
          </button>
          <button
            className="rounded-lg bg-(--fg) px-3 py-1.5 text-[0.8125rem] font-medium text-(--surface) hover:opacity-85"
            onClick={() => {
              setArchiveOpen(false);
              if (activeThreadId) archiveThread(activeThreadId);
            }}
          >
            {t("Archive")}
          </button>
        </div>
      </Dialog>

      <WorktreeDialog
        open={worktreeOpen}
        thread={thread}
        activeThreadId={activeThreadId}
        onClose={() => setWorktreeOpen(false)}
      />
    </>
  );
}

// Fork the thread into a fresh git worktree (branch name prompt), like the
// reference client's "Continue in new worktree".
function WorktreeDialog({ open, thread, activeThreadId, onClose }) {
  const t = useT();
  const toast = useStore((s) => s.toast);
  const openThread = useStore((s) => s.openThread);
  const codexHome = useStore((s) => s.codexHome);
  const [branch, setBranch] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      const slug = (thread?.name || "worktree").toLowerCase().replace(/[^\w\u4e00-\u9fff]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 30) || "worktree";
      setBranch(`codex/${slug}`);
    }
  }, [open]);

  const run = async () => {
    const cwd = thread?.cwd;
    const b = branch.trim();
    if (!cwd || !b) return;
    setBusy(true);
    try {
      const repo = (thread?.cwd || "").replace(/\/+$/, "").split("/").pop() || "repo";
      const wtDir = `${codexHome || ""}/worktrees/${repo}-${b.replace(/[^\w\u4e00-\u9fff-]+/g, "-")}`;
      const r = await api.rpc("command/exec", {
        command: ["git", "worktree", "add", wtDir, "-b", b],
        cwd,
        timeoutMs: 60000,
      });
      const code = r?.exitCode ?? 0;
      if (code !== 0) throw new Error((r?.stderr || r?.stdout || `git exited ${code}`).slice(0, 300));
      const fork = await api.rpc("thread/fork", { threadId: activeThreadId, cwd: wtDir });
      if (fork?.thread?.id) openThread(fork.thread.id);
      toast(`Worktree created at ${wtDir}`);
      onClose();
    } catch (e) {
      toast(`Worktree failed: ${e.message}`, "error");
    }
    setBusy(false);
  };

  return (
    <Dialog open={open} title="Continue in new worktree" onClose={onClose}>
      <div className="text-xs text-(--fg-tertiary)">
        {t("Creates a git worktree and a fork of this chat inside it.")}
      </div>
      <input
        autoFocus
        className="mt-3 w-full rounded-lg border border-(--border) bg-(--surface) px-3 py-2 font-mono text-[0.8125rem] outline-none focus:border-(--accent)"
        placeholder="codex/my-branch"
        value={branch}
        onChange={(e) => setBranch(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter" && !busy) run(); }}
      />
      <div className="mt-4 flex justify-end gap-2">
        <button className="rounded-lg px-3 py-1.5 text-[0.8125rem] text-(--fg-secondary) hover:bg-(--surface-hover)" onClick={onClose}>{t("Cancel")}</button>
        <button
          className="rounded-lg bg-(--fg) px-3 py-1.5 text-[0.8125rem] font-medium text-(--surface) hover:opacity-85 disabled:opacity-50"
          disabled={busy || !branch.trim()}
          onClick={run}
        >
          {t(busy ? "Creating…" : "Create worktree")}
        </button>
      </div>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Message list: centered column, stick-to-bottom autoscroll, floating
// scroll-to-bottom button, top fade gradient.
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// Find-in-thread bar (⌘F): query + match navigation with item highlighting.
// ---------------------------------------------------------------------------
function FindBar({ conv }) {
  const t = useT();
  const setUi = useStore((s) => s.setUi);
  const [q, setQ] = useState("");
  const [idx, setIdx] = useState(0);
  const inputRef = useRef(null);
  const showReasoning = conv?.thread?.source === "kimi";

  const matches = useMemo(() => {
    if (!q.trim()) return [];
    const needle = q.trim().toLowerCase();
    const out = [];
    for (const turn of conv?.turns || []) {
      for (const item of turn.items || []) {
        const text = itemText(item, showReasoning);
        if (text && text.toLowerCase().includes(needle)) out.push(item.id);
      }
    }
    return out;
  }, [q, conv?.turns, showReasoning]);

  useEffect(() => { inputRef.current?.focus(); }, []);
  useEffect(() => { setIdx(0); }, [q]);
  const matchId = matches[Math.min(idx, matches.length - 1)];
  useEffect(() => {
    if (!matchId) return;
    const el = document.querySelector(`[data-item-id="${CSS.escape(matchId)}"]`);
    if (!el) return;
    el.scrollIntoView({ block: "center", behavior: "smooth" });
    el.classList.add("ring-2", "ring-(--accent)", "rounded-[0.78125rem]");
    return () => el.classList.remove("ring-2", "ring-(--accent)", "rounded-[0.78125rem]");
  }, [matchId]);

  const close = () => {
    setUi({ findOpen: false });
  };
  const step = (d) => {
    if (!matches.length) return;
    setIdx((i) => (i + d + matches.length) % matches.length);
  };

  return (
    <div className="absolute top-2 right-4 z-30 flex items-center gap-1 rounded-xl border border-(--border) bg-(--surface-raised) px-2 py-1.5" style={{ boxShadow: "var(--shadow-menu)" }}>
      <input
        ref={inputRef}
        className="w-44 bg-transparent px-1 text-[0.8125rem] outline-none placeholder:text-(--fg-faint)"
        placeholder={t("Find in chat")}
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") { e.preventDefault(); step(e.shiftKey ? -1 : 1); }
          if (e.key === "Escape") close();
        }}
      />
      <span className="shrink-0 text-xs text-(--fg-tertiary)">
        {q ? `${matches.length ? Math.min(idx + 1, matches.length) : 0} / ${matches.length}` : ""}
      </span>
      <button className="flex h-5 w-5 items-center justify-center rounded text-(--fg-secondary) hover:bg-(--surface-hover)" onClick={() => step(-1)} title={t("Previous")}>↑</button>
      <button className="flex h-5 w-5 items-center justify-center rounded text-(--fg-secondary) hover:bg-(--surface-hover)" onClick={() => step(1)} title={t("Next")}>↓</button>
      <button className="flex h-5 w-5 items-center justify-center rounded text-(--fg-tertiary) hover:bg-(--surface-hover)" onClick={close} title={t("Close")}><IconX size={11} /></button>
    </div>
  );
}

// Searchable text of a thread item.
function itemText(item, showReasoning) {
  switch (item.type) {
    case "userMessage": return (item.content || []).filter((c) => c.type === "text").map((c) => c.text).join("\n");
    case "agentMessage":
    case "plan": return item.text;
    case "reasoning":
      return showReasoning
        ? [...(item.summary || []), ...(item.content || [])].join("\n")
        : "";
    case "commandExecution": return `${item.command}\n${item.aggregatedOutput || ""}`;
    case "fileChange": return (item.changes || []).map((c) => c.path).join("\n");
    case "mcpToolCall":
    case "dynamicToolCall": return `${item.server || ""} ${item.tool || ""}`;
    case "webSearch": return item.query;
    default: return "";
  }
}

function MessageList({ conv }) {
  const ref = useRef(null);
  const contentRef = useRef(null);
  const outputsOpen = useStore((s) => s.ui.outputsOpen);
  const [stickBottom, setStickBottom] = useState(true);
  const [externalActivity, setExternalActivity] = useState(null);
  const turns = conv?.turns || [];
  const showReasoning = conv?.thread?.source === "kimi";
  const activeTurnId = conv?.activeTurnId;
  const activeItems = activeTurnId ? turns.findLast((turn) => turn.id === activeTurnId)?.items || [] : [];
  const nativeLiveActivity = externalActivity && activeItems.findLast((item) => item.status === "inProgress");
  const showExternalActivity = externalActivity
    && !(nativeLiveActivity?.type === "commandExecution"
      && nativeLiveActivity.command === externalActivity.command);

  const itemCount = turns.reduce((n, t) => n + (t.items?.length || 0), 0) + (showExternalActivity ? 1 : 0);

  // The active TurnView renders its own "Working for Xs" header once the turn
  // has work items; until then the standalone WorkingRow fills in.
  const hasActiveWork = activeItems.some((item) =>
    item.type !== "userMessage"
    && (showReasoning || item.type !== "reasoning")
    && !(item.type === "agentMessage" && !item.text),
  );

  useEffect(() => {
    const file = conv?.thread?.path;
    if (conv?.readOnly || !file) {
      setExternalActivity(null);
      return;
    }
    return whileVisible(() => {
      setExternalActivity(null);
      return api.watchRolloutActivity(file, setExternalActivity);
    });
  }, [conv?.readOnly, conv?.thread?.path]);

  useEffect(() => {
    if (stickBottom && ref.current) {
      ref.current.scrollTop = ref.current.scrollHeight;
    }
  }, [itemCount, stickBottom]);

  useEffect(() => {
    if (!contentRef.current) return;
    const observer = new ResizeObserver(() => {
      if (stickBottom && ref.current) ref.current.scrollTop = ref.current.scrollHeight;
    });
    observer.observe(contentRef.current);
    return () => observer.disconnect();
  }, [stickBottom]);

  const onScroll = () => {
    const el = ref.current;
    if (!el) return;
    setStickBottom(el.scrollTop + el.clientHeight > el.scrollHeight - 80);
  };

  const scrollToBottom = React.useCallback(() => {
    setStickBottom(true);
    if (ref.current) ref.current.scrollTop = ref.current.scrollHeight;
  }, []);

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div ref={ref} onScroll={onScroll} className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto">
        <div ref={contentRef} className="flex min-h-full shrink-0 flex-col justify-start">
          <div className="mx-auto flex w-full max-w-(--thread-content-max-width) flex-col gap-(--conversation-item-gap) px-4 pt-4 pb-11">
            {conv?.thread?.forkedFromId && <ForkedFromCard forkedFromId={conv.thread.forkedFromId} />}
            {turns.map((turn, turnIndex) => (
              <TurnView
                key={turn.id}
                turn={turn}
                streaming={turn.id === activeTurnId}
                latest={turnIndex === turns.length - 1}
                showReasoning={showReasoning}
                turnDiff={turnIndex === turns.length - 1 ? conv.diff : null}
              />
            ))}
            {activeTurnId && !hasActiveWork && !conv.plan && <WorkingRow conv={conv} />}
            {showExternalActivity && <WorklogActionRow item={externalActivity} live />}
          </div>
        </div>
      </div>
      {!conv?.readOnly && (
        <BottomArea
          plan={conv.plan}
          goal={conv.goal}
          onScrollToBottom={!stickBottom ? scrollToBottom : null}
        />
      )}
      {useStore((s) => s.ui.findOpen) && <FindBar conv={conv} />}
      <MessageRail turns={turns} />
      <div className="pointer-events-none absolute inset-x-0 top-0 h-4 bg-gradient-to-b from-(--surface) to-transparent" />
      {!conv?.readOnly && outputsOpen && (
        <React.Suspense fallback={null}>
          <OutputsPanel />
        </React.Suspense>
      )}
    </div>
  );
}

// Stream updates replace the changed turn and preserve all other references.
const TurnView = React.memo(function TurnView({ turn, streaming, latest, showReasoning, turnDiff }) {
  const items = turn.items || [];
  const lastAgent = items.reduce((acc, it, i) => (it.type === "agentMessage" ? i : acc), -1);
  const showActions = !streaming && turn.status === "completed" && lastAgent >= 0;
  const compactHistorical = !streaming && !latest && turn.status === "completed";

  // A localhost web-preview card follows the final message (reference renders
  // one when the reply points at a local preview server).
  const agentText = streaming ? "" : items.filter((it) => it.type === "agentMessage").map((it) => it.text || "").join("\n");
  const previewUrl = (agentText.match(/https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?(?:\/[^\s)\]>"']*)?/) || [])[0];
  const fileChanges = useMemo(
    () => items
      .filter((item) => item.type === "fileChange" && item.status !== "inProgress")
      .flatMap((item) => item.changes || []),
    [items],
  );

  // Commentary remains visible. Only consecutive work items collapse into
  // the reference activity summary row.
  const segments = [];
  {
    let buf = [];
    let firstIndex = 0;
    const flush = () => {
      if (buf.length) segments.push({ kind: "work", items: buf, index: firstIndex });
      buf = [];
    };
    items.forEach((item, index) => {
      if (compactHistorical) {
        if (item.type === "agentMessage" && index !== lastAgent) return;
        if (WORK_ITEM_TYPES.has(item.type)) return;
      }
      if (item.type === "reasoning" && !showReasoning) return;
      const emptyReasoning = item.type === "reasoning"
        && !(item.summary?.length || item.content?.length);
      if (emptyReasoning && !(streaming && index === items.length - 1)) return;
      if (WORK_ITEM_TYPES.has(item.type)) {
        const subAgentKind = item.type === "subAgentActivity" ? item.kind || "interacted" : null;
        const bufferedSubAgentKind = buf[0]?.type === "subAgentActivity"
          ? buf[0].kind || "interacted"
          : null;
        if (buf.length && subAgentKind !== bufferedSubAgentKind) flush();
        if (buf.length === 0) firstIndex = index;
        buf.push(item);
      } else {
        flush();
        segments.push({ kind: "item", item, index });
      }
    });
    flush();
  }

  const renderItem = (item, index, streamLast) => {
    const body = (
      <React.Fragment key={item.id ?? `i${index}`}>
        <ItemView
          item={item}
          streaming={streamLast}
          turnId={turn.id}
          showReasoning={showReasoning}
        />
      </React.Fragment>
    );
    return item.type === "userMessage"
      ? <div key={item.id ?? `i${index}`} id={`um-${item.id}`} className="scroll-mt-24">{body}</div>
      : body;
  };

  return (
    <div className="group/turn flex flex-col gap-(--conversation-item-gap)">
      {segments.map((seg, segmentIndex) =>
        seg.kind === "work" ? (
          <WorklogGroup
            key={`w${seg.index}`}
            items={seg.items}
            live={streaming && segmentIndex === segments.length - 1}
          />
        ) : (
          renderItem(seg.item, seg.index, streaming && segmentIndex === segments.length - 1)
        )
      )}
      {!streaming && (previewUrl || fileChanges.length > 0 || showActions) && (
        <div className={cx("flex flex-col", previewUrl || fileChanges.length > 0 ? "-mt-1" : "-mt-4")}>
          {previewUrl && (
            <div className={fileChanges.length > 0 ? "mb-3" : ""}>
              <WebPreviewCard url={previewUrl} />
            </div>
          )}
          {fileChanges.length > 0 && <TurnDiffCard diff={turnDiff} changes={fileChanges} />}
          {showActions && <TurnActionRow turn={turn} />}
        </div>
      )}
      {turn.status === "failed" && turn.error && (
        <div className="rounded-[0.78125rem] border border-(--danger) bg-(--danger-soft) px-3 py-2 text-[0.8125rem] text-(--danger)">
          {turn.error.message || String(turn.error)}
        </div>
      )}
      {turn.status === "interrupted" && (
        <div className="flex items-center gap-3 py-1">
          <div className="h-[0.0625rem] flex-1 bg-(--border-light)" />
          <span className="text-xs text-(--fg-faint)">
            You stopped{turn.durationMs ? ` after ${formatDuration(turn.durationMs)}` : ""}
          </span>
          <div className="h-[0.0625rem] flex-1 bg-(--border-light)" />
        </div>
      )}
    </div>
  );
});

// "Web preview / Website / Open in ⌄" card rendered after a reply that links
// to a local preview server (reference card).
function WebPreviewCard({ url }) {
  const [menu, setMenu] = useState(false);
  const openInApp = () => {
    setMenu(false);
    usePanelStore.getState().open("browser");
    setTimeout(() => window.dispatchEvent(new CustomEvent("codex:open-url", { detail: { url } })), 80);
  };
  return (
    <div className="relative flex items-center gap-3 rounded-[0.875rem] border border-(--border-light) bg-(--surface-under) px-3.5 py-2.5">
      <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-(--surface)">
        <IconGlobe size={17} className="text-(--fg-secondary)" />
      </span>
      <div className="min-w-0 flex-1">
        <div className="text-[0.875rem]">Web preview</div>
        <div className="text-xs text-(--fg-tertiary)">Website</div>
      </div>
      <button
        className="flex h-7 shrink-0 items-center gap-1 rounded-full border border-(--border) px-3 text-[0.8125rem] hover:bg-(--surface-hover)"
        onClick={() => setMenu(!menu)}
      >
        Open in <IconChevronDown size={12} className="text-(--fg-tertiary)" />
      </button>
      {menu && (
        <div
          className="absolute right-3 top-full z-20 mt-1 w-44 overflow-hidden rounded-xl border border-(--border) bg-(--dropdown-bg) py-1"
          style={{ boxShadow: "var(--shadow-menu)" }}
        >
          <button
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[0.8125rem] hover:bg-(--surface-hover)"
            onClick={openInApp}
          >
            Browser
          </button>
          <button
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[0.8125rem] hover:bg-(--surface-hover)"
            onClick={() => { api.openExternal(url); setMenu(false); }}
          >
            Default browser
          </button>
        </div>
      )}
    </div>
  );
}

const WORK_ITEM_TYPES = new Set([
  "commandExecution", "mcpToolCall", "dynamicToolCall",
  "webSearch", "sleep", "hookPrompt",
  "fileChange", "collabAgentToolCall", "subAgentActivity",
]);

// Left-edge navigation rail: one tick per user message; click to jump,
// hover to preview. Matches the reference client's thread rail.
function MessageRail({ turns }) {
  const [hovered, setHovered] = useState(null);
  const { ids, entry } = useMemo(() => {
    const ids = [];
    let entry;
    for (const turn of turns) {
      for (const item of turn.items || []) {
        if (item.type !== "userMessage") continue;
        if (ids.length === hovered) entry = { item, turn };
        ids.push(item.id);
      }
    }
    return { ids, entry };
  }, [turns, hovered]);
  if (ids.length < 2) return null;
  const reply = entry?.turn.items.findLast((item) => item.type === "agentMessage" && item.text?.trim());
  return (
    <nav className="absolute top-1/2 left-4 z-20 -translate-y-1/2">
      <RailMarkers ids={ids} hovered={hovered} setHovered={setHovered} />
      {entry && (
        <div
          className="pointer-events-none absolute left-9 w-80 -translate-y-1/2 select-none rounded-[0.9375rem] p-2 text-left backdrop-blur-[0.125rem]"
          style={{
            top: rem(hovered * 10 + 5),
            background: "color-mix(in srgb, var(--surface-raised) 95%, transparent)",
            boxShadow: "0 0 0 0.03125rem rgb(26 28 31 / 0.08), 0 0.5rem 1rem -0.25rem rgb(0 0 0 / 0.12)",
          }}
        >
          <div className="h-5 truncate text-[0.8125rem] leading-5 font-medium">
            {itemText(entry.item).replace(/\s+/g, " ").trim() || "Message"}
          </div>
          <div
            className="mt-1 h-[3.75rem] overflow-hidden text-[0.8125rem] leading-[1.3125rem] text-(--fg-tertiary)"
            style={{ display: "-webkit-box", WebkitBoxOrient: "vertical", WebkitLineClamp: 3 }}
          >
            {(reply?.text || "").replace(/`/g, "").replace(/\s+/g, " ").trim()}
          </div>
        </div>
      )}
    </nav>
  );
}

// Only the preview needs reply text. The markers depend on user IDs and hover.
const RailMarkers = React.memo(function RailMarkers({ ids, hovered, setHovered }) {
  const [current, setSelected] = useState(null);
  const scales = [1, 0.76924, 0.53848, 0.38464, 0.2308];
  return (
    <div className="flex max-h-[70vh] w-9 flex-col overflow-y-auto">
      {ids.map((id, i) => (
        <button
          key={id ?? i}
          aria-current={i === current ? "true" : undefined}
          aria-label={`Jump to user message ${i + 1}`}
          className="group/navigation-row flex h-2.5 w-9 shrink-0 items-center"
          onMouseEnter={() => setHovered(i)}
          onMouseLeave={() => setHovered(null)}
          onClick={() => {
            setSelected(i);
            const el = document.getElementById(`um-${id}`);
            el?.scrollIntoView({ behavior: "smooth", block: "start" });
          }}
        >
          <span className="flex h-0.5 w-[1.875rem] items-center">
            <span
              className={cx(
                "h-0.5 w-[1.625rem] origin-left transition-[transform,background-color,opacity]",
                i === hovered
                  ? "bg-(--fg) opacity-100"
                  : i === current
                    ? "bg-(--fg) opacity-60"
                    : "bg-(--fg-tertiary) opacity-40",
              )}
              style={{
                transform: `scaleX(${hovered == null
                  ? scales.at(-1)
                  : scales[Math.min(Math.abs(i - hovered), scales.length - 1)]})`,
              }}
            />
          </span>
        </button>
      ))}
    </div>
  );
}, (prev, next) =>
  prev.hovered === next.hovered && prev.setHovered === next.setHovered
  && prev.ids.length === next.ids.length
  && prev.ids.every((id, index) => id === next.ids[index]));

// "Read files, ran commands" — collapsible group of consecutive work items;
// expands to one row per action (reference worklog rows). Live groups show
// their rows directly under the turn's "Working for Xs" header.
function WorklogGroup({ items, live }) {
  const [open, setOpen] = useState(false);
  const activityKind = worklogActivityKind(items);
  if (items.every((item) => item.type === "subAgentActivity")) {
    return <SubAgentActivityGroup items={items} />;
  }
  if (items.length === 1
    && items[0].type === "fileChange"
    && (items[0].changes || []).length === 1) {
    return <ItemView item={items[0]} streaming={live} turnId={undefined} />;
  }
  if (items.length === 1 && items[0].type !== "fileChange") {
    return <WorklogActionRow item={items[0]} live={live} />;
  }
  return (
    <div className={cx("flex flex-col", open && "gap-1")}>
      <button
        type="button"
        aria-expanded={open}
        data-activity-icon={activityKind}
        className={cx(
          "group/activity-header inline-flex min-w-0 max-w-full cursor-pointer self-start items-center gap-1 text-left text-[0.875rem] leading-[1.3125rem] font-[445]",
          "text-(--fg)",
        )}
        onClick={() => setOpen(!open)}
      >
        <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
          <WorklogActivityIcon kind={activityKind} item={items[0]} live={live} />
          <span className="min-w-0 truncate">{worklogLabel(items)}</span>
          {live && <Spinner size={11} className="shrink-0" />}
        </span>
        <IconGoalChevron
          size={14}
          className={cx(
            "activity-chevron shrink-0 opacity-0 transition-transform duration-[300ms] group-hover/activity-header:opacity-100 group-focus-visible/activity-header:opacity-100",
            open && "rotate-90 opacity-100",
          )}
        />
      </button>
      <ActivityDisclosure open={open}>
        <div className="flex flex-col gap-1">
          {items.map((item, i) => (
            <WorklogActionRow key={item.id ?? i} item={item} live={false} />
          ))}
        </div>
      </ActivityDisclosure>
    </div>
  );
}

function subAgentDisplayName(item) {
  const raw = item.agentPath || item.agentNickname || item.agentThreadId || "Subagent";
  const leaf = String(raw).split("/").filter(Boolean).at(-1) || "Subagent";
  const words = leaf.replace(/[_-]+/g, " ").trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : "Subagent";
}

function SubAgentActivityGroup({ items }) {
  const openThread = useStore((s) => s.openThread);
  const agents = [];
  const seen = new Set();
  for (const item of items) {
    const key = item.agentThreadId || item.agentPath || item.id;
    if (seen.has(key)) continue;
    seen.add(key);
    agents.push(item);
  }
  const visible = agents.slice(0, 3);
  const kind = items.at(-1)?.kind || "interacted";
  const state = kind === "started"
    ? "started working"
    : kind === "interrupted"
      ? "interrupted"
      : "updated";
  const remainder = agents.length - visible.length;
  return (
    <section
      className="min-w-0 text-[0.875rem] leading-5 text-(--conversation-body)"
      data-testid="subagent-activity-inline-group"
    >
      {visible.map((item) => {
        const label = subAgentDisplayName(item);
        return (
          <button
            key={item.agentThreadId || item.agentPath || item.id}
            type="button"
            className="mr-1.5 inline-flex h-7 max-w-48 min-w-0 items-center gap-1.5 rounded-full border border-(--border-light) bg-(--surface-under) pr-2 pl-1.5 align-middle first:-ml-1.5 hover:border-(--border-heavy) hover:bg-(--surface-hover) hover:text-(--fg)"
            title={label}
            onClick={() => item.agentThreadId && openThread(item.agentThreadId)}
          >
            <span className="flex size-4 shrink-0 items-center justify-center rounded-full bg-(--surface-raised)">
              <IconBot size={12} />
            </span>
            <span className="min-w-0 truncate">{label}</span>
          </button>
        );
      })}
      <span className="inline">
        {remainder > 0
          ? `and ${remainder} other subagent${remainder === 1 ? "" : "s"} ${state}`
          : state}
      </span>
    </section>
  );
}

function worklogActivityKind(items) {
  if (items.some((item) => item.type === "mcpToolCall" || item.type === "dynamicToolCall")
    && !items.some(isCommandAction)
    && !items.some(isReadAction)) return "mcp-source";
  if (items.some((item) => item.type === "fileChange")) return "edit-files";
  const firstCommand = items.find((item) => item.type === "commandExecution");
  if (firstCommand) return commandActivity(firstCommand).kind;
  if (items.some(isReadAction)) return "read-files";
  if (items.some(isCommandAction) || items.some(isReadAction)) return "run-command";
  if (items.some((item) => item.type === "webSearch")) return "web-search";
  return "run-command";
}

function WorklogActivityIcon({ kind, item, live }) {
  const tone = live ? "text-(--fg)" : "text-(--conversation-body)";
  if (kind === "web-search") return <IconWebSearch size={16} className={cx("activity-web-search shrink-0", tone)} />;
  if (kind === "read-files") return <IconBookOpen size={16} className={cx("activity-read-files shrink-0", tone)} />;
  if (kind === "code-searching") return <IconCodeSearching size={16} className={cx("activity-code-searching shrink-0", tone)} />;
  if (kind === "list-files") return <IconListFiles size={16} className={cx("activity-list-files shrink-0", tone)} />;
  if (kind === "edit-files") return <IconEditFiles size={16} className={cx("activity-edit-files shrink-0", tone)} />;
  if (kind === "mcp-source") {
    const logo = item?.source?.logoUrl || item?.source?.logoUrlDark || item?.logoUrl || item?.toolIcons?.[0];
    return logo
      ? <img src={logo} alt="" className="size-4 shrink-0 rounded-[0.125rem] object-contain" />
      : <IconMcpSource size={16} className={cx("activity-mcp-source shrink-0", tone)} />;
  }
  return <IconRunCommand size={16} className={cx("activity-run-command shrink-0", tone)} />;
}

// Aggregated group label, e.g. "Read files, ran commands".
function worklogLabel(items) {
  if (items.length === 1 && (items[0].type === "mcpToolCall" || items[0].type === "dynamicToolCall")) {
    return toolActivityLabel(items[0]);
  }
  let reads = 0, cmds = 0, edits = 0, webs = 0, tools = 0;
  for (const it of items) {
    if (isReadAction(it)) reads++;
    else if (it.type === "commandExecution" && commandActivity(it).category === "exploration") reads++;
    else if (isCommandAction(it)) cmds++;
    else if (it.type === "fileChange") edits += Math.max(1, (it.changes || []).length);
    else if (it.type === "webSearch") webs++;
    else tools++;
  }
  const parts = [];
  if (edits) parts.push(edits === 1 ? "Edited a file" : "Edited files");
  if (reads) parts.push("Read files");
  if (cmds) parts.push(cmds === 1 ? "Ran a command" : "Ran commands");
  if (webs) parts.push("searched the web");
  if (tools && !parts.length) {
    const toolItems = items.filter((item) =>
      item.type === "mcpToolCall" || item.type === "dynamicToolCall");
    const sources = new Set(toolItems.map((item) => item.server || item.tool || "tool"));
    parts.push(toolItems.length && sources.size === 1 ? toolActivityLabel(toolItems[0]) : "Used tools");
  }
  return parts.map((part, index) => index === 0 ? part : part.charAt(0).toLowerCase() + part.slice(1)).join(", ") || "Worked";
}

function toolActivityLabel(item) {
  const raw = item.server || item.tool || "tool";
  const name = raw
    .split(/[-_]/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
  return `Used ${name}`;
}

// Tool calls that present as "Read <file>" rows.
function isReadAction(it) {
  if (it.type !== "mcpToolCall" && it.type !== "dynamicToolCall") return false;
  return /read/i.test(it.tool || it.name || "");
}

function isCommandAction(it) {
  return it.type === "commandExecution";
}

function readActionPath(it) {
  const args = it.arguments || it.input || {};
  const p = args.path || args.file_path || args.filePath || args.target || "";
  return p ? basename(String(p)) : null;
}

// One worklog action row: "Read SKILL.md" / "Ran <cmd> ›" / fallback item.
function WorklogActionRow({ item, live }) {
  const [open, setOpen] = useState(false);
  if (item.type === "fileChange") {
    return <ItemView item={item} streaming={live} turnId={undefined} />;
  }
  if (isReadAction(item)) {
    const name = readActionPath(item) || item.title || "file";
    return (
      <div data-activity-icon="read-files" className={cx("flex items-center gap-1.5 text-[0.8125rem]", live ? "text-(--fg)" : "text-(--fg-tertiary)")}>
        <IconBookOpen size={16} className="activity-read-files shrink-0" />
        <span className="min-w-0 truncate">Read <span className="underline">{name}</span></span>
        {live && <Spinner size={11} className="shrink-0" />}
      </div>
    );
  }
  if (item.type === "commandExecution") {
    const running = item.status === "inProgress";
    const activity = commandActivity(item);
    return (
      <div className={cx("flex flex-col", open && "gap-1")}>
        <button
          type="button"
          aria-expanded={open}
          data-activity-icon={activity.kind}
          className={cx(
            "group/activity-header inline-flex min-w-0 max-w-full cursor-pointer self-start items-center gap-1 text-left text-[0.875rem] leading-[1.3125rem] font-[445]",
            live ? "text-(--fg)" : "text-(--conversation-body)",
          )}
          onClick={() => setOpen(!open)}
        >
          <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
            <WorklogActivityIcon kind={activity.kind} item={item} live={live} />
            <span className="min-w-0 truncate">{activity.label}</span>
          </span>
          <IconGoalChevron
            size={14}
            className={cx(
              "activity-chevron shrink-0 opacity-0 transition-transform duration-[300ms] group-hover/activity-header:opacity-100 group-focus-visible/activity-header:opacity-100",
              open && "rotate-90 opacity-100",
            )}
          />
        </button>
        <ActivityDisclosure open={open}>
          <pre className="max-h-60 overflow-auto rounded-lg border border-(--border-light) bg-(--surface-under) px-3 py-2 font-mono text-xs leading-5 whitespace-pre-wrap break-all text-(--fg-secondary)">
            {(item.aggregatedOutput || "").slice(-4000) || (running ? "Running…" : "No output")}
          </pre>
        </ActivityDisclosure>
      </div>
    );
  }
  if (item.type === "mcpToolCall" || item.type === "dynamicToolCall") {
    return <ItemView item={item} streaming={live} turnId={undefined} />;
  }
  return <ItemView item={item} streaming={live} turnId={undefined} />;
}

// "Continued from chat" card shown at the top of forked threads.
function ForkedFromCard({ forkedFromId }) {
  const [source, setSource] = useState(null);
  const openThread = useStore((s) => s.openThread);
  useEffect(() => {
    let live = true;
    api.rpc("thread/read", { threadId: forkedFromId, includeTurns: false })
      .then((r) => live && setSource(r?.thread || null))
      .catch(() => {});
    return () => { live = false; };
  }, [forkedFromId]);
  return (
    <button
      className="flex items-center gap-2 rounded-[0.78125rem] border border-(--border-light) bg-(--surface-under) px-3 py-2 text-left hover:bg-(--surface-hover)"
      onClick={() => openThread(forkedFromId)}
      title={source?.name || forkedFromId}
    >
      <IconBranch size={13} className="shrink-0 text-(--fg-tertiary)" />
      <span className="text-[0.8125rem] text-(--fg-tertiary)">Continued from chat</span>
      <span className="min-w-0 flex-1 truncate text-[0.8125rem] text-(--accent)">
        {source?.name || (source?.preview || "").split("\n")[0] || "source chat"}
      </span>
    </button>
  );
}

// Turn-level "Working for Xs" header for the whole running turn (the
// reference client keeps one such header for the active turn).
function WorkingRow({ conv }) {
  const turn = (conv.turns || []).find((t) => t.id === conv.activeTurnId);
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    const startedMs = turn?.startedAt ? turn.startedAt * 1000 : Date.now();
    const tick = () => setElapsed(Math.max(0, Date.now() - startedMs));
    return pollWhileVisible(tick, 1000);
  }, [turn?.startedAt]);
  return (
    <div className="flex flex-col items-start gap-2 text-[0.875rem] leading-[1.3125rem]">
      <span className="text-(--conversation-body)">Working{elapsed > 1500 ? ` for ${formatDuration(elapsed)}` : ""}</span>
      <div className="w-full border-t border-(--border)" />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Bottom area: gradient fade, plan widget, approvals, composer, footer line.
// ---------------------------------------------------------------------------
const BottomArea = React.memo(function BottomArea({ plan, goal, onScrollToBottom }) {
  const t = useT();
  const approvalsAll = useStore((s) => s.approvals);
  const activeThreadId = useStore((s) => s.activeThreadId);
  const pendingNewThread = useStore((s) => s.pendingNewThread);
  const goalDialogOpen = useStore((s) => s.ui.goalDialogOpen);
  const approvals = approvalsAll.filter((a) => !a.threadId || a.threadId === activeThreadId);
  return (
    <div className="relative z-10 w-full shrink-0 bg-(--surface)">
      {onScrollToBottom && (
        <button
          type="button"
          aria-label="Scroll to bottom"
          title={t("Scroll to bottom")}
          className="absolute -top-10 left-1/2 z-20 flex h-8 w-8 -translate-x-1/2 items-center justify-center rounded-full border border-(--border) bg-(--surface-raised) text-(--fg-secondary) hover:bg-(--surface-hover) hover:text-(--fg)"
          style={{ boxShadow: "var(--shadow-menu)" }}
          onClick={onScrollToBottom}
        >
          <IconArrowDown size={15} />
        </button>
      )}
      <div className="mx-auto flex w-full max-w-(--thread-content-max-width) flex-col gap-2 px-4">
        {plan && <PlanWidget plan={plan} />}
        {approvals.map((a) => (
          <ApprovalCard key={a.reqId} approval={a} />
        ))}
        {pendingNewThread && (
          <div className="flex items-center gap-2 text-[0.8125rem] text-(--fg-tertiary)">
            <Spinner size={13} /> {t("Starting chat…")}
          </div>
        )}
        {goal?.objective && <GoalChip goal={goal} />}
      </div>
      <div className="mx-auto w-full max-w-[48rem]">
        <Composer />
      </div>
      <GoalDialog open={goalDialogOpen} goal={goal} />
    </div>
  );
});

// Active goal chip above the composer: objective + status, clear on ✕.
function GoalChip({ goal }) {
  const t = useT();
  const activeThreadId = useStore((s) => s.activeThreadId);
  const setUi = useStore((s) => s.setUi);
  const objectiveRef = useRef(null);
  const [expanded, setExpanded] = useState(false);
  const [truncated, setTruncated] = useState(false);
  React.useLayoutEffect(() => {
    const element = objectiveRef.current;
    if (!element || expanded) return undefined;
    const measure = () => setTruncated(element.scrollWidth > element.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [expanded, goal.objective]);
  const clear = async () => {
    try { await api.rpc("thread/goal/clear", { threadId: activeThreadId }); } catch {}
    useStore.getState()._mutateConv(activeThreadId, (c) => ({ ...c, goal: null }));
  };
  const togglePaused = async () => {
    const status = goal.status === "paused" ? "active" : "paused";
    try {
      const res = await api.rpc("thread/goal/set", { threadId: activeThreadId, status });
      const next = res?.goal ?? { ...goal, status };
      useStore.getState()._mutateConv(activeThreadId, (c) => ({ ...c, goal: next }));
    } catch {}
  };
  return (
    <div
      className="active-goal-bar mx-[0.8125rem] overflow-clip rounded-t-2xl border-x border-t bg-[rgb(255_255_255/0.67)] backdrop-blur-sm dark:bg-[rgb(38_38_38/0.672)]"
      style={{ borderColor: "color-mix(in srgb, var(--border) 80%, transparent)" }}
    >
      <div className="flex h-[2.125rem] items-center gap-2 px-3 py-[0.3125rem] text-[0.875rem] leading-4 font-[445]">
        <IconCmdGoal size={14} className="shrink-0 text-(--fg-tertiary) opacity-70" />
        <span className="shrink-0">{t("Pursuing goal")}</span>
        <span ref={objectiveRef} className="-ml-1 min-w-0 flex-1 truncate text-(--fg-tertiary)">
          {expanded ? null : goal.objective}
        </span>
        {goal.timeUsedSeconds != null && (
          <span className="-ml-0.5 shrink-0 text-(--fg-tertiary)">{formatDuration(goal.timeUsedSeconds * 1000)}</span>
        )}
        <IconButton icon={<IconGoalEdit />} size={14} title="Edit goal" onClick={() => setUi({ goalDialogOpen: true })} />
        <IconButton
          icon={goal.status === "paused" ? <IconGoalResume /> : <IconGoalPause />}
          size={14}
          title={goal.status === "paused" ? "Resume goal" : "Pause goal"}
          onClick={togglePaused}
        />
        <IconButton icon={<IconGoalTrash />} size={14} title="Clear goal" onClick={clear} />
        {(truncated || expanded) && (
          <IconButton
            icon={<IconGoalChevron className={cx("transition-transform", expanded && "rotate-90")} />}
            size={14}
            title={expanded ? "Hide full goal" : "Show full goal"}
            aria-expanded={expanded}
            onClick={() => setExpanded((value) => !value)}
          />
        )}
      </div>
      {expanded && (
        <div className="max-h-[7.5rem] overflow-y-auto px-3 pb-2 text-[0.875rem] leading-5 break-words whitespace-pre-wrap text-(--fg-tertiary)">
          {goal.objective}
        </div>
      )}
    </div>
  );
}

// Goal dialog: set objective + optional token budget (thread/goal/set).
function GoalDialog({ open, goal }) {
  const t = useT();
  const activeThreadId = useStore((s) => s.activeThreadId);
  const setUi = useStore((s) => s.setUi);
  const toast = useStore((s) => s.toast);
  const [objective, setObjective] = useState("");
  const [budget, setBudget] = useState("");
  useEffect(() => {
    if (open) {
      setObjective(goal?.objective || "");
      setBudget(goal?.tokenBudget ? String(goal.tokenBudget) : "");
    }
  }, [open]);
  const close = () => setUi({ goalDialogOpen: false });
  const submit = async () => {
    const obj = objective.trim();
    if (!obj || !activeThreadId) return;
    try {
      const params = { threadId: activeThreadId, objective: obj };
      if (budget.trim() && !isNaN(Number(budget))) params.tokenBudget = Number(budget);
      await api.rpc("thread/goal/set", params);
      useStore.getState()._mutateConv(activeThreadId, (c) => ({ ...c, goal: { objective: obj, status: "active", tokenBudget: params.tokenBudget } }));
      close();
    } catch (e) {
      toast(`Goal failed: ${e.message}`, "error");
    }
  };
  return (
    <Dialog open={open} title="Set a goal" onClose={close}>
      <div className="mb-2 text-xs text-(--fg-tertiary)">{t("The assistant keeps pursuing the goal across turns until it is done or you clear it.")}</div>
      <textarea
        autoFocus
        rows={3}
        className="w-full resize-none rounded-lg border border-(--border) bg-(--surface) px-3 py-2 text-[0.8125rem] outline-none focus:border-(--accent)"
        placeholder={t("Describe your goal, define measurable outcomes for best results")}
        value={objective}
        onChange={(e) => setObjective(e.target.value)}
      />
      <input
        className="mt-2 w-full rounded-lg border border-(--border) bg-(--surface) px-3 py-2 text-[0.8125rem] outline-none focus:border-(--accent)"
        placeholder={t("Token budget (optional)")}
        value={budget}
        onChange={(e) => setBudget(e.target.value)}
      />
      <div className="mt-4 flex justify-end gap-2">
        <button className="rounded-lg px-3 py-1.5 text-[0.8125rem] text-(--fg-secondary) hover:bg-(--surface-hover)" onClick={close}>{t("Cancel")}</button>
        <button
          className="rounded-lg bg-(--fg) px-3 py-1.5 text-[0.8125rem] font-medium text-(--surface) hover:opacity-85 disabled:opacity-50"
          disabled={!objective.trim()}
          onClick={submit}
        >
          {t("Set goal")}
        </button>
      </div>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Home screen: dimmed Codex mark + prompt + suggestion cards centered in the
// middle area; the composer is anchored at the bottom (reference layout).
// ---------------------------------------------------------------------------
// Match a cwd to a known project's display name (longest rootPath wins).
// Returns null outside every project — the reference home then drops the
// location from the heading entirely ("我们该构建什么？").
function matchProjectName(gs, cwd) {
  const norm = (p) => (p || "").replace(/\\/g, "/");
  const dir = norm(cwd);
  let best = null;
  for (const p of Object.values(gs?.["local-projects"] || {})) {
    for (const rp of p.rootPaths || []) {
      const r = norm(rp);
      if (r && (dir === r || dir.startsWith(r + "/")) && (!best || r.length > best.len)) {
        best = { name: p.name, len: r.length };
      }
    }
  }
  return best?.name || null;
}

function Home() {
  const t = useT();
  const cwd = useStore((s) => s.cwd);
  const gs = useStore((s) => s.gs);
  const project = matchProjectName(gs, cwd);
  const [hasGit, setHasGit] = useState(false);
  useEffect(() => {
    let live = true;
    setHasGit(false);
    if (!cwd) return undefined;
    api.rpc("command/exec", { command: ["git", "rev-parse", "--is-inside-work-tree"], cwd, timeoutMs: 8000 })
      .then((r) => { if (live) setHasGit(String(r?.stdout ?? "").trim() === "true"); })
      .catch(() => {});
    return () => { live = false; };
  }, [cwd]);
  // reference rules: a matched project always puts its name in the heading;
  // git projects say "build in", anything else "work on"
  const projectMarker = "\u0000project\u0000";
  const localizedTitle = !project
    ? t("What should we build?")
    : t(
      hasGit
        ? "What should we build in {project}?"
        : "What should we work on in {project}?",
      { project: projectMarker },
    );
  const [titleBeforeProject, titleAfterProject = ""] = localizedTitle.split(projectMarker);
  const title = !project ? localizedTitle : (
    <>
      {titleBeforeProject}
      <span className="inline-block max-w-full break-words whitespace-normal underline decoration-(--fg-tertiary) decoration-dotted decoration-[0.0625rem] underline-offset-4">
        {project}
      </span>
      {titleAfterProject}
    </>
  );
  return (
    <div className="relative flex min-h-0 w-full flex-1 flex-col overflow-y-auto">
      <div className="flex min-h-0 w-full flex-1 flex-col pt-6">
        <div className="flex min-h-fit grow basis-0 items-end justify-center pb-24">
          <div className="relative mx-auto flex w-full min-w-0 justify-center px-5">
            <div className="flex min-h-28 w-full items-end justify-center">
              <div className="flex w-full flex-col items-center gap-6">
                <CodexMark size={56} className="text-(--fg) opacity-[0.24]" />
                <div className="flex max-w-full min-w-0 items-end justify-center whitespace-pre-wrap text-center text-[1.75rem] leading-[2.1rem] font-normal select-none">
                  <span className="inline-block max-w-full">{title}</span>
                </div>
              </div>
            </div>
            <div
              className="absolute inset-x-[1.8125rem] top-full mt-8 min-w-0"
              style={{ containerType: "inline-size" }}
            >
              <HomeSuggestions />
            </div>
          </div>
        </div>
        <div className="flex min-h-fit min-w-0 shrink-0 grow basis-0 flex-col justify-end">
          <div className="mx-auto w-full max-w-[48rem] px-4 pb-4">
            <Composer centered />
          </div>
        </div>
      </div>
    </div>
  );
}

function HomeSuggestions() {
  const show = useStore((s) => s.ui.suggestedPrompts !== false);
  return show ? <SuggestionCards /> : null;
}

// Starter suggestions, like the reference home screen. Clicking one seeds
// the composer with a matching prompt.
function SuggestionCards() {
  const t = useT();
  const sendMessage = useStore((s) => s.sendMessage);
  const cards = [
    { icon: <IconTelescope />, color: "#0169cc", text: "Explore and understand code", prompt: "Explore this repository and explain how it works: architecture, key modules, and entry points." },
    { icon: <IconHammer />, color: "#b06dff", text: "Build a new feature, app, or tool", prompt: "Help me build something new in this project. Ask what I want to make, then plan and implement it." },
    { icon: <IconReviewCheck />, color: "#40c977", text: "Review code and suggest changes", prompt: "Review the recent changes and the most important files in this project. Suggest concrete improvements." },
    { icon: <IconBug />, color: "#fb6a22", text: "Fix issues and failures", prompt: "Find likely bugs in this project (failing tests, obvious defects, error-prone code) and propose minimal fixes." },
  ];
  return (
    <div className="home-suggestion-grid mt-1 grid gap-3">
      {cards.map((c) => (
        <button
          key={c.text}
          className="flex h-full min-h-[6.5rem] w-full min-w-0 flex-col rounded-[1.25rem] bg-(--surface) px-4 py-3 text-left shadow-[0_0_0_0.5px_var(--border-heavy),0_2px_4px_-1px_rgb(0_0_0/0.1)] outline-none transition-colors hover:bg-(--surface-hover)"
          onClick={() => sendMessage(c.prompt)}
        >
          <span className="flex h-6 w-full items-center justify-between gap-2">
            <span className="flex size-6 shrink-0 items-center justify-start" style={{ color: c.color }}>
              {c.icon}
            </span>
          </span>
          <span className="mt-auto flex min-h-10 w-full flex-col justify-end">
            <span className="text-[0.8125rem] leading-5 font-medium text-(--fg)">{t(c.text)}</span>
          </span>
        </button>
      ))}
    </div>
  );
}

const IconTelescope = () => <LucideIcon name="Telescope" size={18} />;
const IconHammer = () => <LucideIcon name="Hammer" size={18} />;
const IconReviewCheck = () => <LucideIcon name="ListChecks" size={18} />;
const IconBug = () => <LucideIcon name="Bug" size={18} />;
