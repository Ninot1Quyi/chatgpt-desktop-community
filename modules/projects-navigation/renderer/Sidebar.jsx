// Left sidebar: product header + search toggle, nav rows, client-owned pins,
// runtime / project / thread tree, account footer (usage / help / settings),
// and pending-update entry.
import React, { useEffect, useMemo, useRef, useState } from "react";
import { useStore, runtimeConnected, planLabel } from "@app/store.js";
import { cx } from "@app/lib/cx.js";
import { cssPixelsToRem } from "@app/lib/cssUnits.js";
import { pollWhileVisible } from "@app/lib/visibility.mjs";
import { useT } from "@app/i18n.jsx";
import { isPathInside } from "@app/lib/time.js";
import { externalProjectId, normalizeProjectPath } from "@modules/agent-runtimes";
import {
  KimiAccountPanel,
  codexRateLimitSections,
  codexRateLimitWindows,
  codexRemainingPercent,
  codexResetDate,
} from "@modules/agent-runtimes";
import { installUpdate, openExternal, toggleQuickChat, showItemInFolder, rpc, gsPatch, logout } from "@app/api.js";
import { Menu, Dialog, Spinner, IconButton } from "@app/components/ui.jsx";
import { EXTERNAL_RUNTIMES, RUNTIMES, runtimeMeta } from "@modules/agent-runtimes";
import {
  IconPlus, IconSearch, IconMore, IconGear, IconArchive, IconPencil,
  IconTrash, IconUndo, IconChevronDown, IconChevronRight, IconFolder, IconFolderFilled, IconClock,
  IconUsage, IconInvite, IconLogout, IconBranch, IconX, IconGlobe,
  IconHelpCircle, IconNavNewChat, IconNavPullRequests, IconNavSites, IconNavScheduled, IconNavPlugins,
  IconCircleAlert, IconPin, IconPinFilled, IconQuickChat, IconRefresh, IconHeaderChevronDown,
} from "@app/components/icons.jsx";
import {
  formatHomePath,
  showInFileManager,
} from "@modules/host-copy";
import { isSidebarEmpty } from "./sidebar-empty.mjs";
import RuntimeFavoriteButton from "./RuntimeFavoriteButton.jsx";
import {
  createPinnedPatch,
  createProjectOrderPatch,
  createReorderedIdsPatch,
  createThreadProjectAssignmentPatch,
  sidebarRuntimeOrder,
} from "./state.js";
import { shouldShowUpdateEntry } from "./update-entry.mjs";

const NAV_ITEMS = [
  { id: "pull-requests", label: "Pull requests", icon: <IconNavPullRequests size={16} /> },
  { id: "scheduled", label: "Scheduled", icon: <IconNavScheduled size={16} /> },
  { id: "sites", label: "Sites", icon: <IconNavSites size={16} /> },
  { id: "plugins", label: "Plugins", icon: <IconNavPlugins size={16} /> },
];

const HELP_URL = "https://developers.openai.com/codex/";
const SIDEBAR_DRAG_TYPE = "application/x-chatgpt-desktop-sidebar";

function commitGlobalStatePatch(patch, localPatch = {}) {
  if (!patch) return false;
  const state = useStore.getState();
  const nextGs = { ...(state.gs || {}), ...patch };
  useStore.setState({ ...localPatch, gs: nextGs });
  gsPatch(patch).then((ok) => {
    if (!ok) useStore.getState().toast("Could not update sidebar order", "error");
  }).catch((error) => {
    useStore.getState().toast(error?.message || "Could not update sidebar order", "error");
  });
  return true;
}

function pinProject(projectId) {
  const state = useStore.getState();
  const patch = createPinnedPatch(state.gs, "pinned-project-ids", projectId);
  commitGlobalStatePatch(patch, { pinnedProjectIds: patch["pinned-project-ids"] });
}

