import { translate } from "@app/lib/i18n.mjs";
import { basename } from "@app/lib/time.js";
import { runtimeLabel } from "@modules/agent-runtimes/state";
import { archivedHistory, historyRuntime, selectProjectCatalog } from "@modules/projects-navigation/state";
import { createProjectCatalog } from "@modules/projects-navigation/catalog";
import { archiveRows, historyPage, historyProjects, removedProjects } from "../renderer/sections/history-list.mjs";

export function createHistory(store, api) {
  let view, inputs;

  // archivedHistory checks the signal between pages. A reply from a previous
  // tab or window activation must never replace the newly selected archive.
  async function reload() {
    if (!view?.runtime) return;
    if (view.request) view.request.aborted = true;
    const session = view;
    const signal = { aborted: false };
    const state = store.getState();
    session.request = signal;
    session.failed = false;
    session.revision++;
    try {
      const archive = await archivedHistory(api, state.chatVisibility, session.runtime, {
        handoffs: state.handoffs,
        signal,
        onPreview: session.threads.length ? undefined : (rows) => {
          if (signal.aborted) return;
          session.threads = rows;
          session.revision++;
        },
      });
      if (signal.aborted) return;
      session.threads = archive.rows;
      session.failed = archive.failed;
    } catch {
      if (!signal.aborted) session.failed = true;
    } finally {
      if (!signal.aborted) {
        session.request = null;
        session.revision++;
      }
    }
  }

  function select(section, runtime) {
    if (view?.request) view.request.aborted = true;
    inputs = undefined;
    view = { section, runtime, threads: [], query: "", page: 0, project: null, revision: 0 };
    reload();
  }

  async function restore(id) {
    const session = view;
    const row = session?.threads.find((entry) => entry.id === id);
    if (!row || session.busy || store.getState().chatVisibility[id] === "removed") return;
    session.busy = id;
    session.revision++;
    try {
      if (row.nativeArchive) {
        await api.rpc("thread/unarchive", { threadId: id });
        session.threads = session.threads.filter((item) => item.id !== id);
        if (session.request && session === view) reload();
        store.getState().refreshHistory("codex");
      }
      const state = store.getState();
      if (state.chatVisibility[id] === "archived") await state.unarchiveThread(id);
    } finally {
      session.busy = null;
      session.revision++;
    }
  }

  function action(type, value) {
    if (!view) return;
    const state = store.getState();
    switch (type) {
      case "reload": return reload();
      case "restore": return restore(value);
      case "tab":
        if (view.section === "archived" && view.runtime !== value && state.providers[value] === "enabled") {
          select(view.section, value);
        }
        return;
      case "project":
        view.project = view.projects?.get(value) || null;
        view.page = 0;
        break;
      case "search":
        if (view.query === value) return;
        view.query = value;
        view.page = 0;
        break;
      case "page":
        if (!Number.isSafeInteger(value) || value < 0) return;
        view.page = value;
        break;
      default: return;
    }
    view.revision++;
  }

  function sync(state, patch) {
    const section = state.ui.settingsOpen && state.ui.settingsSection;
    if (section !== "archived" && section !== "removed-projects") {
      if (view) {
        if (view.request) view.request.aborted = true;
        view = inputs = undefined;
        patch.history = null;
      }
      return;
    }
    const removed = section === "removed-projects";
    const order = state.runtimeOrder.filter((id) => state.providers[id] === "enabled");
    const wanted = view?.section === section ? view.runtime : state.runtime;
    const runtime = removed ? null : order.includes(wanted) ? wanted : order[0] || null;
    if (view?.section !== section || view.runtime !== runtime) select(section, runtime);

    const { gs, projectLayout, appInfo, sidebarEdits, chatVisibility } = state;
    const language = state.ui.language;
    const next = [gs, projectLayout, appInfo, sidebarEdits, chatVisibility, language, view.revision, order.join()];
    if (inputs && next.every((value, index) => value === inputs[index])) return;
    inputs = next;
    const t = (message, options) => translate(language, message, options);
    if (!view.cache || view.cache.threads !== view.threads || view.cache.sources.some((v, i) => v !== next[i])) {
      const rows = removed
        ? removedProjects(selectProjectCatalog(state), sidebarEdits, basename, (id) => runtimeLabel(historyRuntime(id)))
        : archiveRows(createProjectCatalog(state, view.threads), view.threads, runtime, chatVisibility, sidebarEdits, t, basename);
      view.cache = { rows, threads: view.threads, sources: next.slice(0, 6) };
      view.projects = historyProjects(rows);
      if (view.project) view.project = view.projects.get(view.project.id) || view.project;
    }
    const results = historyPage(view.cache.rows, view.query, view.project?.id, view.page);
    view.page = results.page;
    // Only one page of conversation metadata crosses the native UI boundary.
    patch.history = {
      ...results, runtime, order, removed, busy: view.busy, loading: !!view.request, failed: view.failed,
      query: view.query, selected: view.project, projects: [...view.projects.values()],
    };
  }
  return { action, sync };
}
