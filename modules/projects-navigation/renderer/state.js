import { createChatHistoryState } from "./chat-history.mjs";
import { rootKey, selectProjectCatalog } from "./sidebar-projects.mjs";
export { selectProjectCatalog };
export { archivedHistory, belongsToHistory, branchRow, hasChatProviders, historyListPatch, historyRuntime } from "./chat-history.mjs";

export function createProjectsNavigationState(set, get, api) {
  return {
    ...createChatHistoryState(set, get, api),
    threads: [],
    threadsCursor: null,
    threadsLoading: false,
    archivedView: false,
    searchTerm: "",
    navBack: [],
    navFwd: [],
    _navigating: false,
    gs: {},

    addLocalProject(path) {
      if (!rootKey(path)) return;
      const state = get();
      const known = selectProjectCatalog(state).roots.get(rootKey(path));
      if (known?.hidden) state.setProjectHidden(known, false);
      if (!known || known.id.startsWith("folder:")) {
        state.updateProjectLayout({ folders: [...state.projectLayout.folders, path] });
      }
    },

    linkRepository(id, path) {
      const state = get();
      const catalog = selectProjectCatalog(state);
      const owner = catalog.resolve(id);
      const key = rootKey(path);
      if (!owner?.path || owner.kind !== "local" || !key || catalog.roots.get(key) === owner) return false;
      state.updateProjectLayout({ links: [...state.projectLayout.links, { from: owner.path, to: path }] });
      return true;
    },

    unlinkRepository(link) {
      const { projectLayout, updateProjectLayout } = get();
      updateProjectLayout({ links: projectLayout.links.filter((l) => l.from !== link.from || l.to !== link.to) });
    },

    setProjectHidden(project, hidden) {
      get().setSidebarEdit("hiddenProjects", `shared:${project.id}`, hidden || null);
    },

    toggleFavoriteProject(id) {
      const state = get();
      const p = selectProjectCatalog(state).resolve(id);
      if (!p || p.kind === "virtual") return;
      const favorites = state.projectLayout.favorites.filter((key) => !p.aliases.includes(key));
      if (!p.favorite) favorites.push(id);
      state.updateProjectLayout({ favorites });
    },

    setProjectOrder(ids) {
      const state = get();
      state.updateProjectLayout({ order: [...ids, ...state.projectLayout.order] });
    },

    togglePinnedProject(cwd) {
      if (!cwd) return;
      const state = get();
      const catalog = selectProjectCatalog(state);
      const project = catalog.projectFor({ cwd, id: state.activeThreadId });
      if (project !== catalog.other) return state.togglePinnedProjectId(project.id);
      state.addLocalProject(cwd);
      get().togglePinnedProjectId(selectProjectCatalog(get()).match(cwd)?.id);
    },

    togglePinnedProjectId(id) {
      const state = get();
      const catalog = selectProjectCatalog(state);
      const p = catalog.resolve(id);
      if (!p || p.kind === "virtual") return;
      const ids = state.pinnedProjectIds.filter((key) => !p.aliases.includes(key));
      const paths = state.pinnedProjectPaths.filter((path) => catalog.match(path) !== p);
      if (paths.length !== state.pinnedProjectPaths.length) state.setPinOrder("pinnedProjectPaths", paths);
      if (!p.pinned) ids.push(id);
      state.setPinOrder("pinnedProjectIds", ids);
    },

    currentNavLocation() {
      const { activeThreadId, ui } = get();
      if (ui.navView === "chats" && activeThreadId) {
        return { type: "thread", threadId: activeThreadId };
      }
      return { type: "view", navView: ui.navView || "chats" };
    },

    pushNavLocation(nextLocation) {
      if (get()._navigating) return;
      const current = get().currentNavLocation();
      if (sameNavLocation(current, nextLocation)) return;
      set((s) => ({ navBack: [...s.navBack, current], navFwd: [] }));
    },

    openNavLocation(location) {
      if (!location) return;
      if (location.type === "thread" && location.threadId) {
        get().setUi({ navView: "chats" });
        get().openThread(location.threadId);
        return;
      }
      const navView = location.navView || "chats";
      set((s) => ({
        activeThreadId: navView === "chats" ? null : s.activeThreadId,
        ui: { ...s.ui, navView },
      }));
    },

    goBack() {
      const { navBack } = get();
      if (!navBack.length) return;
      const previous = navBack.at(-1);
      const current = get().currentNavLocation();
      set({
        navBack: navBack.slice(0, -1),
        navFwd: sameNavLocation(current, previous)
          ? get().navFwd
          : [...get().navFwd, current],
        _navigating: true,
      });
      get().openNavLocation(previous);
      set({ _navigating: false });
    },

    goForward() {
      const { navFwd } = get();
      if (!navFwd.length) return;
      const next = navFwd.at(-1);
      const current = get().currentNavLocation();
      set({
        navFwd: navFwd.slice(0, -1),
        navBack: sameNavLocation(current, next)
          ? get().navBack
          : [...get().navBack, current],
        _navigating: true,
      });
      get().openNavLocation(next);
      set({ _navigating: false });
    },
  };
}

export function sameNavLocation(a, b) {
  if (!a || !b || a.type !== b.type) return false;
  if (a.type === "thread") return a.threadId === b.threadId;
  return (a.navView || "chats") === (b.navView || "chats");
}

export function mostRecentThreadId(navBack, activeThreadId) {
  const locations = Array.isArray(navBack) ? navBack : [];
  return locations
    .findLast((location) =>
      location?.type === "thread"
      && location.threadId
      && location.threadId !== activeThreadId)
    ?.threadId || null;
}

export function togglePinnedId(ids, id) {
  if (!id) return ids || [];
  const current = Array.isArray(ids) ? ids : [];
  return current.includes(id)
    ? current.filter((candidate) => candidate !== id)
    : [...current, id];
}

export function createPinnedPatch(gs, key, id) {
  return { [key]: togglePinnedId(gs?.[key], id) };
}

export function createReorderedIdsPatch(gs, key, draggedId, targetId) {
  if (!draggedId || !targetId || draggedId === targetId) return null;
  const ids = Array.isArray(gs?.[key]) ? gs[key] : [];
  if (!ids.includes(draggedId) || !ids.includes(targetId)) return null;
  return { [key]: moveBefore(ids, draggedId, targetId) };
}

function moveBefore(ids, draggedId, targetId) {
  const withoutDragged = ids.filter((id) => id !== draggedId);
  const targetIndex = withoutDragged.indexOf(targetId);
  if (targetIndex < 0) return ids;
  withoutDragged.splice(targetIndex, 0, draggedId);
  return withoutDragged;
}
