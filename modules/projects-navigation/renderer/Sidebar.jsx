// Left sidebar: active agent + search toggle, nav rows, client-owned pins,
// project / thread tree, account footer (usage / help / settings),
// and pending-update entry.
import React, { useEffect, useMemo, useRef, useState } from "react";
import { useStore, runtimeConnected, planLabel } from "@app/store.js";
import { cx } from "@app/lib/cx.js";
import { desktopVersion } from "@app/lib/desktopVersion.mjs";
import { cssPixelsToRem } from "@app/lib/cssUnits.js";
import { pollWhileVisible, whileVisible } from "@app/lib/visibility.mjs";
import { persist, stored } from "@modules/preferences/state";
import { useT } from "@app/i18n.jsx";
import { buildSidebarProjects, lastAgent, moveTarget, selectDraftProject, selectProjectCatalog } from "./sidebar-projects.mjs";
import RepositoryDialog from "./RepositoryDialog.jsx";
import { historyRuntime } from "./chat-history.mjs";
import {
  KimiAccountPanel,
  ProviderVersion,
  hasProviderUpdate,
  useProviderUpdates,
  codexRateLimitSections,
  codexRateLimitWindows,
  codexRemainingPercent,
  codexResetDate,
} from "@modules/agent-runtimes";
import { installUpdate, openExternal, toggleQuickChat, showItemInFolder, rpc, logout } from "@app/api.js";
import { Menu, Dialog, Spinner, IconButton } from "@app/components/ui.jsx";
import { EXTERNAL_RUNTIMES, RUNTIMES, hasExternalProvider, runtimeMeta } from "@modules/agent-runtimes";
import {
  IconPlus, IconSearch, IconMore, IconGear, IconArchive, IconPencil, IconArrowUp,
  IconTrash, IconUndo, IconChevronRight, IconFolder,
  IconUsage, IconInvite, IconLogout, IconBranch, IconX, IconGlobe,
  IconHelpCircle, IconNavNewChat, IconNavPullRequests, IconNavSites, IconNavScheduled, IconNavPlugins,
  IconCircleAlert, IconPin, IconPinFilled, IconQuickChat, IconRefresh,
} from "@app/components/icons.jsx";
import {
  formatHomePath,
  showInFileManager,
} from "@modules/host-copy";
import ProjectFavoriteButton from "./ProjectFavoriteButton.jsx";
import { createReorderedIdsPatch } from "./state.js";
import { shouldShowUpdateEntry, updateLabels } from "./update-entry.mjs";
import { codexUsageReminderKey, nextUsageReminder } from "./usage-nudge.mjs";

const NAV_ITEMS = [
  { id: "pull-requests", label: "Pull requests", icon: <IconNavPullRequests size={16} /> },
  { id: "scheduled", label: "Scheduled", icon: <IconNavScheduled size={16} /> },
  { id: "sites", label: "Sites", icon: <IconNavSites size={16} /> },
  { id: "plugins", label: "Plugins", icon: <IconNavPlugins size={16} /> },
];

const HELP_URL = "https://developers.openai.com/codex/";
const SidebarActions = React.createContext(null);
const SIDEBAR_DRAG_TYPE = "application/x-chatgpt-desktop-sidebar";

function pinProject(projectId) {
  useStore.getState().togglePinnedProjectId(projectId);
}

function pinThread(threadId) {
  useStore.getState().togglePinnedThread(threadId);
}

function reorderPins(key, source, target) {
  const state = useStore.getState();
  const patch = createReorderedIdsPatch(state, key, source, target);
  if (patch) state.setPinOrder(key, patch[key]);
}

function readSidebarDrag(event) {
  try {
    return JSON.parse(event.dataTransfer.getData(SIDEBAR_DRAG_TYPE) || "null");
  } catch {
    return null;
  }
}

function hasSidebarDrag(event) {
  return Array.from(event.dataTransfer?.types || []).includes(SIDEBAR_DRAG_TYPE);
}

function writeSidebarDrag(event, payload) {
  event.dataTransfer.effectAllowed = "move";
  event.dataTransfer.setData(SIDEBAR_DRAG_TYPE, JSON.stringify(payload));
}

function reorderProjects(source, target) {
  const state = useStore.getState();
  const projects = selectProjectCatalog(state).visible;
  const from = projects.findIndex((p) => p.id === source);
  const to = projects.findIndex((p) => p.id === target);
  if (from < 0 || to < 0 || from === to) return;
  if (projects[from].pinned !== projects[to].pinned || projects[from].favorite !== projects[to].favorite) return;
  const order = projects.map((p) => p.id);
  order.splice(to, 0, ...order.splice(from, 1));
  state.setProjectOrder(order);
}

function startChat(project) {
  const state = useStore.getState();
  state.newChat();
  state.setCwd(project.path, project.id);
  state.setUi({ navView: "chats" });
}

function moveThreadBefore(source, target) {
  reorderPins("pinnedThreadIds", source, target);
}

