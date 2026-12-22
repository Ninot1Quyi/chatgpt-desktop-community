import { isPathInside } from "@app/lib/time.js";
import { externalProjectId, normalizeProjectPath } from "@modules/agent-runtimes";
import { historyRuntime } from "./chat-history.mjs";

export function canMoveChat(threadId, project) {
  return !!threadId && !!project && historyRuntime(threadId) === project.runtime;
}

// A move changes grouping only. Never replace the working directory of a session.
export function moveTarget(project) {
  return {
    id: project.id,
    ...(project.kind === "external" && project.id.startsWith(`${project.runtime}:cwd:`)
      ? { path: project.path } : {}),
  };
}

function closestProject(projects, cwd) {
  let best;
  let length = -1;
  for (const project of projects) {
    for (const root of project.rootPaths) {
      if (root && root.length > length && isPathInside(cwd, root)) {
        best = project;
        length = root.length;
      }
    }
  }
  return best;
}

export function createProjectLookup(runtime, gs, edits) {
  const codex = runtime === "codex";
  const projects = new Map();
  const local = gs?.["local-projects"] || {};
  const remote = gs?.["remote-projects"] || [];
  const names = edits.projectNames;
  const makeProject = (id, kind, name, path, rootPaths = [], hostName = null) => {
    if (!projects.has(id)) {
      projects.set(id, {
        id, runtime, kind, name: names[id] || name, path, rootPaths, hostName, threads: [],
      });
    }
    return projects.get(id);
  };
  for (const [id, project] of Object.entries(local)) {
    const roots = project.rootPaths || [];
    if (!codex && !roots.length) continue;
    makeProject(codex ? id : externalProjectId(runtime, "", id), codex ? "local" : "external",
      project.name || "Project", roots[0] || "", roots);
  }
  const roots = [...projects.values()];
  if (codex) {
    const hosts = new Map((gs?.["codex-managed-remote-connections"] || []).map((h) => [h.hostId, h.displayName]));
    for (const p of remote) {
      if (p?.id) makeProject(p.id, "remote", p.label || p.remotePath || "Remote", p.remotePath || "", [], hosts.get(p.hostId));
    }
  }
  const other = makeProject(codex ? "codex:other-chats" : `${runtime}:other`, "virtual", "Other chats", "");
  function fromDirectory(cwd) {
    const path = normalizeProjectPath(cwd);
    if (!path) return other;
    return makeProject(externalProjectId(runtime, path), "external", path.split("/").at(-1), path, [path]);
  }

  function projectFor(row) {
    const move = edits.moves[row.id];
    const assignment = codex && gs?.["thread-project-assignments"]?.[row.id]?.projectId;
    const source = projects.get(assignment) || closestProject(roots, row.cwd)
      || (codex ? other : fromDirectory(row.cwd));
    // Keep a moved-to directory available even if its last native session disappears.
    if (!codex && move?.path && move.id === externalProjectId(runtime, move.path)) fromDirectory(move.path);
    return projects.get(move?.id) || source;
  }
  return { projects, other, projectFor };
}

// Only resolve hidden projects when the corresponding settings tab is open.
export function removedSidebarProjects(runtime, gs, edits, threads) {
  const hidden = Object.keys(edits.hiddenProjects).filter((id) =>
    edits.hiddenProjects[id] && historyRuntime(id) === runtime);
  if (!hidden.length) return [];
  const { projects, other, projectFor } = createProjectLookup(runtime, gs, edits);
  const removed = [];
  const prefix = `${runtime}:cwd:`;
  if (runtime !== "codex" && hidden.some((id) => id.startsWith(prefix))) {
    for (const row of threads) {
      if (historyRuntime(row.id) === runtime) projectFor(row);
    }
  }
  for (const id of hidden) {
    const project = projects.get(id);
    if (project && project !== other) removed.push(project);
    else if (runtime !== "codex" && id.startsWith(prefix)) {
      // A directory may have no active sessions left after an archive.
      const path = id.slice(prefix.length);
      removed.push({ id, runtime, path, name: edits.projectNames[id] || path.split("/").at(-1) || path });
    }
  }
  return removed.sort((a, b) => a.name.localeCompare(b.name));
}

export function buildSidebarProjects(runtime, threads, gs, edits, pinnedProjects, pinnedThreads, query = "") {
  const { projects, other, projectFor: assignedProject } = createProjectLookup(runtime, gs, edits);
  // Removing a project only changes where its chats appear in the sidebar.
  function projectFor(row) {
    const project = assignedProject(row);
    return edits.hiddenProjects[project.id] ? other : project;
  }

  const codex = runtime === "codex";
  const pinned = new Set(pinnedThreads);
  const location = new Map();
  const pinnedRows = new Map();
  const search = query.toLowerCase().trim();
  for (const original of threads) {
    if (historyRuntime(original.id) !== runtime) continue;
    const name = edits.threadNames[original.id];
    const row = name ? { ...original, name } : original;
    const project = projectFor(row);
    location.set(row.id, project);
    if (search && ![row.name, row.preview, row.cwd].some((value) => value?.toLowerCase().includes(search))) continue;
    if (pinned.has(row.id)) pinnedRows.set(row.id, row);
    else project.threads.push(row);
  }

  const ordered = [...new Set([...(codex ? gs?.["project-order"] || [] : []), ...projects.keys()])]
    .map((id) => projects.get(id)).filter((project) => project && project !== other);
  const available = ordered.filter((p) => !edits.hiddenProjects[p.id]);
  const pinnedIds = new Set(pinnedProjects);
  const byRecency = (a, b) => (b.updatedAt || 0) - (a.updatedAt || 0);
  for (const project of projects.values()) project.threads.sort(byRecency);
  const rest = available.filter((p) => !pinnedIds.has(p.id) && (codex || p.threads.length));
  if (!codex) rest.sort((a, b) => byRecency(a.threads[0], b.threads[0]));
  if (other.threads.length) rest.push(other);
  return {
    pinned: pinnedProjects.map((id) => projects.get(id))
      .filter((p) => p && p !== other && !edits.hiddenProjects[p.id]),
    projects: rest,
    chats: other.threads,
    destinations: [...available, other],
    location, projectFor, pinnedThreads: pinnedRows,
  };
}
