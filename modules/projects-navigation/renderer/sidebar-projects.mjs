import { hasChatProviders, historyRuntime } from "./chat-history.mjs";
import { closest, closestKey, createProjectIndex, rootKey, singleId } from "../shared/project-roots.mjs";
export { rootKey };

export function lastAgent(threadId, handoffs) {
  const link = handoffs?.[threadId];
  return link?.active || link?.hops?.at(-1)?.runtime || historyRuntime(threadId);
}

export function moveTarget(project) {
  return { id: project.id, ...(project.id.startsWith("folder:") ? { path: project.path } : {}) };
}

// Keep one directory index for the sidebar, picker and settings. Only the
// community layout owns links. Joining roots never changes a session's cwd.
export function createProjectCatalog(state, archive = []) {
  const { gs, sidebarEdits: edits, projectLayout: layout, pinnedProjectIds = [], pinnedProjectPaths = [] } = state;
  const { projects, roots, resolve, other, directory, single, workspace, ambiguous, nativeSingles } = createProjectIndex(gs, layout);

  // Only registered roots include subdirectories. An inferred external cwd
  // must not swallow a sibling session just because it was loaded first.
  for (const p of projects) p.registered = true;
  const registered = new Map(roots);
  const home = rootKey(state.appInfo?.home);
  function infer(path) {
    const key = rootKey(path);
    if (!key || key === home || roots.has(key) || closest(registered, key)) return;
    directory(path);
  }
  for (const list of [state.claudeThreads, state.kimiThreads, state.antigravityThreads, archive]) {
    for (const row of list || []) if (historyRuntime(row.id) !== "codex") infer(row.cwd);
  }
  for (const move of Object.values(edits.moves)) if (move?.path) infer(move.path);
  for (const path of pinnedProjectPaths) infer(path);
  for (const id of [...layout.favorites, ...pinnedProjectIds, ...Object.keys(edits.hiddenProjects)]) {
    const path = id.match(/^(?:shared:)?folder:(.+)$/)?.[1];
    if (path) infer(path);
  }
  const matchKey = (cwd) => {
    const key = rootKey(cwd);
    return roots.has(key) ? key : closestKey(registered, key);
  };
  const match = (cwd) => roots.get(matchKey(cwd));
  const inferredWorkspace = (cwd) => {
    const key = matchKey(cwd);
    if (key) return single(key) || (ambiguous.has(key) ? undefined : roots.get(key));
  };
  const favorites = new Set(layout.favorites.map(resolve));
  const pins = new Set([...pinnedProjectIds.map(resolve), ...pinnedProjectPaths.map(match)]);
  const hidden = edits.hiddenProjects;
  const legacyHidden = new Map();
  for (const [id, removed] of Object.entries(hidden)) {
    const p = resolve(id);
    if (!p || !removed) continue;
    if (!legacyHidden.has(p)) legacyHidden.set(p, new Set());
    legacyHidden.get(p).add(historyRuntime(id));
  }
  for (const p of projects) {
    p.path ??= p.rootPaths[0] || "";
    p.name = p.aliases.map((id) => edits.projectNames[id]).find(Boolean) || p.name;
    p.favorite = favorites.has(p);
    p.pinned = pins.has(p);
    p.hidden = !!hidden[`shared:${p.id}`];
  }
  function workspaceFor(row) {
    const saved = edits.workspaces?.[row.id];
    if (saved) return workspace(saved) || other;
    const assignment = gs?.["thread-project-assignments"]?.[row.id]?.projectId;
    if (nativeSingles.has(assignment)) return single(nativeSingles.get(assignment)) || resolve(assignment) || other;
    if (resolve(assignment)) return resolve(assignment);
    return inferredWorkspace(row.cwd) || other;
  }
  function projectFor(row, includeHidden = false) {
    const move = edits.moves[row.id];
    const p = resolve(move?.id) || match(move?.path) || workspaceFor(row);
    if (includeHidden || p === other) return p;
    return p.hidden || legacyHidden.get(p)?.has(historyRuntime(row.id)) ? other : p;
  }
  const order = [...layout.order, ...pinnedProjectIds, ...(gs?.["project-order"] || [])].map(resolve);
  const ordered = [...new Set([...order, ...projects])].filter((p) => p && p !== other);
  const available = ordered.filter((p) => !p.hidden);
  const visible = [...available.filter((p) => p.favorite), ...available.filter((p) => !p.favorite)];
  return { ordered, visible, resolve, other, projectFor, match, roots, single, workspace, workspaceFor, inferredWorkspace, nativeSingles };
}