function pinThread(threadId) {
  const state = useStore.getState();
  const patch = createPinnedPatch(state.gs, "pinned-thread-ids", threadId);
  commitGlobalStatePatch(patch, { pinnedThreadIds: patch["pinned-thread-ids"] });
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

function moveProjectBefore(draggedProjectId, targetProjectId, pinnedTarget) {
  const state = useStore.getState();
  const patch = pinnedTarget
    ? createReorderedIdsPatch(state.gs, "pinned-project-ids", draggedProjectId, targetProjectId)
    : createProjectOrderPatch(state.gs, draggedProjectId, targetProjectId);
  const localPatch = patch?.["pinned-project-ids"]
    ? { pinnedProjectIds: patch["pinned-project-ids"] }
    : {};
  return commitGlobalStatePatch(patch, localPatch);
}

function moveThreadBefore(draggedThreadId, targetThreadId) {
  const state = useStore.getState();
  const patch = createReorderedIdsPatch(state.gs, "pinned-thread-ids", draggedThreadId, targetThreadId);
  return commitGlobalStatePatch(patch, patch ? { pinnedThreadIds: patch["pinned-thread-ids"] } : {});
}

function moveThreadToProject(threadId, project) {
  if (!project || project.kind === "remote" || project.kind === "external") return false;
  const projectId = project.kind === "virtual" ? null : project.id;
  return commitGlobalStatePatch(createThreadProjectAssignmentPatch(useStore.getState().gs, threadId, projectId));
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
    configDir: useStore((s) => s[r.stateKeys.configDir]),
  }));
  const archivedView = useStore((s) => s.archivedView);
  const searchTerm = useStore((s) => s.searchTerm);
  const navView = useStore((s) => s.ui.navView);
  const gs = useStore((s) => s.gs);
  const pinnedThreadIds = useStore((s) => s.pinnedThreadIds);
  const pinnedProjectIds = useStore((s) => s.pinnedProjectIds);
  const runtimeOrder = useStore((s) => s.runtimeOrder);
  const favorites = useStore((s) => s.favoriteRuntimeIds);
  const selectedRuntime = useStore((s) => s.runtime);
  const activeThreadId = useStore((s) => s.activeThreadId);
  const sidebarOrder = useMemo(() => sidebarRuntimeOrder(runtimeOrder, favorites), [runtimeOrder, favorites]);

  const [searchOpen, setSearchOpen] = useState(false);
  const [renaming, setRenaming] = useState(null); // {id, name}
  const [expand, setExpand] = useState({}); // section key -> bool override
  const [browsing, setBrowsing] = useState(undefined);
  const [collapsedFavorites, setCollapsedFavorites] = useState([]);
  const focused = archivedView ? "codex" : selectedRuntime;
  const searching = !!searchTerm.trim();
  const defaultRuntime = !favorites.length || activeThreadId || archivedView ? focused : null;
  const expandedRuntime = browsing === undefined ? defaultRuntime : browsing;
  useEffect(() => {
    setBrowsing(undefined);
  }, [focused, activeThreadId, searching, favorites]);
  useEffect(() => {
    setCollapsedFavorites((ids) => {
      if (!ids.length) return ids;
      return ids.filter((id) => favorites.includes(id) && !(activeThreadId && id === focused));
    });
  }, [favorites, activeThreadId, focused]);

  const model = useMemo(
    () => buildSidebarModel(threads, gs, pinnedProjectIds, pinnedThreadIds, !archivedView),
    [threads, gs, pinnedProjectIds, pinnedThreadIds, archivedView],
  );
  // Per-source filtered threads + project grouping (registry-driven).
  const externalSections = useMemo(
    () => external.map((r) => buildExternalProjects(
      filterThreadsByQuery(r.threads, searchTerm).filter((thread) => !pinnedThreadIds.includes(thread.id)),
      gs,
      r.meta.id,
    ).filter((project) => !pinnedProjectIds.includes(project.id))),
    // deps: one thread-list slot per external source + the other inputs
    [...external.map((r) => r.threads), searchTerm, gs, pinnedThreadIds, pinnedProjectIds],
  );
  const sections = external.map((r, i) => ({ ...r, projects: externalSections[i] }));
  const pinnedExternalProjects = useMemo(
    () => external.flatMap((r) =>
      buildExternalProjects(
        filterThreadsByQuery(r.threads, searchTerm).filter((thread) => !pinnedThreadIds.includes(thread.id)),
        gs,
        r.meta.id,
      )
    ).filter((project) => pinnedProjectIds.includes(project.id)),
    [...external.map((r) => r.threads), gs, searchTerm, pinnedThreadIds, pinnedProjectIds],
  );
  const codexProjects = useMemo(() => {
    const projects = [...model.projects];
    if (model.chats.length) {
      projects.push({
        id: "codex:other-chats",
        kind: "virtual",
        runtime: "codex",
        name: "Other chats",
        path: "",
        rootPaths: [],
        threads: model.chats,
      });
    }
    return projects;
  }, [model.projects, model.chats]);
  const pinnedThreads = useMemo(() => {
    if (archivedView) return [];
    const allThreads = [...threads, ...external.flatMap((r) => filterThreadsByQuery(r.threads, searchTerm))];
    const byId = new Map(allThreads.map((thread) => [thread.id, thread]));
    return pinnedThreadIds.map((id) => byId.get(id)).filter(Boolean);
  }, [threads, ...external.map((r) => r.threads), pinnedThreadIds, archivedView, searchTerm]);
  const showPinned = !archivedView
    && (model.pinned.length > 0 || pinnedExternalProjects.length > 0 || pinnedThreads.length > 0);

  // A chat opened from search or navigation may be inside a collapsed project.
  const currentKey = useMemo(() => {
    if (!activeThreadId) return null;
    const current = (project) => project.threads.some((row) => row.id === activeThreadId);
    const pinned = model.pinned.find(current) || pinnedExternalProjects.find(current);
    if (pinned) return `pin:${pinned.id}`;
    const codex = codexProjects.find(current);
    if (codex) return `proj:${codex.id}`;
    const other = externalSections.flat().find(current);
    return other ? `${other.runtime}:${other.id}` : null;
  }, [activeThreadId, model.pinned, pinnedExternalProjects, codexProjects, externalSections]);
  useEffect(() => {
    if (currentKey) setExpand((prev) => {
      if (prev[currentKey] !== false) return prev;
      const next = { ...prev };
      delete next[currentKey];
      return next;
    });
  }, [activeThreadId, currentKey]);

  const isOpen = (key, dflt = true) => expand[key] ?? dflt;
  const toggleOpen = (key, cur) => setExpand((e) => ({ ...e, [key]: !cur }));
  const runtimeOpen = (id) => {
    if (searching) return isOpen(`search:${id}`);
    if (!archivedView && favorites.includes(id)) return !collapsedFavorites.includes(id);
    return id === expandedRuntime;
  };
  const toggleRuntime = (id) => {
    if (searching) return toggleOpen(`search:${id}`, runtimeOpen(id));
    const opening = !runtimeOpen(id);
    if (!archivedView && favorites.includes(id)) {
      setCollapsedFavorites((ids) => opening ? ids.filter((item) => item !== id) : [...ids, id]);
    } else {
      setBrowsing(opening ? id : null);
    }
    if (opening) useStore.getState().refreshHistory(id);
  };

  const closeSearch = () => {
    setSearchOpen(false);
    useStore.getState().setSearchTerm("");
  };

  const onScroll = (e) => {
    const el = e.currentTarget;
    const { threadsCursor: c, threadsLoading: l, loadThreads } = useStore.getState();
    if (runtimeOpen("codex") && c && !l && el.scrollTop + el.clientHeight > el.scrollHeight - 200) {
      loadThreads({ append: true });
    }
  };

  const onRename = (t) => setRenaming({ id: t.id, name: t.name || t.preview || "" });
  const empty = isSidebarEmpty({
    archivedView,
    externalSections: sections,
    model,
    pinnedExternalProjects,
    pinnedThreads,
  });

  return (
    <div className="app-sidebar flex h-full w-full flex-col">
      {/* 2.875rem spacer: the floating global header occupies the top strip */}
      <div className="h-[2.875rem] shrink-0" />
      {/* wordmark row + search (global header sits above the sidebar) */}
      <div className="flex h-[2rem] shrink-0 items-center justify-between pl-4 pr-2">
        <WordmarkMenu />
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

      {/* pinned + projects + chats tree */}
      <div className="min-h-0 flex-1 overflow-y-auto pb-2" onScroll={onScroll}>
        {showPinned && (
          <>
            <SectionLabel>Pinned</SectionLabel>
            {pinnedThreads.map((t) => runtimeOfThread(t) === "codex" ? (
              <ThreadRow
                key={`pt:${t.id}`}
                thread={t}
                active={t.id === activeThreadId}
                archived={false}
                onRename={() => onRename(t)}
              />
            ) : (
              <ExternalThreadRow key={`pt:${t.id}`} thread={t} runtime={runtimeOfThread(t)} />
            ))}
            {model.pinned.map((p) => (
              <ProjectSection
                key={`pin:${p.id}`}
                project={p}
                runtime="codex"
                open={isOpen(`pin:${p.id}`, runtimeOpen("codex"))}
                onToggle={() => toggleOpen(`pin:${p.id}`, isOpen(`pin:${p.id}`, runtimeOpen("codex")))}
                archived={false}
                onRename={onRename}
              />
            ))}
            {pinnedExternalProjects.map((project) => (
              <ProjectSection
                key={`pin:${project.id}`}
                project={project}
                runtime={project.runtime}
                open={isOpen(`pin:${project.id}`, runtimeOpen(project.runtime))}
                onToggle={() => toggleOpen(`pin:${project.id}`, isOpen(`pin:${project.id}`, runtimeOpen(project.runtime)))}
                archived={false}
                onRename={() => {}}
              />
            ))}
          </>
        )}

        {sidebarOrder.map((runtime) => {
          if (runtime === "codex") {
            return (
              <React.Fragment key="codex">
                <RuntimeHeader
                  runtime="codex"
                  label="Codex"
                  loading={threadsLoading}
                  open={runtimeOpen("codex")}
                  onToggle={() => toggleRuntime("codex")}
                  onRefresh={() => useStore.getState().loadThreads()}
                />
                {runtimeOpen("codex") && (
                  <>
                    {codexProjects.map((p) => (
                      <ProjectSection
                        key={`proj:${p.id}`}
                        project={p}
                        runtime="codex"
                        nested
                        open={isOpen(`proj:${p.id}`)}
                        onToggle={() => toggleOpen(`proj:${p.id}`, isOpen(`proj:${p.id}`))}
                        archived={archivedView}
                        onRename={onRename}
                      />
                    ))}
                    {!archivedView && codexProjects.length === 0 && !threadsLoading && (
                      <RuntimeEmpty searching={!!searchTerm.trim()} label="Codex" />
                    )}
                  </>
                )}
              </React.Fragment>
            );
          }
          if (archivedView) return null;
          const section = sections.find((s) => s.meta.id === runtime);
          if (!section) return null;
          return (
            <RuntimeProjectSection
              key={runtime}
              runtime={runtime}
              label={section.meta.label}
              projects={section.projects}
              loading={section.loading}
              error={section.error}
              configDir={section.configDir}
              searching={!!searchTerm.trim()}
              open={runtimeOpen(runtime)}
              onToggle={() => toggleRuntime(runtime)}
              isOpen={isOpen}
              toggleOpen={toggleOpen}
            />
          );
        })}

        {empty && !threadsLoading && (
          <div className="px-3 pt-8 text-center text-[0.8125rem] text-(--fg-tertiary)">
            {archivedView ? t("No archived chats") : t("No chats")}
          </div>
        )}
        {threadsLoading && (
          <div className="flex justify-center py-3 text-(--fg-tertiary)"><Spinner /></div>
        )}
      </div>

      {/* footer */}
      <UsageNudge />
      <Footer archivedView={archivedView} />

      <RenameDialog renaming={renaming} onClose={() => setRenaming(null)} />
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
        active ? "bg-(--sidebar-row-active) text-(--fg)" : "hover:bg-(--surface-hover)"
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
  runtime = "codex",
  nested = false,
  open,
  onToggle,
  archived,
  onRename,
}) {
  const t = useT();
  const activeThreadId = useStore((s) => s.activeThreadId);
  const draftAt = useStore((s) => s.draftAt);
  const navView = useStore((s) => s.ui.navView);
  const storeCwd = useStore((s) => s.cwd);
  const selectedRuntime = useStore((s) => s.runtime);
  const pinned = useStore((s) => s.pinnedProjectIds.includes(project.id));
  const gs = useStore((s) => s.gs);
  const allLocalProjects = useMemo(
    () => Object.entries(gs?.["local-projects"] || {}).map(([id, p]) => ({ id, rootPaths: p.rootPaths || [] })),
    [gs]
  );
  const [showAll, setShowAll] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [hoverCard, setHoverCard] = useState(false);
  const hoverTimer = useRef(null);
  const menuBtnRef = useRef(null);
  const rowRef = useRef(null);
  const attention = useStore((s) =>
    s.approvals.some((a) => project.threads.some((t) => t.id === a.threadId))
  );

  // The new-chat draft lives in the best-matching (longest rootPath) project.
  const draftHere =
    !archived && runtime === selectedRuntime && !activeThreadId && navView === "chats" && project.kind === "local" &&
    (() => {
      let best = null;
      for (const p of allLocalProjects) {
        for (const rp of p.rootPaths) {
          if (rp && isPathInside(storeCwd, rp) && (!best || rp.length > best.len)) {
            best = { id: p.id, len: rp.length };
          }
        }
      }
      return best?.id === project.id;
    })();

  // Threads sorted by recency; the draft row slots in at its own recency.
  const rows = useMemo(() => {
    const list = project.threads.map((t) => ({ type: "thread", t, at: t.updatedAt || 0 }));
    if (draftHere) list.push({ type: "draft", at: draftAt || 0 });
    list.sort((a, b) => b.at - a.at);
    return list;
  }, [project.threads, draftHere, draftAt]);

  const activeIndex = activeThreadId ? rows.findIndex((row) => row.t?.id === activeThreadId) : -1;
  const visible = showAll ? rows : rows.slice(0, THREAD_CAP);
  if (!showAll && activeIndex >= THREAD_CAP) visible[THREAD_CAP - 1] = rows[activeIndex];
  const hidden = rows.length - visible.length;

  const newChatHere = (e) => {
    e?.stopPropagation();
    const s = useStore.getState();
    s.newChat();
    if (project.path) s.setCwd(project.path);
    s.setRuntime(runtime);
    s.setUi({ navView: "chats" });
  };

  return (
    <div>
      <div
        ref={rowRef}
        draggable={project.kind !== "virtual"}
        className={cx(
          "group/proj relative mx-2 flex h-[1.875rem] cursor-pointer select-none items-center gap-2 rounded-[0.78125rem] pr-2 hover:bg-(--surface-hover)",
          nested ? "pl-6" : "pl-2",
        )}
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
            moveProjectBefore(payload.projectId, project.id, pinned);
          } else if (payload.type === "thread") {
            moveThreadToProject(payload.threadId, project);
          }
        }}
        onClick={onToggle}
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
        {attention && (
          <IconCircleAlert size={14} className="shrink-0 text-(--danger)" />
        )}
        {project.kind !== "remote" && project.kind !== "virtual" && !!project.path && (
          <button
            className="hidden h-5 w-5 shrink-0 items-center justify-center rounded text-(--fg-tertiary) hover:bg-(--surface-active) hover:text-(--fg) group-hover/proj:flex"
            title={t("Start new chat in {project}", { project: project.name })}
            onClick={newChatHere}
          >
            <IconPlus size={14} />
          </button>
        )}
        <button
          ref={menuBtnRef}
          className="hidden h-5 w-5 shrink-0 items-center justify-center rounded text-(--fg-tertiary) hover:bg-(--surface-active) hover:text-(--fg) group-hover/proj:flex"
          title={t("Project actions")}
          onClick={(e) => { e.stopPropagation(); setMenuOpen(true); }}
        >
          <IconMore size={14} />
        </button>
        <Menu
          open={menuOpen}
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
            ...(project.path && project.kind !== "remote"
              ? [{ id: "explorer", label: showInFileManager, icon: <IconFolder size={14} />, onSelect: () => showItemInFolder(project.path) }]
              : []),
          ]}
        />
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
            <div className="mt-1 flex items-center gap-1.5 text-xs text-(--fg-secondary)">
              <IconFolder size={12} className="shrink-0 text-(--fg-tertiary)" />
              <span className="min-w-0 truncate">{displayPath(project.path)}</span>
            </div>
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
                  runtime === "codex" ? (
                    <ThreadRow
                      key={row.t.id}
                      thread={row.t}
                      active={row.t.id === activeThreadId}
                      archived={archived}
                      onRename={() => onRename(row.t)}
                    />
                  ) : (
                    <ExternalThreadRow key={row.t.id} thread={row.t} runtime={runtime} />
                  )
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
    <div className="mx-2 flex h-[1.875rem] cursor-pointer items-center gap-2 rounded-[0.78125rem] bg-(--sidebar-row-active) pl-8 pr-1 text-(--fg)">
      <span className="min-w-0 flex-1 truncate text-[0.875rem]">{t("New chat")}</span>
    </div>
  );
}