// ---------------------------------------------------------------------------
export default function Sidebar() {
  const t = useT();
  const threads = useStore((s) => s.threads);
  const threadsLoading = useStore((s) => s.threadsLoading);
  // External history sources (registry-driven; hook order stable because the
  // registry is a fixed module-level array).
  const external = EXTERNAL_RUNTIMES.map((r) => ({
    meta: r,
    threads: useStore((s) => s[r.stateKeys.threads]),
    loading: useStore((s) => s[r.stateKeys.loading]),
    error: useStore((s) => s[r.stateKeys.error]),
  }));
  const archivedView = useStore((s) => s.archivedView);
  const searchTerm = useStore((s) => s.searchTerm);
  const navView = useStore((s) => s.ui.navView);
  const catalog = useStore(selectProjectCatalog);
  const providers = useStore((s) => s.providers);
  const handoffs = useStore((s) => s.handoffs);
  const pinnedThreadIds = useStore((s) => s.pinnedThreadIds);
  const activeThreadId = useStore((s) => s.activeThreadId);
  const draftProject = useStore(selectDraftProject);
  const edits = useStore((s) => s.sidebarEdits);
  const [searchOpen, setSearchOpen] = useState(false);
  const [action, setAction] = useState(null);
  const [expand, setExpand] = useState({});
  const searching = !!searchTerm.trim();
  const model = useMemo(() => buildSidebarProjects(
    catalog, archivedView ? [threads] : [threads, ...external.map((r) => r.threads)],
    edits, archivedView ? [] : pinnedThreadIds, searchTerm, archivedView, providers, handoffs,
  ), [catalog, threads, edits, pinnedThreadIds, archivedView, searchTerm, providers, handoffs, ...external.map((r) => r.threads)]);
  const { pinned, pinnedThreads, projects } = model;
  const showPinned = pinned.length > 0 || pinnedThreads.length > 0;
  const loading = threadsLoading || (!archivedView && external.some((r) => r.loading));
  const draftProjectId = !archivedView && !activeThreadId && navView === "chats" ? draftProject?.id : null;
  const current = activeThreadId && !pinnedThreadIds.includes(activeThreadId)
    ? model.location.get(activeThreadId)?.id : draftProjectId;
  // Keep the group open after an archive clears the active selection.
  useEffect(() => {
    if (current) setExpand((prev) => prev[current] ? prev : { ...prev, [current]: true });
  }, [current, activeThreadId]);
  const renderProject = (p) => {
    const key = searching ? `search:${p.id}` : p.id;
    const open = expand[key] ?? (searching || p.favorite || p.pinned || p.kind === "virtual" || p.id === current);
    return (
      <ProjectSection key={p.id} project={p} open={open} archived={archivedView}
        onToggle={() => setExpand((prev) => ({ ...prev, [key]: !open }))} />
    );
  };

  const closeSearch = () => {
    setSearchOpen(false);
    useStore.getState().setSearchTerm("");
  };

  const onScroll = (e) => {
    const el = e.currentTarget;
    const { threadsCursor: c, threadsLoading: l, loadThreads } = useStore.getState();
    if (c && !l && el.scrollTop + el.clientHeight > el.scrollHeight - 200) {
      loadThreads({ append: true });
    }
  };

  const moveChat = (id, project) => {
    const source = model.location.get(id);
    if (!source || source.id === project.id) return;
    const state = useStore.getState();
    const previous = state.sidebarEdits.moves[id];
    const destination = moveTarget(project);
    state.setSidebarEdit("moves", id, destination);
    setExpand((prev) => ({ ...prev, [project.id]: true }));
    state.toast(t("Moved to {project}", { project: project.kind === "virtual" ? t(project.name) : project.name }), "info", {
      label: "Undo",
      onClick: () => {
        if (useStore.getState().sidebarEdits.moves[id] === destination) state.setSidebarEdit("moves", id, previous);
      },
    });
  };
  const empty = !showPinned && !projects.length;

  return (
    <div className="app-sidebar flex h-full w-full flex-col">
      {/* 2.875rem spacer: the floating global header occupies the top strip */}
      <div className="h-[2.875rem] shrink-0" />
      {/* wordmark row + search (global header sits above the sidebar) */}
      <div className="flex h-[2rem] shrink-0 items-center justify-between pl-4 pr-2">
        <AgentWordmark />
        <IconButton
          icon={<IconSearch />}
          size={16}
          title="Search chats"
          active={searchOpen}
          onClick={() => (searchOpen ? closeSearch() : setSearchOpen(true))}
        />
      </div>

      {/* search field (toggled from the header) */}
      {searchOpen && (
        <div className="shrink-0 px-2 pb-2">
          <div className="flex h-[1.875rem] items-center gap-2 rounded-full border border-(--border-light) bg-(--surface) px-3">
            <IconSearch size={13} className="shrink-0 text-(--fg-tertiary)" />
            <input
              autoFocus
              className="w-full bg-transparent text-[0.8125rem] outline-none placeholder:text-(--fg-faint)"
              placeholder={t("Search chats and history")}
              value={searchTerm}
              onChange={(e) => useStore.getState().setSearchTerm(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Escape") closeSearch(); }}
              onBlur={() => { if (!useStore.getState().searchTerm) setSearchOpen(false); }}
            />
          </div>
        </div>
      )}

      {/* primary nav */}
      <div className="mt-2 flex shrink-0 flex-col gap-[0.0625rem] px-2 pb-1">
        <div className="group/nav relative">
          <NavRow
            icon={<IconNavNewChat size={16} />}
            label="New chat"
            compact
            onClick={() => {
              const s = useStore.getState();
              s.setUi({ navView: "chats" });
              s.newChat();
            }}
          />
          <button
            title={t("Quick chat")}
            className="absolute top-1/2 right-1.5 flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded-md text-(--fg-tertiary) opacity-0 transition-opacity group-hover/nav:opacity-100 hover:bg-(--surface-active) hover:text-(--fg)"
            onClick={(e) => { e.stopPropagation(); toggleQuickChat(); }}
          >
            <IconQuickChat size={14} />
          </button>
        </div>
        {NAV_ITEMS.map((n) => (
          <NavRow
            key={n.id}
            icon={n.icon}
            label={n.label}
            active={navView === n.id}
            onClick={() => useStore.getState().setUi({ navView: n.id })}
          />
        ))}
      </div>

      <SidebarActions.Provider value={{ setAction, moveChat, model, draftProjectId }}>
        <div className="min-h-0 flex-1 overflow-y-auto pb-2" onScroll={onScroll}>
          {showPinned && (
            <>
              <SectionLabel>Pinned</SectionLabel>
              {pinnedThreads.map((row) => (
                <ChatRow key={row.id} thread={row} active={row.id === activeThreadId} />
              ))}
              {pinned.map(renderProject)}
            </>
          )}
          <div className="group/projects flex items-center justify-between pr-4 pt-4 pb-1 pl-4 text-[0.875rem] font-medium text-(--fg-tertiary)">
            {t("Projects")}
            <button type="button" title={t("Refresh history")} disabled={loading}
              className="flex h-5 w-5 items-center justify-center rounded-md opacity-0 group-hover/projects:opacity-100 hover:bg-(--surface-active) focus-visible:opacity-100"
              onClick={() => {
                const state = useStore.getState();
                state.refreshHistory("codex");
                if (!archivedView) external.forEach(({ meta }) => state.refreshHistory(meta.id));
              }}>
              <IconRefresh size={12} />
            </button>
          </div>
          {projects.map(renderProject)}
          {!archivedView && external.map(({ meta, error }) => error && (
            <button key={meta.id} title={error}
              className="mx-2 rounded-lg px-2 py-1.5 text-left text-[0.75rem] text-(--danger) hover:bg-(--surface-hover)"
              onClick={() => useStore.getState().refreshHistory(meta.id)}>
              {t("Could not read {provider} history · Retry", { provider: meta.label })}
            </button>
          ))}
          {empty && !loading && (
            <div className="px-3 pt-8 text-center text-[0.8125rem] text-(--fg-tertiary)">
              {archivedView ? t("No archived chats") : t("No chats")}
            </div>
          )}
          {loading && (
            <div className="flex justify-center py-3 text-(--fg-tertiary)"><Spinner /></div>
          )}
        </div>

        {/* footer */}
        <UsageNudge />
        <Footer archivedView={archivedView} />

        {action && <SidebarDialog action={action} onClose={() => setAction(null)} />}
      </SidebarActions.Provider>
    </div>
  );
}

// ---------------------------------------------------------------------------
function NavRow({ icon, label, active, compact = false, onClick }) {
  const t = useT();
  return (
    <button
      className={cx(
        "flex w-full items-center gap-2 rounded-[0.78125rem] pl-2 text-left text-[0.875rem]",
        compact ? "h-[1.8125rem] pr-1" : "h-[1.875rem] pr-2",
        active ? "agent-accent bg-(--sidebar-row-active) text-(--fg)" : "hover:bg-(--surface-hover)"
      )}
      onClick={onClick}
    >
      <span className="flex h-4 w-4 shrink-0 items-center justify-center">{icon}</span>
      <span className="text-fade-truncate min-w-0 flex-1">{t(label)}</span>
    </button>
  );
}

function SectionLabel({ children }) {
  const t = useT();
  return <div className="px-4 pt-4 pb-1 text-[0.875rem] font-medium text-(--fg-tertiary)">{t(children)}</div>;
}

// ---------------------------------------------------------------------------
// A project row (folder + name + optional remote-host suffix) with its threads.
// Shows at most 5 threads, then a "Show more" row — like the reference app.
// ---------------------------------------------------------------------------
const THREAD_CAP = 5;

function ProjectSection({
  project,
  open,
  onToggle,
  archived,
}) {
  const t = useT();
  const { setAction, moveChat, draftProjectId } = React.useContext(SidebarActions);
  const activeThreadId = useStore((s) => s.activeThreadId);
  const draftHere = project.kind === "local" && draftProjectId === project.id;
  const draftAt = useStore((s) => draftHere ? s.draftAt : null);
  const { pinned } = project;
  const [showAll, setShowAll] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [hoverCard, setHoverCard] = useState(false);
  const hoverTimer = useRef(null);
  const rowRef = useRef(null);
  const wasFavorite = useRef(project.favorite);
  useEffect(() => {
    if (project.favorite && !wasFavorite.current && !open) onToggle();
    wasFavorite.current = project.favorite;
  }, [project.favorite, open, onToggle]);
  const attention = useStore((s) =>
    s.approvals.some((a) => project.threads.some((t) => t.id === a.threadId))
  );

  // Threads sorted by recency; the draft row slots in at its own recency.
  const rows = useMemo(() => {
    if (!open) return [];
    const list = project.threads.map((t) => ({ type: "thread", t, at: t.updatedAt || 0 }));
    if (draftHere) list.push({ type: "draft", at: draftAt || 0 });
    list.sort((a, b) => b.at - a.at);
    return list;
  }, [open, project.threads, draftHere, draftAt]);

  const activeIndex = activeThreadId ? rows.findIndex((row) => row.t?.id === activeThreadId) : -1;
  const visible = showAll ? rows : rows.slice(0, THREAD_CAP);
  if (!showAll && activeIndex >= THREAD_CAP) visible[THREAD_CAP - 1] = rows[activeIndex];
  const hidden = rows.length - visible.length;

  const newChatHere = (e) => {
    e?.stopPropagation();
    startChat(project);
  };

  return (
    <div>
      <div
        ref={rowRef}
        draggable={project.kind !== "virtual"}
        className="group/proj relative mx-2 flex h-[1.875rem] cursor-pointer select-none items-center gap-2 rounded-[0.78125rem] px-2 hover:bg-(--surface-hover)"
        onDragStart={(event) => writeSidebarDrag(event, { type: "project", projectId: project.id })}
        onDragOver={(event) => {
          if (hasSidebarDrag(event)) {
            event.preventDefault();
            event.dataTransfer.dropEffect = "move";
          }
        }}
        onDrop={(event) => {
          const payload = readSidebarDrag(event);
          if (!payload) return;
          event.preventDefault();
          event.stopPropagation();
          if (payload.type === "project") {
            reorderProjects(payload.projectId, project.id);
          } else if (payload.type === "thread") {
            moveChat(payload.threadId, project);
          }
        }}
        onClick={(event) => {
          if (event.currentTarget.contains(event.target)) onToggle();
        }}
        onContextMenu={(event) => {
          if (project.kind === "virtual") return;
          event.preventDefault();
          setMenuOpen(true);
        }}
        onMouseEnter={() => { clearTimeout(hoverTimer.current); hoverTimer.current = setTimeout(() => setHoverCard(true), 550); }}
        onMouseLeave={() => { clearTimeout(hoverTimer.current); setHoverCard(false); }}
      >
        <span className="flex h-4 w-4 shrink-0 items-center justify-center text-(--fg-secondary)">
          <span className="group-hover/proj:hidden">
            <IconFolder size={16} />
          </span>
          <span className="hidden group-hover/proj:block">
            <IconChevronRight
              size={14}
              className={cx("transition-transform duration-100", open && "rotate-90")}
            />
          </span>
        </span>
        <span className="min-w-0 flex-1 truncate text-[0.875rem]">
          {project.kind === "virtual" ? t(project.name) : project.name}
          {project.hostName && (
            <span className="ml-2 text-(--fg-tertiary)">{project.hostName}</span>
          )}
        </span>
        {project.rootPaths.length > 1 && (
          <span className="shrink-0 text-xs text-(--fg-tertiary) group-hover/proj:hidden">
            {t("{count} repositories", { count: project.rootPaths.length })}
          </span>
        )}
        {attention && (
          <IconCircleAlert size={14} className="shrink-0 text-(--danger)" />
        )}
        {project.kind !== "virtual" && <ProjectFavoriteButton project={project} />}
        {project.kind !== "remote" && project.kind !== "virtual" && !!project.path && (
          <button
            className="hidden h-5 w-5 shrink-0 items-center justify-center rounded text-(--fg-tertiary) hover:bg-(--surface-active) hover:text-(--fg) group-hover/proj:flex"
            title={t("Start new chat in {project}", { project: project.name })}
            onClick={newChatHere}
          >
            <IconPlus size={14} />
          </button>
        )}
        {project.kind !== "virtual" && <button
          type="button"
          className="sidebar-row-menu flex h-5 w-5 shrink-0 items-center justify-center rounded text-(--fg-tertiary) hover:bg-(--surface-active) hover:text-(--fg)"
          aria-label={t("Project actions")}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          title={t("Project actions")}
          onClick={(e) => { e.stopPropagation(); setMenuOpen(true); }}
        >
          <IconMore size={14} />
        </button>}
        {menuOpen && <Menu
          open
          anchor={() => rowRef.current?.getBoundingClientRect()}
          onClose={() => setMenuOpen(false)}
          align="end"
          items={[
            ...(project.kind !== "remote" && project.kind !== "virtual" && project.path
              ? [{ id: "new", label: t("New chat in {project}", { project: project.name }), icon: <IconPlus size={14} />, onSelect: () => newChatHere() }]
              : []),
            {
              id: "pin",
              label: pinned ? "Unpin project" : "Pin project",
              icon: <IconPin size={14} />,
              onSelect: () => pinProject(project.id),
            },
            ...(project.kind === "local" && project.path && !project.standalone
              ? [{ id: "repositories", label: "Manage repositories", icon: <IconBranch size={14} />,
                onSelect: () => setAction({ type: "repositories", project }) }] : []),
            { id: "rename", label: "Rename project", icon: <IconPencil size={14} />,
              onSelect: () => setAction({ type: "rename", project }) },
            ...(project.path && project.kind !== "remote"
              ? [{ id: "explorer", label: showInFileManager, icon: <IconFolder size={14} />, onSelect: () => showItemInFolder(project.path) }]
              : []),
            { sep: true },
            { id: "remove", label: "Remove project from sidebar", icon: <IconTrash size={14} />, danger: true,
              onSelect: () => setAction({ type: "remove", project }) },
          ]}
        />}
        {hoverCard && !menuOpen && (
          <div
            className="pointer-events-none fixed z-50 w-60 rounded-xl border border-(--border) bg-(--dropdown-bg) px-3 py-2.5"
            style={{
              left: cssPixelsToRem(Math.round((rowRef.current?.getBoundingClientRect().right ?? 0) - 8)),
              top: cssPixelsToRem(Math.round((rowRef.current?.getBoundingClientRect().top ?? 0) - 6)),
              boxShadow: "var(--shadow-menu)",
            }}
          >
            <div className="min-w-0 truncate text-[0.875rem] font-medium">{project.name}</div>
            <div className="mt-0.5 text-xs text-(--fg-tertiary)">
              {t(project.threads.length === 1 ? "{count} thread" : "{count} threads", { count: project.threads.length })}
            </div>
            {(project.rootPaths.length ? project.rootPaths : [project.path]).map((path) => (
              <div key={path} className="mt-1 flex items-center gap-1.5 text-xs text-(--fg-secondary)">
                <IconFolder size={12} className="shrink-0 text-(--fg-tertiary)" />
                <span className="min-w-0 truncate">{displayPath(path)}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      {open && (
        <>
          {rows.length === 0 ? (
            <div className="mx-2 flex h-[1.875rem] items-center pl-8 pr-2 text-[0.8125rem] text-(--fg-faint)">
              {t("No chats")}
            </div>
          ) : (
            <>
              {visible.map((row) =>
                row.type === "draft" ? (
                  <DraftRow key="draft" />
                ) : (
                  <ChatRow
                    key={row.t.id}
                    thread={row.t}
                    active={row.t.id === activeThreadId}
                    archived={archived}
                  />
                )
              )}
              {hidden > 0 && (
                <button
                  className="mx-2 flex h-[1.875rem] w-[calc(100%-1rem)] items-center pl-8 pr-2 text-left text-[0.8125rem] text-(--fg-tertiary) hover:text-(--fg)"
                  onClick={() => setShowAll(true)}
                >
                  {t("Show more")}
                </button>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}

// The in-project "New chat" draft row (active when the draft view is open).
function DraftRow() {
  const t = useT();
  return (
    <div className="agent-accent mx-2 flex h-[1.875rem] cursor-pointer items-center gap-2 rounded-[0.78125rem] bg-(--sidebar-row-active) pl-8 pr-1 text-(--fg)">
      <span className="min-w-0 flex-1 truncate text-[0.875rem]">{t("New chat")}</span>
    </div>
  );
}

function AgentWordmark() {
  const runtime = useStore((s) => s.runtime);
  const active = runtimeMeta(runtime) ?? runtimeMeta("codex");
  return (
    <div className="agent-mark grid min-w-0 font-openai-sans text-[1.0625rem] leading-6 font-semibold select-none" aria-live="polite" aria-atomic="true">
      {RUNTIMES.map(({ id, label }) => (
        <span key={id} className="truncate" aria-hidden={id !== active.id}>{label}</span>
      ))}
    </div>
  );
}

function ChatRow({ thread, active, archived = false }) {
  const runtime = historyRuntime(thread.id);
  const agent = runtimeMeta(useStore((s) => lastAgent(thread.id, s.handoffs)));
  const { setAction } = React.useContext(SidebarActions);
  const external = runtime !== "codex";
  const needsInput = useStore((s) => s.approvals.some((a) => a.threadId === thread.id));
  const t = useT();
  const pinned = useStore((s) => s.pinnedThreadIds.includes(thread.id));
  const [menuOpen, setMenuOpen] = useState(false);
  const [hoverCard, setHoverCard] = useState(false);
  const hoverTimer = useRef(null);
  const running = thread.status?.type === "active";
  const title = thread.name || firstLine(thread.preview) || (external
    ? t("{provider} session", { provider: runtimeMeta(runtime).label }) : t("New chat"));
  const age = external && shortAge(thread.updatedAt || thread.createdAt);
  const copy = (value, label) => {
    if (!value) return;
    navigator.clipboard.writeText(value);
    useStore.getState().toast(`${label} copied to clipboard`);
  };

  const open = (event) => {
    if (event.currentTarget.contains(event.target)) useStore.getState().openThread(thread.id);
  };
  const menuItems = menuOpen && [
    { id: "rename", label: "Rename chat", icon: <IconPencil size={14} />,
      onSelect: () => setAction({ type: "rename", thread, title }) },
    {
      id: "pin",
      label: pinned ? "Unpin chat" : "Pin chat",
      icon: <IconPin size={14} />,
      onSelect: () => pinThread(thread.id),
    },
    { id: "move", label: "Move to project", icon: <IconFolder size={14} />,
      onSelect: () => setAction({ type: "move", thread, title }) },
    ...(external ? [
      { sep: true },
      { id: "show-transcript", label: showInFileManager, disabled: !thread.path,
        onSelect: () => thread.path && showItemInFolder(thread.path) },
      { id: "copy-id", label: "Copy session ID", disabled: !thread.sessionId,
        onSelect: () => copy(thread.sessionId, "Session ID") },
      { id: "copy-cwd", label: "Copy working directory", disabled: !thread.cwd,
        onSelect: () => copy(thread.cwd, "Working directory") },
    ] : []),
    { sep: true },
    archived
      ? { id: "unarchive", label: "Unarchive chat", icon: <IconUndo size={14} />, onSelect: () => useStore.getState().unarchiveThread(thread.id) }
      : { id: "archive", label: "Archive chat", icon: <IconArchive size={14} />, onSelect: () => useStore.getState().archiveThread(thread.id) },
    { id: "remove", label: "Remove from this app", icon: <IconTrash size={14} />, danger: true, onSelect: () => useStore.getState().requestChatRemoval(thread) },
  ];

  const rowRef = useRef(null);
  useEffect(() => {
    if (active) rowRef.current?.scrollIntoView({ block: "nearest" });
  }, [active]);
  return (
    <div
      ref={rowRef}
      title={external ? [title, thread.cwd].filter(Boolean).join("\n") : undefined}
      draggable
      className={cx(
        "group/thr relative mx-2 flex h-[1.875rem] cursor-pointer items-center gap-2 rounded-[0.78125rem] pl-8 pr-1",
        active ? "agent-accent bg-(--sidebar-row-active) text-(--fg)" : "hover:bg-(--surface-hover)"
      )}
      onDragStart={(event) => writeSidebarDrag(event, { type: "thread", threadId: thread.id })}
      onDragOver={(event) => {
        if (pinned && hasSidebarDrag(event)) {
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
        }
      }}
      onDrop={(event) => {
        const payload = readSidebarDrag(event);
        if (!pinned || payload?.type !== "thread") return;
        event.preventDefault();
        event.stopPropagation();
        moveThreadBefore(payload.threadId, thread.id);
      }}
      onClick={open}
      onContextMenu={(e) => { e.preventDefault(); setMenuOpen(true); }}
      onMouseEnter={external ? undefined : () => {
        clearTimeout(hoverTimer.current);
        hoverTimer.current = setTimeout(() => setHoverCard(true), 550);
      }}
      onMouseLeave={external ? undefined : () => { clearTimeout(hoverTimer.current); setHoverCard(false); }}
    >
      <span className="flex h-4 w-4 shrink-0 items-center justify-center text-(--fg-secondary)" title={agent.label} role="img" aria-label={agent.label}>
        {agent.icon(14)}
      </span>
      <span className="min-w-0 flex-1 truncate text-[0.875rem] leading-5">{title}</span>
      {pinned && <IconPinFilled size={12} className="shrink-0 text-(--fg-tertiary) group-hover/thr:hidden" />}
      {needsInput && <IconCircleAlert size={13} className="shrink-0 text-(--danger)" />}
      {running && (active
        ? <Spinner size={12} className="shrink-0 text-(--fg-tertiary)" />
        : <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-(--accent)" />
      )}
      {age && <span className="shrink-0 text-[0.625rem] text-(--fg-faint) group-hover/thr:hidden">{age}</span>}
      <span className="hidden shrink-0 items-center gap-0.5 group-hover/thr:flex">
        <button
          className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-(--fg-tertiary) hover:bg-(--surface-active) hover:text-(--fg)"
          title={t(pinned ? "Unpin chat" : "Pin chat")}
          onClick={(e) => { e.stopPropagation(); pinThread(thread.id); }}
        >
          {pinned ? <IconPinFilled size={13} /> : <IconPin size={13} />}
        </button>
        <button
          className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-(--fg-tertiary) hover:bg-(--surface-active) hover:text-(--fg)"
          title={t(archived ? "Unarchive chat" : "Archive chat")}
          onClick={(e) => { e.stopPropagation(); archived ? useStore.getState().unarchiveThread(thread.id) : useStore.getState().archiveThread(thread.id); }}
        >
          <IconArchive size={13} />
        </button>
      </span>
      <button
        type="button"
        className="sidebar-row-menu flex h-5 w-5 shrink-0 items-center justify-center rounded text-(--fg-tertiary) hover:bg-(--surface-active) hover:text-(--fg)"
        title={t("Chat actions")}
        aria-label={t("Chat actions")}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        onClick={(event) => { event.stopPropagation(); setMenuOpen(true); }}
      >
        <IconMore size={14} />
      </button>
      {menuOpen && <Menu
        open
        anchor={() => rowRef.current?.getBoundingClientRect()}
        items={menuItems}
        onClose={() => setMenuOpen(false)}
        align="end"
      />}
      {!external && hoverCard && !menuOpen && <ThreadHoverCard thread={thread} title={title} anchor={rowRef} />}
    </div>
  );
}

// Floating card shown when hovering a thread row (reference: title + age on
// the first row, then project and repo rows).
function ThreadHoverCard({ thread, title, anchor }) {
  const group = React.useContext(SidebarActions).model.location.get(thread.id);
  const project = group?.kind === "virtual" ? null : group?.name;
  const repo = (() => {
    const origin = thread.gitInfo?.originUrl || "";
    if (origin) return origin.replace(/\.git$/, "").split("/").pop();
    return thread.gitInfo?.branch || null;
  })();
  const age = shortAge(thread.updatedAt || thread.createdAt);
  const r = anchor.current?.getBoundingClientRect();
  if (!r) return null;
  return (
    <div
      className="pointer-events-none fixed z-50 w-56 rounded-xl border border-(--border) bg-(--dropdown-bg) px-3 py-2.5"
      style={{
        left: cssPixelsToRem(Math.round(r.right - 8)),
        top: cssPixelsToRem(Math.round(r.top - 6)),
        boxShadow: "var(--shadow-menu)",
      }}
    >
      <div className="flex items-baseline justify-between gap-2">
        <span className="min-w-0 truncate text-[0.8125rem] font-medium">{title}</span>
        {age && <span className="shrink-0 text-xs text-(--fg-tertiary)">{age}</span>}
      </div>
      {project && (
        <div className="mt-1.5 flex items-center gap-2 text-xs text-(--fg-secondary)">
          <IconFolder size={12} className="shrink-0 text-(--fg-tertiary)" />
          <span className="min-w-0 truncate">{project}</span>
        </div>
      )}
      {repo && (
        <div className="mt-1 flex items-center gap-2 text-xs text-(--fg-secondary)">
          <IconBranch size={12} className="shrink-0 text-(--fg-tertiary)" />
          <span className="min-w-0 truncate">{repo}</span>
        </div>
      )}
    </div>
  );
}

// "15m" / "3h" / "2d" / "Jul 3" — relative age like the reference hover card.
function shortAge(ts) {
  if (!ts) return null;
  const ms = ts > 1e12 ? ts : ts * 1000;
  const diff = Math.max(0, Date.now() - ms);
  if (diff < 90e3) return "1m";
  if (diff < 3600e3) return `${Math.round(diff / 60e3)}m`;
  if (diff < 86400e3) return `${Math.round(diff / 3600e3)}h`;
  if (diff < 7 * 86400e3) return `${Math.round(diff / 86400e3)}d`;
  return new Date(ms).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

// ---------------------------------------------------------------------------
// Only the active Codex account owns this reminder. Changing agents or accounts
// unmounts the reader, so late results cannot appear under another identity.
function UsageNudge() {
  const owner = useStore((s) => !s.ui.settingsOpen && s.runtime === "codex" && runtimeConnected(s, "codex")
    ? s.account?.id || s.account?.email || s.account?.type || "local"
    : null);
  return owner ? <CodexUsageNudge key={owner} owner={owner} /> : null;
}

function watchCodexUsage(key, setNotice) {
  let live = true;
  let lastWindow;
  let limitId = "codex";
  let previous = stored(key, null);
  function apply(snapshot) {
    const update = snapshot?.primary;
    if (update?.usedPercent == null || (snapshot.limitId && snapshot.limitId !== limitId)) return;
    // Push notifications may omit the reset time and window duration.
    const primary = {
      ...update,
      resetsAt: update.resetsAt ?? lastWindow?.resetsAt,
      windowDurationMins: update.windowDurationMins ?? lastWindow?.windowDurationMins,
    };
    lastWindow = primary;
    const remaining = codexRemainingPercent(primary);
    const next = nextUsageReminder(remaining, primary.resetsAt, previous);
    if (next) {
      previous = next;
      persist(key, next);
      setNotice({ primary, remaining, threshold: next.threshold });
    } else {
      setNotice((current) => current && remaining <= current.threshold
        ? { ...current, primary, remaining } : null);
    }
  }

  const unsubscribe = useStore.getState().onCodexRateLimits(apply);
  rpc("account/rateLimits/read", {}).then(({ rateLimits }) => {
    // A live update wins over the initial read if it arrived first.
    if (!live || lastWindow) return;
    limitId = rateLimits?.limitId || "codex";
    apply(rateLimits);
  }).catch(() => {});
  return () => {
    live = false;
    unsubscribe();
    setNotice(null);
  };
}

function CodexUsageNudge({ owner }) {
  const t = useT();
  const [notice, setNotice] = useState(null);
  useEffect(() => {
    let disposed = false;
    let stop;
    codexUsageReminderKey(owner).then((key) => {
      if (!disposed) stop = whileVisible(() => watchCodexUsage(key, setNotice));
    });
    return () => { disposed = true; stop?.(); };
  }, [owner]);

  const threshold = notice?.threshold;
  useEffect(() => {
    if (!threshold) return;
    const timer = setTimeout(() => setNotice(null), 10000);
    return () => clearTimeout(timer);
  }, [threshold]);

  if (!notice) return null;
  const { primary, remaining } = notice;
  const weekly = (primary.windowDurationMins || 0) >= 7 * 24 * 60 - 1;
  const resetStr = codexResetDate(primary.resetsAt, true);

  return (
    <div data-agent-surface="" className="mx-2 mb-2 rounded-xl border border-(--border-light) bg-(--surface) p-3">
      <div className="flex items-start justify-between gap-2">
        <span className="text-[0.8125rem] font-medium">{t("Codex · {percent}% left", { percent: remaining })}</span>
        <button
          className="flex h-4 w-4 shrink-0 items-center justify-center text-(--fg-tertiary) hover:text-(--fg)"
          title={t("Dismiss")}
          onClick={() => setNotice(null)}
        >
          <IconX size={12} />
        </button>
      </div>
      <div className="mt-1 text-xs leading-relaxed text-(--fg-tertiary)">
        {weekly ? t("Resets every week") : t("Resets periodically")}
        {resetStr && t(" · Next reset is on {date}", { date: resetStr })}
      </div>
      <div className="mt-2.5 h-1 overflow-hidden rounded-full bg-(--surface-active)">
        <div className="h-full rounded-full bg-(--fg)" style={{ width: `${Math.max(2, remaining)}%` }} />
      </div>
      <button
        className="mt-3 h-8 w-full rounded-full bg-(--fg) text-[0.8125rem] font-medium text-(--surface) hover:opacity-90"
        onClick={() => openExternal("https://chatgpt.com/pricing")}
      >
        {t("Add credits")}
      </button>
    </div>
  );
}

// ---------------------------------------------------------------------------
function Footer() {
  const t = useT();
  const account = useStore((s) => s.account);
  const profile = useStore((s) => s.profile);
  const archivedView = useStore((s) => s.archivedView);
  const updateStatus = useStore((s) => s.updateStatus);
  const email = account?.email || "";
  const displayName = profile?.name || (email ? email.split("@")[0] : t("Not signed in"));
  const [menuOpen, setMenuOpen] = useState(false);
  const [providerOpen, setProviderOpen] = useState(false);
  const { rows, updates } = useProviderUpdates();
  const labels = updateLabels(updateStatus, updates, t("Desktop app"));
  const updateHint = t("Updates for {agents}", { agents: labels.join(", ") });
  const openProviders = () => setProviderOpen(true);
  const openUpdates = () => useStore.getState().setUi({ updatesOpen: true });
  const updateCount = labels.length === 1 ? t("1 update") : t("{count} updates", { count: labels.length });
  const profileRef = useRef(null);
  const showUpdate = !updateStatus?.manualDownload && shouldShowUpdateEntry(updateStatus);
  const updateTitle =
    updateStatus?.status === "downloaded"
      ? t("Restart to update")
      : updateStatus?.status === "downloading"
        ? t("Downloading update — {percent}%", { percent: updateStatus.percent ?? 0 })
        : t("Version {version} found, downloading…", { version: desktopVersion(updateStatus?.version) || "" });
  const handleUpdate = () => {
    if (updateStatus?.status === "downloaded") {
      installUpdate();
      return;
    }
    useStore.getState().setUi({
      settingsOpen: true,
      settingsSection: "general",
    });
  };

  return (
    <div className="sidebar-footer shrink-0 border-t border-(--border-light) px-2">
      <div className="flex h-[2.875rem] items-center gap-2">
        {/* profile menu (avatar + name), like the reference footer */}
        <button
          ref={profileRef}
          className="flex min-w-0 flex-1 items-center gap-2 rounded-lg px-1.5 py-1 text-left hover:bg-(--surface-hover)"
          title={t("Open profile menu")}
          onClick={() => setMenuOpen(true)}
        >
          <span className="relative shrink-0">
            {profile?.photo ? (
              <img src={profile.photo} alt="" className="h-5 w-5 shrink-0 rounded-full object-cover" />
            ) : (
              <span className="agent-accent flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-(--accent-soft) text-[0.625rem] font-semibold text-(--accent)">
                {(displayName || "?")[0].toUpperCase()}
              </span>
            )}
            {labels.length > 0 && <span className="agent-accent absolute -right-0.5 -top-0.5 size-2 rounded-full bg-(--accent) ring-1 ring-(--surface)" />}
          </span>
          <span className="min-w-0 flex-1 truncate text-[0.875rem] text-(--fg)">{displayName}</span>
        </button>
        {labels.length > 0 && (
          <button
            className="agent-accent app-no-drag flex h-6 shrink-0 items-center gap-0.5 rounded-full bg-(--accent-soft) px-1.5 text-[0.6875rem] font-medium text-(--accent) hover:brightness-95"
            onClick={updateStatus?.manualDownload ? openUpdates : openProviders} title={updateHint} aria-label={updateHint}
          >
            <IconArrowUp size={12} />
            <span>{showUpdate ? labels.length : updateCount}</span>
          </button>
        )}
        {showUpdate && (
          <button
            className="app-no-drag flex h-7 shrink-0 items-center rounded-lg px-2 text-[0.75rem] font-medium text-(--accent) hover:bg-(--accent-soft)"
            title={updateTitle}
            aria-label={updateTitle}
            onClick={handleUpdate}
          >
            {t("Updates")}
          </button>
        )}
        <IconButton
          icon={<IconHelpCircle />}
          size={18}
          title="Help"
          onClick={() => openExternal(HELP_URL)}
        />
      </div>
      <Menu
        open={menuOpen}
        anchor={() => profileRef.current?.getBoundingClientRect()}
        onClose={() => setMenuOpen(false)}
        width={220}
        items={[
          { id: "usage", label: "Codex usage remaining", icon: <IconUsage size={14} />, onSelect: () => useStore.getState().setUi({ settingsOpen: true, settingsSection: "usage" }) },
          ...(updateStatus?.manualDownload ? [{
            id: "updates", label: "Updates", icon: <IconRefresh size={14} />, onSelect: openUpdates,
            hint: labels.length > 0 && <span className="text-(--accent)" title={updateHint}>{updateCount}</span>,
          }] : []),
          { id: "provider", label: "Provider", icon: <IconGlobe size={14} />, onSelect: openProviders,
            hint: !updateStatus?.manualDownload && updates.length > 0 && (
              <span className="flex items-center gap-1 text-(--accent)" title={updateHint} aria-label={updateHint}>
                <IconArrowUp size={13} />
                {updates.map((m) => <span key={m.id} title={t("Updates for {agents}", { agents: m.label })}>{m.icon(14)}</span>)}
              </span>
            ) },
          { sep: true },
          { id: "settings", label: "Settings", hint: "Ctrl+,", icon: <IconGear size={14} />, onSelect: () => useStore.getState().setUi({ settingsOpen: true }) },
          { id: "logout", label: "Log out", icon: <IconLogout size={14} />, onSelect: () => logout() },
        ]}
      />
      {providerOpen && <ProviderDialog rows={rows} initialTab={updates[0]?.id} onClose={() => setProviderOpen(false)} />}
    </div>
  );
}

// Provider popup: one tab per vendor. Account-capable runtimes show their
// profile and usage; credential-only runtimes keep a compact status card.
function ProviderDialog({ rows, initialTab, onClose }) {
  const t = useT();
  const account = useStore((s) => s.account);
  const externalAuth = useStore((s) => s.externalAuth);
  const requiresOpenaiAuth = useStore((s) => s.requiresOpenaiAuth);
  const providers = useStore((s) => s.providers);
  const enabled = RUNTIMES.filter(({ id }) => providers[id] === "enabled");
  const [selected, setTab] = useState(initialTab);
  const tab = enabled.find(({ id }) => id === selected)?.id || enabled[0]?.id;

  // External logins finish in a separate console window; poll while open.
  useEffect(() => {
    if (!hasExternalProvider(providers)) return;
    return pollWhileVisible(() => useStore.getState().refreshExternalAuth(), 4000);
  }, [providers]);

  if (!tab) return null;
  const authState = { account, externalAuth, requiresOpenaiAuth, providers };
  const meta = runtimeMeta(tab);
  const connected = runtimeConnected(authState, tab);

  return (
    <Dialog open title="Providers" onClose={onClose} width={enabled.length > 3 ? 524 : 420}>
      {/* vendor tabs, with a connection dot on each */}
      <div className="mb-4 flex gap-1 rounded-xl border border-(--border-light) bg-(--surface-under) p-1">
        {enabled.map((m) => (
          <button
            key={m.id}
            title={hasProviderUpdate(rows[m.id]) ? t("Updates for {agents}", { agents: m.label }) : m.label}
            className={cx(
              "flex h-8 min-w-0 flex-1 items-center justify-center gap-1 rounded-lg text-[0.75rem] transition-colors",
              tab === m.id ? "bg-(--surface) font-medium shadow-sm" : "text-(--fg-tertiary) hover:text-(--fg)",
            )}
            onClick={() => setTab(m.id)}
          >
            {m.icon(14)}
            <span className="truncate">{m.label}</span>
            {hasProviderUpdate(rows[m.id]) && (
              <span className="shrink-0 text-(--accent)" aria-label={t("Update available")}><IconArrowUp size={13} /></span>
            )}
            <span className={cx(
              "h-1.5 w-1.5 shrink-0 rounded-full",
              runtimeConnected(authState, m.id) ? "bg-(--success)" : "bg-(--fg-faint)",
            )} />
          </button>
        ))}
      </div>
      {connected
        ? <ProviderAccount key={tab} runtime={tab} meta={meta} />
        : <ProviderLogin runtime={tab} meta={meta} />}
      {tab !== "antigravity" && <ProviderVersion agent={tab} rows={rows} />}
    </Dialog>
  );
}

// Centered login prompt for a vendor that is not connected.
function ProviderLogin({ runtime, meta }) {
  const t = useT();
  const loginStatus = useStore((s) => s.loginStatus);
  const codex = runtime === "codex";
  const waiting = codex && (loginStatus === "starting" || loginStatus === "waiting" || loginStatus === "completing");
  return (
    <div className="flex flex-col items-center gap-3 py-8">
      <span className="flex h-12 w-12 items-center justify-center rounded-2xl border border-(--border-light) bg-(--surface-under)">
        {meta?.icon(24)}
      </span>
      <div className="text-[0.75rem] text-(--fg-tertiary)">
        {t("Not signed in to {provider}", { provider: meta?.label })}
      </div>
      <button
        className="rounded-full bg-(--fg) px-4 py-1.5 text-[0.8125rem] font-medium text-(--surface) disabled:opacity-60"
        disabled={waiting}
        onClick={() => {
          if (codex) useStore.getState().startChatgptLogin();
          else useStore.getState().startExternalLogin(runtime);
        }}
      >
        {waiting ? t("Signing in…") : t("Log in")}
      </button>
    </div>
  );
}

function ProviderAccount({ runtime, meta }) {
  const t = useT();
  const account = useStore((s) => s.account);
  const profile = useStore((s) => s.profile);
  const externalAuth = useStore((s) => s.externalAuth);
  const externalAccount = useStore((s) => s.externalAccounts?.[runtime]);
  const externalAccountLoading = useStore((s) => s.externalAccountLoading?.[runtime]);
  const externalAccountError = useStore((s) => s.externalAccountErrors?.[runtime]);
  const externalProfileLoading = useStore((s) => s.externalProfileLoading?.[runtime]);
  const codex = runtime === "codex";
  const kimi = runtime === "kimi";

  useEffect(() => {
    if (runtime === "antigravity") {
      useStore.getState().refreshExternalAccount(runtime);
    } else if (kimi && !externalAccount) {
      useStore.getState().refreshExternalAccount("kimi");
    }
  }, [runtime]);

  if (kimi) {
    return (
      <KimiAccountPanel
        account={externalAccount}
        credentialLabel={t(externalAuth?.kimi?.detail === "oauth_credentials" ? "OAuth credentials" : "Saved credentials")}
        error={externalAccountError}
        fallbackIcon={meta?.icon(22)}
        loading={externalAccountLoading}
        onProfileConnect={() => useStore.getState().connectExternalProfile("kimi")}
        onProfileDisconnect={() => useStore.getState().disconnectExternalProfile("kimi")}
        onRefresh={(refresh) => useStore.getState().refreshExternalAccount("kimi", { refresh })}
        profileLoading={externalProfileLoading}
      />
    );
  }

  const name = codex ? profile?.name || account?.email || t("Codex account") : meta?.label;
  const accountLine = codex
    ? account?.email || t("Signed in")
    : externalAuth?.[runtime]?.detail === "oauth_token"
      ? t("OAuth token")
      : externalAuth?.[runtime]?.detail || t("Signed in");
  const plan = codex ? planLabel(account?.planType) : null;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-3">
        {codex && profile?.photo ? (
          <img src={profile.photo} alt="" className="h-11 w-11 shrink-0 rounded-full object-cover" />
        ) : (
          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-(--border-light) bg-(--surface-under)">
            {meta?.icon(22)}
          </span>
        )}
        <div className="min-w-0 flex-1">
          <div className="truncate text-[0.875rem] font-medium">{name}</div>
          <div className="truncate text-[0.75rem] text-(--fg-tertiary)">{accountLine}</div>
        </div>
        {plan && <span className="ml-auto shrink-0 text-[0.875rem] font-medium">{plan}</span>}
      </div>
      {codex
        ? <CodexUsage />
        : runtime === "antigravity" && externalAccountLoading
          ? <span className="text-xs text-(--fg-tertiary)">{t("Checking account…")}</span>
          : externalAccount?.groups?.length ? externalAccount.groups.map((group) => (
            <div key={group.name} className="flex flex-col gap-2">
              <div className="text-[0.8125rem] font-medium">{group.name}</div>
              {group.buckets.map((bucket) => (
                <UsageBar key={bucket.id} label={bucket.name} pctLeft={bucket.remaining}
                  reset={bucket.reset && new Date(bucket.reset).toLocaleString()} />
              ))}
            </div>
          )) : <UsageUnavailable label={meta.label} />}
    </div>
  );
}

// Small "x% left" bar for the Provider dialog.
function UsageBar({ label, pctLeft, reset }) {
  const t = useT();
  const pct = Math.max(0, Math.min(100, Math.round(pctLeft)));
  return (
    <div>
      <div className="flex items-baseline justify-between text-[0.75rem]">
        <span>{label}</span>
        <span className="text-(--fg-tertiary)">
          {reset && <>{t("Resets {date} · ", { date: reset })}</>}
          {t("{percent}% left", { percent: pct })}
        </span>
      </div>
      <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-(--surface-active)">
        <div
          className={cx("h-full rounded-full", pct <= 15 ? "bg-(--danger)" : pct <= 40 ? "bg-(--warning)" : "bg-(--success)")}
          style={{ width: `${Math.max(2, pct)}%` }}
        />
      </div>
    </div>
  );
}

function UsageUnavailable({ label }) {
  const t = useT();
  return (
    <div className="rounded-xl border border-(--border-light) bg-(--surface-under) px-3 py-2.5 text-[0.75rem] text-(--fg-tertiary)">
      {t("Usage data is not available for {provider}.", { provider: label })}
    </div>
  );
}

// Codex rate limits via the app-server.
function CodexUsage() {
  const t = useT();
  const [data, setData] = useState(null);
  const [failed, setFailed] = useState(false);
  const [resetMsg, setResetMsg] = useState(null);
  const load = () => {
    setFailed(false);
    return rpc("account/rateLimits/read", {})
      .then((r) => setData(r))
      .catch(() => setFailed(true));
  };
  useEffect(() => {
    load();
  }, []);
  if (failed) return <UsageUnavailable label="Codex" />;
  if (!data) return <div className="flex justify-center py-3 text-(--fg-tertiary)"><Spinner size={14} /></div>;
  const sections = codexRateLimitSections(data)
    .map((section) => ({
      ...section,
      windows: codexRateLimitWindows(section.snapshot),
    }))
    .filter((section) => section.windows.length);
  if (!sections.length) return <UsageUnavailable label="Codex" />;
  const resetSummary = data?.rateLimitResetCredits;
  const resetCount = Number(resetSummary?.availableCount || 0);
  const resets = Array.isArray(resetSummary?.credits) ? resetSummary.credits : [];
  const useReset = (creditId) => {
    setResetMsg(null);
    rpc("account/rateLimitResetCredit/consume", {
      creditId,
      idempotencyKey: globalThis.crypto.randomUUID(),
    })
      .then(() => {
        setResetMsg("Rate limits reset");
        return load();
      })
      .catch((error) => setResetMsg(`Reset failed: ${error.message}`));
  };
  return (
    <div className="flex flex-col gap-3 rounded-xl border border-(--border-light) bg-(--surface-under) px-3 py-2.5">
      {sections.map((section) => (
        <div key={section.id} className="flex flex-col gap-2">
          {sections.length > 1 && (
            <div className="text-[0.6875rem] font-medium text-(--fg-secondary)">{section.name}</div>
          )}
          {section.windows.map(({ id, label, window }) => (
            <UsageBar
              key={id}
              label={label}
              pctLeft={codexRemainingPercent(window)}
              reset={codexResetDate(window.resetsAt)}
            />
          ))}
        </div>
      ))}
      {resetSummary && (
        <div className="flex flex-col gap-2 border-t border-(--border-light) pt-2">
          <div className="flex items-center justify-between text-[0.6875rem] text-(--fg-tertiary)">
            <span>{t("Usage limit resets")}</span>
            <span>{t("{count} available", { count: resetCount })}</span>
          </div>
          {resets.map((credit) => (
            <div key={credit.id} className="flex items-center gap-2">
              <div className="min-w-0 flex-1">
                <div className="truncate text-[0.75rem] text-(--fg-secondary)">
                  {credit.title || t("Full reset")}
                </div>
                <div className="truncate text-[0.6875rem] text-(--fg-tertiary)">
                  {credit.expiresAt
                    ? t("Expires {date}", { date: codexResetDate(credit.expiresAt, true) })
                    : credit.status || t("No expiry reported")}
                </div>
              </div>
              {credit.status === "available" && (
                <button
                  className="shrink-0 rounded-full border border-(--border) px-2.5 py-1 text-[0.6875rem] hover:bg-(--surface-hover)"
                  onClick={() => useReset(credit.id)}
                >
                  {t("Use reset")}
                </button>
              )}
            </div>
          ))}
          {resets.length < resetCount && (
            <div className="text-[0.6875rem] text-(--fg-tertiary)">
              {resetCount - resets.length} reset {resetCount - resets.length === 1 ? "detail is" : "details are"} not available.
            </div>
          )}
          {resetMsg && <div className="text-[0.6875rem] text-(--fg-tertiary)">{resetMsg}</div>}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
function SidebarDialog({ action, onClose }) {
  const t = useT();
  const { model, moveChat } = React.useContext(SidebarActions);
  const { type, thread, project, title } = action;
  const [value, setValue] = useState(type === "rename" ? project?.name || title : "");
  const cancel = (
    <button type="button" className="rounded-lg px-3 py-1.5 text-[0.8125rem] text-(--fg-secondary) hover:bg-(--surface-hover)" onClick={onClose}>
      {t("Cancel")}
    </button>
  );
  if (type === "repositories") {
    const current = model.destinations.find((p) => p.id === project.id);
    return current && <RepositoryDialog project={current} onClose={onClose} />;
  }
  if (type === "rename") {
    const submit = (event) => {
      event.preventDefault();
      const name = value.trim();
      if (!name) return;
      const state = useStore.getState();
      if (project) state.setSidebarEdit("projectNames", project.id, name);
      else state.renameThread(thread.id, name);
      onClose();
    };
    return (
      <Dialog open title={project ? "Rename project" : "Rename chat"} onClose={onClose}>
        <form onSubmit={submit}>
          <div className="mb-1 text-xs text-(--fg-tertiary)">
            {project || historyRuntime(thread.id) !== "codex"
              ? t("Only the name shown in this app will change.") : t("This name will also change in Codex.")}
          </div>
          <input
            autoFocus
            className="mt-2 w-full rounded-lg border border-(--border) bg-(--surface) px-3 py-2 text-[0.8125rem] outline-none focus:border-(--accent)"
            placeholder={t("Add a title…")}
            value={value}
            onFocus={(event) => event.target.select()}
            onChange={(event) => setValue(event.target.value)}
          />
          <div className="mt-4 flex justify-end gap-2">
            {cancel}
            <button type="submit" disabled={!value.trim()} className="rounded-lg bg-(--accent) px-3 py-1.5 text-[0.8125rem] font-medium text-(--accent-fg) hover:opacity-90 disabled:opacity-50">
              {t("Save")}
            </button>
          </div>
        </form>
      </Dialog>
    );
  }
  if (type === "remove") {
    const remove = () => {
      const state = useStore.getState();
      state.setProjectHidden(project, true);
      state.toast("Project removed from sidebar", "info", {
        label: "Undo", onClick: () => state.setProjectHidden(project, false),
      });
      onClose();
    };
    return (
      <Dialog open title="Remove project from sidebar?" onClose={onClose}>
        <div className="mb-2 truncate text-[0.875rem] font-medium">{project.name}</div>
        <div className="text-[0.8125rem] text-(--fg-secondary)">
          {t("Chats will stay under Other chats. Pinned chats stay pinned. Files on disk are kept.")}
        </div>
        <div className="mt-4 flex justify-end gap-2">
          {cancel}
          <button type="button" onClick={remove} className="rounded-lg bg-(--danger) px-3 py-1.5 text-[0.8125rem] font-medium text-white hover:opacity-90">
            {t("Remove")}
          </button>
        </div>
      </Dialog>
    );
  }
  const current = model.location.get(thread.id);
  const query = value.trim().toLowerCase();
  const label = (p) => p.kind === "virtual" ? t(p.name) : p.rootPaths.length > 1
    ? `${p.name} · ${t("{count} repositories", { count: p.rootPaths.length })}` : p.name;
  const filtered = model.destinations.filter((p) => [label(p), p.path, ...p.rootPaths].some((text) => text?.toLowerCase().includes(query)));
  const choose = (p) => {
    moveChat(thread.id, p);
    onClose();
  };
  return (
    <Dialog open title="Move to project" onClose={onClose}>
      <div className="mb-1 truncate text-[0.875rem] font-medium">{title}</div>
      <div className="mb-3 text-xs text-(--fg-secondary)">{t("Moving a chat does not change its working directory.")}</div>
      <input
        autoFocus
        type="search"
        className="mb-2 w-full rounded-lg border border-(--border) bg-(--surface) px-3 py-2 text-[0.8125rem] outline-none focus:border-(--accent)"
        placeholder={t("Search projects")}
        value={value}
        onChange={(event) => setValue(event.target.value)}
      />
      <div className="max-h-[45vh] overflow-y-auto">
        {filtered.map((p) => (
          <button
            type="button"
            key={p.id}
            disabled={p === current}
            onClick={() => choose(p)}
            className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-[0.8125rem] hover:bg-(--surface-hover) disabled:opacity-60"
          >
            <IconFolder size={15} className="shrink-0 text-(--fg-tertiary)" />
            <span className="min-w-0 flex-1">
              <span className="block truncate">{label(p)}</span>
              {p.path && <span className="block truncate text-xs text-(--fg-tertiary)">{displayPath(p.path)}</span>}
            </span>
            {p === current && <span className="text-xs">{t("Current")}</span>}
          </button>
        ))}
        {!filtered.length && <div className="p-3 text-center text-[0.8125rem] text-(--fg-tertiary)">{t("No matching projects")}</div>}
      </div>
      <div className="mt-3 flex justify-end">{cancel}</div>
    </Dialog>
  );
}

function firstLine(s) {
  return (s || "").split("\n")[0].trim();
}

function displayPath(p) {
  const home = useStore.getState().appInfo?.home || "";
  return formatHomePath(p, home);
}