export function selectDraftProject(state) {
  const catalog = selectProjectCatalog(state);
  const project = state.draftProjectId ? catalog.workspace(state.draftProjectId) : catalog.inferredWorkspace(state.cwd);
  return project?.hidden ? undefined : project;
}

// Freeze the single-directory intent even if that path is linked later.
export function workspaceIdFor(state, row) {
  const catalog = selectProjectCatalog(state);
  if (row) {
    const saved = state.sidebarEdits.workspaces?.[row.id];
    if (typeof saved === "string" && saved) return saved;
    const native = catalog.nativeSingles.get(state.gs?.["thread-project-assignments"]?.[row.id]?.projectId);
    if (native) return singleId(native);
  }
  const p = row ? catalog.workspaceFor(row) : selectDraftProject(state);
  if (p?.kind !== "local" || !p.path) return null;
  return p.rootPaths.length === 1 ? singleId(p.path) : p.id;
}

// Zustand calls selectors for every streamed delta. Reuse the same index
// until one of the actual directory or preference inputs changes.
let previous;
let catalog;
export function selectProjectCatalog(state) {
  const inputs = [state.gs, state.sidebarEdits, state.projectLayout, state.pinnedProjectIds,
    state.pinnedProjectPaths, state.appInfo?.home, state.claudeThreads, state.kimiThreads, state.antigravityThreads];
  if (!previous || inputs.some((entry, i) => entry !== previous[i])) {
    catalog = createProjectCatalog(state);
    previous = inputs;
  }
  return catalog;
}

export function buildSidebarProjects(catalog, lists, edits, pinnedThreads, query = "", archived = false, providers, handoffs) {
  const search = query.toLowerCase().trim();
  const pins = new Set(pinnedThreads);
  const location = new Map();
  const pinnedRows = new Map();
  const projects = new Map();
  const group = (p) => {
    if (!projects.has(p)) projects.set(p, { ...p, threads: [] });
    return projects.get(p);
  };
  for (const list of lists) {
    for (const original of list || []) {
      if (location.has(original.id) || !hasChatProviders(original.id, providers, handoffs)) continue;
      const name = edits.threadNames[original.id];
      const row = name ? { ...original, name } : original;
      const project = group(catalog.projectFor(row));
      location.set(row.id, project);
      // Codex queries are filtered by the app-server and can match message bodies.
      if (search && (historyRuntime(row.id) !== "codex" || handoffs?.[row.id]?.parent)
        && ![row.name, row.preview, row.cwd, project.name].some((v) => v?.toLowerCase().includes(search))) continue;
      if (pins.has(row.id)) pinnedRows.set(row.id, row);
      else project.threads.push(row);
    }
  }
  const available = catalog.visible.map(group);
  const other = group(catalog.other);
  const displayed = available.filter((p) => p.threads.length || (!search && !archived &&
    (p.favorite || p.pinned || (p.registered && !edits.hiddenProjects[p.id]))));
  const rest = displayed.filter((p) => archived || !p.pinned);
  if (other.threads.length) rest.push(other);
  return {
    pinned: archived ? [] : displayed.filter((p) => p.pinned),
    projects: rest,
    pinnedThreads: pinnedThreads.map((id) => pinnedRows.get(id)).filter(Boolean),
    destinations: [...available, other],
    location,
  };
}
