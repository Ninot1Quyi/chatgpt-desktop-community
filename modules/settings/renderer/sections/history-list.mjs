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
