// Resolve hidden entries from persisted IDs even when their runtime is disabled.
export function removedProjects(catalog, edits, basename, agentLabel) {
  return Object.keys(edits.hiddenProjects).flatMap((id) => {
    const shared = id.startsWith("shared:");
    const p = catalog.resolve(shared ? id.slice(7) : id);
    const cwd = p?.path || id.match(/^(?:kimi|claude|antigravity):cwd:(.+)$/)?.[1] || "";
    const name = edits.projectNames[id] || p?.name || basename(cwd);
    if (!name) return [];
    const title = shared ? name : `${name} · ${agentLabel(id)}`;
    return [{ id, title, cwd }];
  }).sort((a, b) => a.title.localeCompare(b.title));
}

export function archiveRows(catalog, threads, runtime, visibility, edits, t, basename) {
  const grouped = [];
  for (const row of threads) {
    const status = visibility[row.id];
    if (status === "removed" || (!row.nativeArchive && status !== "archived")) continue;
    let project = catalog.projectFor(row, true);
    // Codex worktrees can live outside the original project root.
    if (runtime === "codex" && project === catalog.other && !edits.moves[row.id] && !edits.workspaces?.[row.id]) {
      const leaf = row.cwd.match(/[\\/]\.codex[\\/]worktrees[\\/](?:[^\\/]+[\\/])?([^\\/]+)$/)?.[1];
      if (leaf) {
        project = catalog.ordered.find((p) =>
          p.rootPaths.some((root) => basename(root) && leaf.startsWith(basename(root)))) || project;
      }
    }
    grouped.push({
      ...row, title: edits.threadNames[row.id] || row.name || t("New chat"),
      project: {
        id: project.id, path: project.path,
        name: project === catalog.other ? t("Other chats") : project.rootPaths.length > 1
          ? `${project.name} · ${t("{count} repositories", { count: project.rootPaths.length })}` : project.name,
      },
    });
  }
  return grouped;
}

export function historyProjects(rows) {
  const options = new Map();
  const seen = new Set();
  const repeated = new Set();
  for (const { project: p } of rows) {
    if (!p || options.has(p.id)) continue;
    if (seen.has(p.name)) repeated.add(p.name);
    seen.add(p.name);
    options.set(p.id, p);
  }
  for (const [id, p] of options) {
    if (repeated.has(p.name)) options.set(id, { ...p, label: `${p.name} · ${p.path || id}` });
  }
  return options;
}

// Group by stable project ID before slicing. Counts refer to the entire search result.
export function historyPage(rows, query, projectId, requestedPage, pageSize = 40) {
  const term = query.trim().toLowerCase();
  const groups = new Map();
  let count = 0;
  for (const row of rows) {
    const id = row.project?.id || "";
    if (projectId && projectId !== id) continue;
    if (term && ![row.title, row.cwd, row.project?.name, row.project?.path]
      .some((text) => text?.toLowerCase().includes(term))) continue;
    if (!groups.has(id)) groups.set(id, { project: row.project, rows: [] });
    groups.get(id).rows.push(row);
    count++;
  }
  const pages = Math.max(1, Math.ceil(count / pageSize));
  const page = Math.min(requestedPage, pages - 1);
  const start = page * pageSize;
  const end = Math.min(start + pageSize, count);
  let offset = 0;
  const visible = [];
  for (const { project, rows: list } of groups.values()) {
    if (offset >= end) break;
    if (offset + list.length > start) {
      visible.push({
        project, count: list.length,
        rows: list.slice(Math.max(0, start - offset), end - offset),
      });
    }
    offset += list.length;
  }
  return { visible, count, pages, page, start, end };
}
