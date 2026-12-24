// Windows histories can mix drive casing and separators. Keep distinct POSIX
// directories distinct, and never identify a project by its display name.
export function rootKey(path) {
  if (typeof path !== "string") return "";
  const key = path.replace(/\\/g, "/").replace(/([^/])\/{2,}/g, "$1/").replace(/\/+$/, "");
  return /^(?:[a-z]:|\/\/)/i.test(key) ? key.toLowerCase() : key;
}

const other = { id: "other", kind: "virtual", name: "Other chats", path: "", rootPaths: [] };

export function closest(roots, key) {
  while (key) {
    const match = roots.get(key);
    if (match) return match;
    const slash = key.lastIndexOf("/");
    if (slash <= 0) break;
    key = key.slice(0, slash);
  }
}

// Resolve the same registered roots for the sidebar and agent launches.
// Inferred history folders and display-only moves never grant workspace access.
export function createProjectIndex(gs, layout) {
  const byId = new Map();
  const roots = new Map();
  const projects = new Set();
  const resolve = (id) => byId.get(id);
  const addAlias = (p, id) => {
    if (byId.has(id)) return;
    byId.set(id, p);
    p.aliases.push(id);
  };
  function merge(owner, child) {
    if (!child || owner === child) return;
    for (const id of child.aliases) byId.set(id, owner);
    owner.aliases.push(...child.aliases);
    for (const path of child.rootPaths) {
      roots.set(rootKey(path), owner);
      owner.rootPaths.push(path);
    }
    owner.links.push(...child.links);
    projects.delete(child);
  }
  function addRoot(p, path) {
    const key = rootKey(path);
    if (!key) return;
    if (roots.has(key)) return merge(p, roots.get(key));
    p.rootPaths.push(path);
    roots.set(key, p);
    addAlias(p, `folder:${key}`);
    for (const agent of ["claude", "kimi", "antigravity"]) addAlias(p, `${agent}:cwd:${key.toLowerCase()}`);
  }
  function make(id, name, kind = "local") {
    const p = { id, kind, name, aliases: [], links: [], rootPaths: [] };
    projects.add(p);
    addAlias(p, id);
    return p;
  }
  function directory(path) {
    const key = rootKey(path);
    if (!key) return;
    if (roots.has(key)) return roots.get(key);
    const p = make(`folder:${key}`, path.replace(/\\/g, "/").split("/").filter(Boolean).at(-1) || path);
    addRoot(p, path);
    return p;
  }

  for (const [id, native] of Object.entries(gs?.["local-projects"] || {})) {
    const paths = Array.isArray(native?.rootPaths) ? native.rootPaths : [];
    const p = paths.map((path) => roots.get(rootKey(path))).find(Boolean) || make(id, native?.name || "Project");
    for (const alias of [id, `kimi:project:${id}`, `claude:project:${id}`, `antigravity:project:${id}`]) addAlias(p, alias);
    for (const path of paths) addRoot(p, path);
  }
  const hosts = new Map((gs?.["codex-managed-remote-connections"] || []).map((h) => [h.hostId, h.displayName]));
  for (const remote of gs?.["remote-projects"] || []) {
    if (!remote?.id) continue;
    const p = make(remote.id, remote.label || remote.remotePath || "Remote", "remote");
    p.hostName = hosts.get(remote.hostId);
    p.path = remote.remotePath || "";
  }
  for (const id of ["other", "codex:other-chats", "kimi:other", "claude:other", "antigravity:other"]) byId.set(id, other);
  for (const path of Array.isArray(layout?.folders) ? layout.folders : []) directory(path);
  for (const link of Array.isArray(layout?.links) ? layout.links : []) {
    const owner = directory(link?.from);
    const child = directory(link?.to);
    if (!owner || !child || owner === child) continue;
    merge(owner, child);
    owner.links.push(link);
  }
  return { projects, roots, resolve, other, directory };
}
