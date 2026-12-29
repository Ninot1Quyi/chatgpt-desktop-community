// Windows histories can mix drive casing and separators. Keep distinct POSIX
// directories distinct, and never identify a project by its display name.
export function rootKey(path) {
  if (typeof path !== "string") return "";
  const key = path.replace(/\\/g, "/").replace(/([^/])\/{2,}/g, "$1/").replace(/\/+$/, "");
  return /^(?:[a-z]:|\/\/)/i.test(key) ? key.toLowerCase() : key;
}

const other = { id: "other", kind: "virtual", name: "Other chats", path: "", rootPaths: [] };
export const singleId = (path) => `single:${rootKey(path)}`;
const folderName = (path) => path.replace(/\\/g, "/").split("/").filter(Boolean).at(-1) || path;

export function closestKey(roots, key) {
  while (key) {
    if (roots.has(key)) return key;
    const slash = key.lastIndexOf("/");
    if (slash <= 0) break;
    key = key.slice(0, slash);
  }
}

export function closest(roots, key) {
  return roots.get(closestKey(roots, key));
}

// Resolve the same registered roots for the sidebar and agent launches.
// Inferred history folders and display-only moves never grant workspace access.
export function createProjectIndex(gs, layout) {
  const byId = new Map();
  const roots = new Map();
  const projects = new Set();
  const nativeSingles = new Map();
  const ambiguous = new Set();
  const resolve = (id) => byId.get(id);
  const addAlias = (p, id) => {
    if (byId.has(id)) return;
    byId.set(id, p);
    p.aliases.push(id);
  };
  function merge(owner, child) {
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
    if (!key || p.rootPaths.some((dir) => rootKey(dir) === key)) return;
    p.rootPaths.push(path);
    if (roots.has(key)) {
      ambiguous.add(key);
      return;
    }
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
    const p = make(`folder:${key}`, folderName(path));
    addRoot(p, path);
    return p;
  }

  // Sharing one directory does not make two native workspaces equivalent.
  // Prefer the multi-root project's own name, ID and primary over a member's.
  const sets = new Map();
  const members = new Set();
  const entries = Object.entries(gs?.["local-projects"] || {}).map(([id, native]) => {
    const paths = Array.isArray(native?.rootPaths) ? native.rootPaths.filter(rootKey) : [];
    const keys = [...new Set(paths.map(rootKey))].sort();
    if (keys.length > 1) for (const key of keys) members.add(key);
    return { id, native, paths, keys };
  });
  for (const { id, native, paths, keys } of entries) {
    if (keys.length === 1) {
      nativeSingles.set(id, paths[0]);
      if (members.has(keys[0])) {
        ambiguous.add(keys[0]);
        continue;
      }
    }
    const signature = JSON.stringify(keys);
    const p = sets.get(signature) || make(id, native?.name || "Project");
    if (keys.length) sets.set(signature, p);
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
    const owner = link?.projectId ? resolve(link.projectId) : directory(link?.from);
    if (!owner || !owner.rootPaths.some((path) => rootKey(path) === rootKey(link.from))) continue;
    const child = directory(link?.to);
    if (!child || owner.rootPaths.some((path) => rootKey(path) === rootKey(link.to))) continue;
    if (child.rootPaths.length > 1) addRoot(owner, link.to);
    else merge(owner, child);
    owner.links.push(link);
  }
  // A separately added member never replaces the default group at this path.
  for (const path of Array.isArray(layout?.standalone) ? layout.standalone : []) {
    const owner = directory(path);
    if (!owner || owner.rootPaths.length < 2 || resolve(singleId(path))) continue;
    const p = make(singleId(path), folderName(path));
    p.rootPaths.push(path);
    p.standalone = true;
  }
  for (const [id, path] of nativeSingles) {
    const p = resolve(singleId(path));
    if (p) addAlias(p, id);
  }
  function single(path) {
    const p = roots.get(rootKey(path));
    return p?.rootPaths.length === 1 ? p : resolve(singleId(path));
  }
  function workspace(id) {
    if (typeof id !== "string") return;
    if (id.startsWith("single:")) return single(id.slice(7));
    const p = resolve(id);
    // A former project ID may now be a display alias of a different group.
    return p?.id === id ? p : undefined;
  }
  return { projects, roots, resolve, other, directory, single, workspace, ambiguous, nativeSingles };
}

// Derive workspace grants from the authoritative index. The host passes
// freshly loaded project data and independently verifies absolute directories.
export function workspaceDirectories({ gs, layout, cwd, projectId }) {
  if (projectId === null || (typeof projectId === "string" && projectId.startsWith("single:"))) return [];
  const index = createProjectIndex(gs, layout);
  const key = rootKey(cwd);
  const project = projectId === undefined ? closest(index.roots, key) : index.workspace(projectId);
  if (projectId !== undefined && !project?.rootPaths.some((dir) =>
    key === rootKey(dir) || key.startsWith(rootKey(dir) + "/"))) {
    throw new Error("The selected workspace has changed. Select the project again.");
  }
  if (!project || project.rootPaths.length < 2) return [];
  return project.rootPaths.filter((dir) => rootKey(dir) !== key);
}