// Projectless threads ("Chats" section), capped like projects.
function ChatList({ threads, archived, onRename }) {
  const t = useT();
  const activeThreadId = useStore((s) => s.activeThreadId);
  const [showAll, setShowAll] = useState(false);
  const visible = showAll ? threads : threads.slice(0, THREAD_CAP);
  const hidden = threads.length - visible.length;
  return (
    <>
      {visible.map((t) => (
        <ThreadRow
          key={t.id}
          thread={t}
          active={t.id === activeThreadId}
          archived={archived}
          onRename={() => onRename(t)}
        />
      ))}
      {hidden > 0 && (
        <button
          className="mx-2 flex h-[1.875rem] w-[calc(100%-1rem)] items-center pl-8 pr-2 text-left text-[0.8125rem] text-(--fg-tertiary) hover:text-(--fg)"
          onClick={() => setShowAll(true)}
        >
          {t("Show more")}
        </button>
      )}
    </>
  );
}

function RuntimeHeader({ runtime, label, loading, configDir, open, onToggle, onRefresh }) {
  const t = useT();
  return (
    <div className="px-2 pt-4 pb-1">
      <div className="group/runtime relative rounded-[0.78125rem] text-(--fg-tertiary) hover:bg-(--surface-hover)">
        <button
          type="button"
          aria-expanded={open}
          className="flex h-[1.875rem] w-full cursor-pointer items-center gap-2 rounded-[0.78125rem] px-2 text-left text-[0.875rem] font-medium"
          onClick={onToggle}
        >
          <span className="flex h-4 w-4 shrink-0 items-center justify-center">
            {runtimeMeta(runtime)?.icon(14, "shrink-0")}
          </span>
          <span className="mr-12 min-w-0 flex-1 truncate">{label}</span>
          <IconChevronRight
            size={14}
            className={cx("shrink-0 transition-transform duration-100", open && "rotate-90")}
          />
        </button>
        <div className="absolute top-1/2 right-7 flex -translate-y-1/2 items-center gap-1">
          <RuntimeFavoriteButton runtime={runtime} compact />
          {onRefresh && (
            <button
              type="button"
              className={cx(
                "flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-(--fg-tertiary) transition-opacity hover:bg-(--surface-active) hover:text-(--fg)",
                loading ? "cursor-default" : "opacity-0 group-hover/runtime:opacity-100 focus-visible:opacity-100",
              )}
              title={configDir
                ? t("Refresh history from {path}", { path: configDir })
                : t("Refresh {provider}", { provider: label })}
              disabled={loading}
              onClick={onRefresh}
            >
              {loading ? <Spinner size={11} /> : <IconRefresh size={12} />}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function RuntimeEmpty({ searching, label }) {
  const t = useT();
  return (
    <div className="px-4 py-2 text-[0.75rem] text-(--fg-faint)">
      {searching
        ? t("No matching {provider} sessions", { provider: label })
        : t("No local {provider} sessions", { provider: label })}
    </div>
  );
}

function RuntimeProjectSection({
  runtime,
  label,
  projects,
  loading,
  error,
  configDir,
  searching,
  open,
  onToggle,
  isOpen,
  toggleOpen,
}) {
  const t = useT();
  const refresh = () => {
    const loader = runtimeMeta(runtime)?.loaderName;
    if (loader) useStore.getState()[loader]();
  };
  return (
    <>
      <RuntimeHeader
        runtime={runtime}
        label={label}
        loading={loading}
        configDir={configDir}
        open={open}
        onToggle={onToggle}
        onRefresh={refresh}
      />
      {open && projects.map((project) => {
        const key = `${runtime}:${project.id}`;
        const projectOpen = isOpen(key);
        return (
          <ProjectSection
            key={key}
            project={project}
            runtime={runtime}
            nested
            open={projectOpen}
            onToggle={() => toggleOpen(key, projectOpen)}
            archived={false}
            onRename={() => {}}
          />
        );
      })}
      {open && !loading && !error && projects.length === 0 && (
        <RuntimeEmpty searching={searching} label={label} />
      )}
      {open && error && (
        <button
          className="mx-2 rounded-lg px-2 py-1.5 text-left text-[0.75rem] text-(--danger) hover:bg-(--surface-hover)"
          title={error}
          onClick={refresh}
        >
          {t("Could not read {provider} history · Retry", { provider: label })}
        </button>
      )}
    </>
  );
}

function ExternalThreadRow({ thread, runtime }) {
  const t = useT();
  const active = useStore((s) => s.activeThreadId === thread.id);
  const pinned = useStore((s) => s.pinnedThreadIds.includes(thread.id));
  const [menuOpen, setMenuOpen] = useState(false);
  const rowRef = useRef(null);
  useEffect(() => {
    if (active) rowRef.current?.scrollIntoView({ block: "nearest" });
  }, [active]);
  const claude = runtime === "claude";
  const label = claude ? "Claude" : "Kimi";
  const title = thread.name || firstLine(thread.preview) || t("{provider} Code session", { provider: label });
  const age = shortAge(thread.updatedAt || thread.createdAt);
  const copy = (value, label) => {
    if (!value) return;
    navigator.clipboard.writeText(value);
    useStore.getState().toast(`${label} copied to clipboard`);
  };
  return (
    <div
      ref={rowRef}
      className={cx(
        "group/external relative mx-2 flex h-[1.875rem] cursor-pointer items-center gap-2 rounded-[0.78125rem] pl-8 pr-2",
        active ? "bg-(--sidebar-row-active) text-(--fg)" : "hover:bg-(--surface-hover)"
      )}
      title={`${title}${thread.cwd ? `\n${thread.cwd}` : ""}`}
      onClick={(event) => {
        if (event.currentTarget.contains(event.target)) useStore.getState().openThread(thread.id);
      }}
      onContextMenu={(event) => {
        event.preventDefault();
        setMenuOpen(true);
      }}
    >
      <span className="min-w-0 flex-1 truncate text-[0.875rem] leading-5">{title}</span>
      {pinned && <IconPinFilled size={12} className="shrink-0 text-(--fg-tertiary) group-hover/external:hidden" />}
      {age && <span className="shrink-0 text-[0.625rem] text-(--fg-faint) group-hover/external:hidden">{age}</span>}
      <button
        className="hidden h-5 w-5 shrink-0 items-center justify-center rounded text-(--fg-tertiary) hover:bg-(--surface-active) hover:text-(--fg) group-hover/external:flex"
        title={t("{provider} session actions", { provider: label })}
        onClick={(event) => {
          event.stopPropagation();
          setMenuOpen(true);
        }}
      >
        <IconMore size={13} />
      </button>
      <Menu
        open={menuOpen}
        anchor={() => rowRef.current?.getBoundingClientRect()}
        align="end"
        onClose={() => setMenuOpen(false)}
        items={[
          {
            id: "pin",
            label: pinned ? "Unpin chat" : "Pin chat",
            icon: <IconPin size={14} />,
            onSelect: () => pinThread(thread.id),
          },
          { id: "archive", label: "Archive chat", icon: <IconArchive size={14} />, onSelect: () => useStore.getState().archiveThread(thread.id) },
          { id: "remove", label: "Remove from this app", icon: <IconTrash size={14} />, danger: true, onSelect: () => useStore.getState().requestChatRemoval(thread) },
          { sep: true },
          {
            id: "show-transcript",
            label: showInFileManager,
            disabled: !thread.path,
            onSelect: () => thread.path && showItemInFolder(thread.path),
          },
          {
            id: "copy-id",
            label: "Copy session ID",
            onSelect: () => copy(thread.sessionId, "Session ID"),
          },
          {
            id: "copy-cwd",
            label: "Copy working directory",
            disabled: !thread.cwd,
            onSelect: () => copy(thread.cwd, "Working directory"),
          },
        ]}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Product switcher (ChatGPT / Codex), like the reference wordmark menu.
function WordmarkMenu() {
  const mode = useStore((s) => s.mode);
  const setMode = useStore((s) => s.setMode);
  const [open, setOpen] = useState(false);
  const btnRef = useRef(null);
  const label = mode === "chatgpt" ? "ChatGPT" : "Codex";
  return (
    <>
      <button
        ref={btnRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        className="-ml-2 flex h-8 items-center gap-1 rounded-xl border border-transparent px-2 py-0.5 text-[1.0625rem] leading-6 hover:bg-(--surface-hover)"
        title="Switch product"
        onClick={() => setOpen((value) => !value)}
      >
        <span className="truncate font-openai-sans font-semibold">{label}</span>
        <IconHeaderChevronDown size={14} className="shrink-0 text-(--fg-tertiary)" />
      </button>
      <Menu
        open={open}
        anchor={() => btnRef.current?.getBoundingClientRect()}
        onClose={() => setOpen(false)}
        width={240}
        items={[
          {
            id: "chatgpt",
            tall: true,
            label: (
              <span>
                <span className="block text-[0.8125rem] font-medium">ChatGPT</span>
                <span className="block text-xs text-(--fg-tertiary)">Create, learn, and explore</span>
              </span>
            ),
            checked: mode === "chatgpt",
            onSelect: () => setMode("chatgpt"),
          },
          {
            id: "codex",
            tall: true,
            label: (
              <span>
                <span className="block text-[0.8125rem] font-medium">Codex</span>
                <span className="block text-xs text-(--fg-tertiary)">Build, debug, and ship</span>
              </span>
            ),
            checked: mode !== "chatgpt",
            onSelect: () => setMode("codex"),
          },
        ]}
      />
    </>
  );
}

function ThreadRow({ thread, active, archived, onRename }) {
  const needsInput = useStore((s) => s.approvals.some((a) => a.threadId === thread.id));
  const t = useT();
  const pinned = useStore((s) => s.pinnedThreadIds.includes(thread.id));
  const [menuOpen, setMenuOpen] = useState(false);
  const [hoverCard, setHoverCard] = useState(false);
  const hoverTimer = useRef(null);
  const btnRef = useRef(null);

  const running = thread.status?.type === "active";
  const title = thread.name || firstLine(thread.preview) || t("New chat");

  const open = (event) => {
    if (event.currentTarget.contains(event.target)) useStore.getState().openThread(thread.id);
  };
  const menuItems = [
    { id: "rename", label: "Rename chat", icon: <IconPencil size={14} />, onSelect: onRename },
    {
      id: "pin",
      label: pinned ? "Unpin chat" : "Pin chat",
      icon: <IconPin size={14} />,
      onSelect: () => pinThread(thread.id),
    },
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
      draggable
      className={cx(
        "group/thr relative mx-2 flex h-[1.875rem] cursor-pointer items-center gap-2 rounded-[0.78125rem] pl-8 pr-1",
        active ? "bg-(--sidebar-row-active) text-(--fg)" : "hover:bg-(--surface-hover)"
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
      onMouseEnter={() => { clearTimeout(hoverTimer.current); hoverTimer.current = setTimeout(() => setHoverCard(true), 550); }}
      onMouseLeave={() => { clearTimeout(hoverTimer.current); setHoverCard(false); }}
    >
      <span className="min-w-0 flex-1 truncate text-[0.875rem] leading-5">{title}</span>
      {pinned && <IconPinFilled size={12} className="shrink-0 text-(--fg-tertiary) group-hover/thr:hidden" />}
      {needsInput && <IconCircleAlert size={13} className="shrink-0 text-(--danger)" />}
      {running && (active
        ? <Spinner size={12} className="shrink-0 text-(--fg-tertiary)" />
        : <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-(--accent)" />
      )}
      {/* hover actions: pin + archive grouped flush right (like the reference client) */}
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
      <Menu
        open={menuOpen}
        anchor={() => rowRef.current?.getBoundingClientRect()}
        items={menuItems}
        onClose={() => setMenuOpen(false)}
        align="end"
      />
      {hoverCard && !menuOpen && <ThreadHoverCard thread={thread} title={title} anchor={rowRef} />}
    </div>
  );
}

// Floating card shown when hovering a thread row (reference: title + age on
// the first row, then project and repo rows).
function ThreadHoverCard({ thread, title, anchor }) {
  const project = useStore((s) => {
    const gs = s.gs || {};
    const local = gs["local-projects"] || {};
    const asn = gs["thread-project-assignments"]?.[thread.id];
    if (asn && local[asn.projectId]) return local[asn.projectId].name;
    const cwd = thread.cwd || "";
    let best = null;
    for (const p of Object.values(local)) {
      for (const rp of p.rootPaths || []) {
        if (rp && isPathInside(cwd, rp) && (!best || rp.length > best.len)) best = { name: p.name, len: rp.length };
      }
    }
    return best?.name || null;
  });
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
// Low-usage nudge card above the footer (reference: "4% usage remaining"
// with reset schedule, progress bar and Add credits button).
// ---------------------------------------------------------------------------
let usageCache = null;
function UsageNudge() {
  const t = useT();
  const codexConnected = useStore((s) => runtimeConnected(s, "codex"));
  const [usage, setUsage] = useState(usageCache);
  const [dismissed, setDismissed] = useState(false);
  useEffect(() => {
    if (!codexConnected) {
      usageCache = null;
      setUsage(null);
      return undefined;
    }
    let live = true;
    const load = () =>
      rpc("account/rateLimits/read", {})
        .then((r) => {
          if (!live) return;
          usageCache = r?.rateLimits || null;
          setUsage(usageCache);
        })
        .catch(() => {});
    const stop = pollWhileVisible(load, 5 * 60 * 1000);
    return () => { live = false; stop(); };
  }, [codexConnected]);

  const primary = usage?.primary;
  if (!primary || dismissed) return null;
  const remaining = Math.max(0, 100 - (primary.usedPercent ?? 0));
  if (remaining > 25) return null; // reference shows the nudge only when low

  const weekly = (primary.windowDurationMins || 0) >= 7 * 24 * 60 - 1;
  const reset = primary.resetsAt ? new Date(primary.resetsAt * 1000) : null;
  const resetStr = reset
    ? `${reset.getMonth() + 1}月${reset.getDate()}日 at ${String(reset.getHours()).padStart(2, "0")}:${String(reset.getMinutes()).padStart(2, "0")}`
    : null;

  return (
    <div className="mx-2 mb-2 rounded-xl border border-(--border-light) bg-(--surface) p-3">
      <div className="flex items-start justify-between gap-2">
        <span className="text-[0.8125rem] font-medium">{t("{percent}% usage remaining", { percent: remaining })}</span>
        <button
          className="flex h-4 w-4 shrink-0 items-center justify-center text-(--fg-tertiary) hover:text-(--fg)"
          title={t("Dismiss")}
          onClick={() => setDismissed(true)}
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
  const profileRef = useRef(null);
  const showUpdate = shouldShowUpdateEntry(updateStatus);
  const updateTitle =
    updateStatus?.status === "downloaded"
      ? t("Restart to update")
      : updateStatus?.status === "downloading"
        ? t("Downloading update — {percent}%", { percent: updateStatus.percent ?? 0 })
        : t("Version {version} found, downloading…", { version: updateStatus?.version || "" });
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
          title="Open profile menu"
          onClick={() => setMenuOpen(true)}
        >
          {profile?.photo ? (
            <img src={profile.photo} alt="" className="h-5 w-5 shrink-0 rounded-full object-cover" />
          ) : (
            <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-(--accent-soft) text-[0.625rem] font-semibold text-(--accent)">
              {(displayName || "?")[0].toUpperCase()}
            </span>
          )}
          <span className="min-w-0 flex-1 truncate text-[0.875rem] text-(--fg)">{displayName}</span>
        </button>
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
          { id: "usage", label: "Usage remaining", icon: <IconUsage size={14} />, onSelect: () => useStore.getState().setUi({ settingsOpen: true, settingsSection: "usage" }) },
          { id: "provider", label: "Provider", icon: <IconGlobe size={14} />, onSelect: () => setProviderOpen(true) },
          { sep: true },
          { id: "settings", label: "Settings", hint: "Ctrl+,", icon: <IconGear size={14} />, onSelect: () => useStore.getState().setUi({ settingsOpen: true }) },
          { id: "logout", label: "Log out", icon: <IconLogout size={14} />, onSelect: () => logout() },
        ]}
      />
      <ProviderDialog open={providerOpen} onClose={() => setProviderOpen(false)} />
    </div>
  );
}

// Provider popup: one tab per vendor. Account-capable runtimes show their
// profile and usage; credential-only runtimes keep a compact status card.
function ProviderDialog({ open, onClose }) {
  const account = useStore((s) => s.account);
  const externalAuth = useStore((s) => s.externalAuth);
  const requiresOpenaiAuth = useStore((s) => s.requiresOpenaiAuth);
  const [tab, setTab] = useState("codex");

  // External logins finish in a separate console window; poll while open.
  useEffect(() => {
    if (!open) return;
    return pollWhileVisible(() => useStore.getState().refreshExternalAuth(), 4000);
  }, [open]);

  const authState = { account, externalAuth, requiresOpenaiAuth };
  const meta = runtimeMeta(tab);
  const connected = runtimeConnected(authState, tab);

  return (
    <Dialog open={open} title="Providers" onClose={onClose} width={420}>
      {/* vendor tabs, with a connection dot on each */}
      <div className="mb-4 flex gap-1 rounded-xl border border-(--border-light) bg-(--surface-under) p-1">
        {RUNTIMES.map((m) => (
          <button
            key={m.id}
            className={cx(
              "flex h-8 flex-1 items-center justify-center gap-1.5 rounded-lg text-[0.75rem] transition-colors",
              tab === m.id ? "bg-(--surface) font-medium shadow-sm" : "text-(--fg-tertiary) hover:text-(--fg)",
            )}
            onClick={() => setTab(m.id)}
          >
            {m.icon(14)}
            <span className="truncate">{m.label}</span>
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
    if (kimi && !externalAccount) {
      useStore.getState().refreshExternalAccount("kimi");
    }
  }, [kimi, externalAccount]);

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
    : externalAuth?.claude?.detail === "oauth_token"
      ? t("OAuth token")
      : externalAuth?.claude?.detail || t("Signed in");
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
        : <UsageUnavailable label="Claude Code" />}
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
function RenameDialog({ renaming, onClose }) {
  const t = useT();
  const [value, setValue] = useState("");
  React.useEffect(() => { if (renaming) setValue(renaming.name); }, [renaming]);
  if (!renaming) return null;
  const submit = () => {
    const v = value.trim();
    if (v) useStore.getState().renameThread(renaming.id, v);
    onClose();
  };
  return (
    <Dialog open title="Rename chat" onClose={onClose}>
      <div className="mb-1 text-xs text-(--fg-tertiary)">{t("Keep it short and recognizable.")}</div>
      <input
        autoFocus
        className="mt-2 w-full rounded-lg border border-(--border) bg-(--surface) px-3 py-2 text-[0.8125rem] outline-none focus:border-(--accent)"
        placeholder={t("Add a title…")}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter") submit(); }}
      />
      <div className="mt-4 flex justify-end gap-2">
        <button className="rounded-lg px-3 py-1.5 text-[0.8125rem] text-(--fg-secondary) hover:bg-(--surface-hover)" onClick={onClose}>{t("Cancel")}</button>
        <button className="rounded-lg bg-(--accent) px-3 py-1.5 text-[0.8125rem] font-medium text-(--accent-fg) hover:opacity-90" onClick={submit}>{t("Save")}</button>
      </div>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Build the sidebar model from threads + the shared codex global state
// (%USERPROFILE%\.codex\.codex-global-state.json) — the same source the official desktop
// app uses, so both apps render the same projects/pins/order.
// ---------------------------------------------------------------------------
function buildSidebarModel(
  threads,
  gs,
  pinnedProjectIds = [],
  pinnedThreadIds = [],
  excludePinned = false,
) {
  const local = gs?.["local-projects"] || {};
  const remote = gs?.["remote-projects"] || [];
  const order = gs?.["project-order"] || [];
  const pinnedIds = pinnedProjectIds;
  // Pinned threads live in the Pinned section only, never duplicated under
  // their project / the chats list. In the archived view the Pinned section
  // is hidden, so pinned archived threads stay listed in place.
  const pinnedThreadSet = new Set(excludePinned ? pinnedThreadIds : []);
  const assignments = gs?.["thread-project-assignments"] || {};
  const hostNames = {};
  for (const c of gs?.["codex-managed-remote-connections"] || []) {
    if (c.hostId && c.displayName) hostNames[c.hostId] = c.displayName;
  }

  const projects = new Map(); // id -> project
  for (const [id, p] of Object.entries(local)) {
    projects.set(id, {
      id,
      kind: "local",
      name: p.name || "Project",
      path: (p.rootPaths || [])[0] || "",
      rootPaths: p.rootPaths || [],
      branch: null,
      hostName: null,
      threads: [],
    });
  }
  for (const rp of remote) {
    if (!rp?.id) continue;
    projects.set(rp.id, {
      id: rp.id,
      kind: "remote",
      name: rp.label || rp.remotePath || "Remote",
      path: rp.remotePath || "",
      rootPaths: [],
      branch: null,
      hostName: hostNames[rp.hostId] || null,
      threads: [],
    });
  }

  const localList = [...projects.values()].filter((p) => p.kind === "local");
  const matchProject = (t) => {
    const a = assignments[t.id];
    if (a && projects.has(a.projectId)) return a.projectId;
    const cwd = t.cwd || "";
    if (!cwd) return null;
    let best = null; // longest rootPath wins (exact match or parent dir)
    for (const p of localList) {
      for (const rp of p.rootPaths) {
        if (!rp) continue;
        if (isPathInside(cwd, rp)) {
          if (!best || rp.length > best.len) best = { id: p.id, len: rp.length };
        }
      }
    }
    return best?.id || null;
  };

  const chats = [];
  for (const t of threads) {
    if (pinnedThreadSet.has(t.id)) continue;
    const pid = matchProject(t);
    if (pid) {
      const p = projects.get(pid);
      p.threads.push(t);
      if (!p.branch) {
        const b = t.gitInfo?.branch;
        if (b && b !== "main" && b !== "master") p.branch = b;
      }
    } else {
      chats.push(t);
    }
  }

  const byRecency = (a, b) => (b.updatedAt || 0) - (a.updatedAt || 0);
  for (const p of projects.values()) p.threads.sort(byRecency);
  chats.sort(byRecency);

  const orderedIds = [...order, ...[...projects.keys()].filter((id) => !order.includes(id))];
  const pinnedSet = new Set(pinnedIds);
  const pinned = pinnedIds.map((id) => projects.get(id)).filter(Boolean);
  const rest = orderedIds.map((id) => projects.get(id)).filter((p) => p && !pinnedSet.has(p.id));
  return { pinned, projects: rest, chats };
}

function filterThreadsByQuery(list, searchTerm) {
  const query = searchTerm.trim().toLowerCase();
  if (!query) return list;
  return list.filter((thread) =>
    `${thread.name || ""} ${thread.preview || ""} ${thread.cwd || ""}`.toLowerCase().includes(query)
  );
}

function buildExternalProjects(threads, gs, runtime) {
  const localProjects = Object.entries(gs?.["local-projects"] || {}).map(([id, project]) => ({
    id,
    name: project.name || "Project",
    rootPaths: project.rootPaths || [],
  }));
  const projects = new Map();

  for (const thread of threads) {
    const cwd = thread.cwd || "";
    let matched = null;
    for (const project of localProjects) {
      for (const rootPath of project.rootPaths) {
        if (rootPath && isPathInside(cwd, rootPath) && (!matched || rootPath.length > matched.rootPath.length)) {
          matched = { project, rootPath };
        }
      }
    }

    const normalizedCwd = normalizeProjectPath(cwd);
    const fallbackName = normalizedCwd.split(/[\\/]/).filter(Boolean).at(-1) || "Other sessions";
    const key = matched
      ? `project:${matched.project.id}`
      : normalizedCwd ? `cwd:${normalizedCwd.toLowerCase()}` : "other";
    if (!projects.has(key)) {
      projects.set(key, {
        id: matched
          ? externalProjectId(runtime, normalizedCwd, matched.project.id)
          : normalizedCwd ? externalProjectId(runtime, normalizedCwd) : `${runtime}:other`,
        kind: normalizedCwd ? "external" : "virtual",
        runtime,
        name: matched?.project.name || fallbackName,
        path: matched?.rootPath || normalizedCwd,
        rootPaths: matched?.project.rootPaths || (normalizedCwd ? [normalizedCwd] : []),
        branch: null,
        hostName: null,
        threads: [],
      });
    }
    projects.get(key).threads.push(thread);
  }

  const byRecency = (a, b) => (b.updatedAt || 0) - (a.updatedAt || 0);
  for (const project of projects.values()) project.threads.sort(byRecency);
  return [...projects.values()].sort((a, b) =>
    (b.threads[0]?.updatedAt || 0) - (a.threads[0]?.updatedAt || 0)
  );
}

function runtimeOfThread(thread) {
  if (thread?.runtime === "claude" || thread?.source === "claude" || thread?.id?.startsWith("claude:")) {
    return "claude";
  }
  if (thread?.runtime === "kimi" || thread?.source === "kimi" || thread?.id?.startsWith("kimi:")) {
    return "kimi";
  }
  return "codex";
}

function firstLine(s) {
  return (s || "").split("\n")[0].trim();
}

function displayPath(p) {
  const home = useStore.getState().appInfo?.home || "";
  return formatHomePath(p, home);
}
