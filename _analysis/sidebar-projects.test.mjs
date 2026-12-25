import assert from "node:assert/strict";
import test from "node:test";
import {
  buildSidebarProjects, createProjectCatalog, lastAgent, moveTarget, selectProjectCatalog,
} from "../modules/projects-navigation/renderer/sidebar-projects.mjs";
import { archivedHistory } from "../modules/projects-navigation/renderer/chat-history.mjs";
import { historyPage } from "../modules/settings/renderer/sections/history-list.mjs";

const gs = {
  "local-projects": {
    a: { name: "Workspace", rootPaths: ["C:/Workspace"] },
    b: { name: "Design", rootPaths: ["C:/Workspace/Design"] },
  },
  "project-order": ["b", "a"],
};
const defaults = { projectNames: {}, threadNames: {}, moves: {}, hiddenProjects: {} };

function build(rows, options = {}) {
  const state = {
    gs, sidebarEdits: defaults, claudeThreads: rows.filter((r) => r.id.startsWith("claude:")),
    kimiThreads: rows.filter((r) => r.id.startsWith("kimi:")), ...options,
    projectLayout: { order: [], favorites: [], folders: [], links: [], ...options.projectLayout },
  };
  const catalog = createProjectCatalog(state);
  return { catalog, state, ...buildSidebarProjects(catalog, [rows], state.sidebarEdits,
    options.pinnedThreadIds || [], options.search) };
}

test("moving chats respects explicit Other chats, nested roots and original assignments", () => {
  const state = { ...gs, "thread-project-assignments": { original: { projectId: "a" } } };
  const rows = ["original", "nested", "moved", "free"].map((id) => ({ id, cwd: "C:/Workspace/Design/docs" }));
  const edits = { ...defaults, moves: { moved: { id: "a" }, free: { id: "codex:other-chats" } } };
  const group = build(rows, { gs: state, sidebarEdits: edits });
  assert.deepEqual(rows.map(({ id }) => group.location.get(id).id), ["a", "b", "a", "other"]);
  assert.equal(group.projects.at(-1).threads[0].id, "free");
  assert.equal(rows[2].cwd, "C:/Workspace/Design/docs");
  assert.equal(state["thread-project-assignments"].moved, undefined);
});

test("removing a pinned project preserves all chats, and restoration preserves pins and names", () => {
  const rows = ["first", "second"].map((id) => ({ id, cwd: "C:/Workspace" }));
  const options = { pinnedProjectIds: ["a", "kimi:project:a"], pinnedThreadIds: ["first"] };
  const edits = { ...defaults, projectNames: { a: "Client" }, hiddenProjects: { "shared:a": true } };
  const group = build(rows, { ...options, sidebarEdits: edits });
  assert.equal(group.pinned.length, 0);
  assert.equal(group.catalog.resolve("a").name, "Client");
  assert.equal(group.pinnedThreads[0].id, "first");
  assert.deepEqual(group.projects.at(-1).threads.map((row) => row.id), ["second"]);
  const restored = build(rows, { ...options, sidebarEdits: { ...edits, hiddenProjects: {} } });
  assert.equal(restored.pinned.length, 1);
  assert.equal(restored.pinned[0].name, "Client");
  assert.equal(restored.pinned[0].threads[0].id, "second");
  assert.equal(gs["local-projects"].a.name, "Workspace");
});

test("legacy hidden projects affect only their original agent", () => {
  const rows = ["codex", "kimi:1", "claude:1"].map((id) => ({ id, cwd: "C:/workspace" }));
  const hiddenProjects = { a: true, "kimi:project:a": true };
  const group = build(rows, { sidebarEdits: { ...defaults, hiddenProjects } });
  assert.deepEqual(rows.map((r) => group.location.get(r.id).id), ["other", "other", "a"]);
});

test("hiding all Kimi directories leaves archived projects grouped and filterable, even without active chats", async () => {
  const sessions = Array.from({ length: 6 }, (_, i) => ({
    id: `kimi:${i}`, cwd: `D:/work/Team${i}/App`, runtime: "kimi",
  }));
  const ids = sessions.map((row) => `kimi:cwd:${row.cwd.toLowerCase()}`);
  const edits = {
    ...defaults,
    hiddenProjects: Object.fromEntries(ids.map((id) => [id, true])),
    projectNames: { [ids[0]]: "Client" },
  };
  const entries = Object.fromEntries(sessions.map((row) => [row.id, "archived"]));
  const { rows } = await archivedHistory({ kimiHistoryList: async () => ({ sessions }) }, entries, "kimi");
  const sidebar = build(sessions, { gs: {}, sidebarEdits: edits });
  const catalog = createProjectCatalog({ ...sidebar.state, kimiThreads: [] }, rows);
  const archived = rows.map((row) => ({ ...row, project: catalog.projectFor(row, true) }));
  assert.equal(historyPage(archived, "", "", 0).visible.length, 6);
  assert.equal(historyPage(archived, "client", catalog.resolve(ids[0]).id, 0).count, 1);
  assert.equal(historyPage(archived, "", catalog.resolve(ids[1]).id, 0).visible[0].project.path, sessions[1].cwd);
  assert.equal(sidebar.projects.at(-1).threads.length, 6);
  assert.equal(sidebar.catalog.projectFor(sessions[0]).kind, "virtual");
});

test("all agent sessions keep distinct IDs, names, moves and recent-agent icons in one project", () => {
  const rows = ["claude:1", "kimi:1", "1"].map((id, i) => ({ id, name: "Original", cwd: "c:\\WORKSPACE\\", updatedAt: i }));
  const sidebarEdits = { ...defaults, threadNames: { "claude:1": "Review" } };
  const group = build(rows, { sidebarEdits });
  const p = group.location.get("1");
  assert.equal(p, group.location.get("kimi:1"));
  assert.equal(p, group.location.get("claude:1"));
  assert.equal(p.threads[0].name, "Review");
  assert.equal(p.threads[1].name, "Original");
  assert.equal(rows[0].name, "Original");
  assert.equal(lastAgent("kimi:1", {}), "kimi");
  assert.equal(lastAgent("1", { 1: { hops: [{ runtime: "kimi" }, { runtime: "claude" }] } }), "claude");
  const moved = build(rows, { sidebarEdits: { ...sidebarEdits, moves: { "claude:1": { id: "kimi:project:b" } } } });
  assert.equal(moved.location.get("claude:1").id, "b");
  assert.equal(moved.location.get("kimi:1").id, "a");
  assert.equal(selectProjectCatalog(group.state), selectProjectCatalog({ ...group.state, conversations: {} }));
});

test("link and unlink preserve native roots, explicit assignments, nested roots and distinct same-named folders", () => {
  const state = { ...gs, "thread-project-assignments": { "1": { projectId: "b" } } };
  const rows = [{ id: "1" }, { id: "kimi:1", cwd: "C:/workspace/design/ui" },
    { id: "claude:1", cwd: "/other/Design" }, { id: "kimi:2", cwd: "/other/design" }];
  const links = [{ from: "C:/Workspace", to: "C:/Workspace/Design" }];
  const merged = build(rows, { gs: state, projectLayout: { links, favorites: ["b"] } });
  assert.equal(merged.projects.length, 3);
  assert.equal(merged.projects[0].id, "a");
  assert.equal(merged.projects[0].favorite, true);
  assert.deepEqual(merged.projects[0].rootPaths, ["C:/Workspace", "C:/Workspace/Design"]);
  assert.equal(merged.location.get("1"), merged.location.get("kimi:1"));
  assert.equal(merged.catalog.projectFor(rows[1], true).id, "a");
  assert.notEqual(merged.location.get("claude:1"), merged.location.get("kimi:2"));
  const separate = build(rows, { gs: state });
  assert.equal(separate.location.get("1").id, "b");
  assert.equal(separate.location.get("kimi:1").id, "b");
  assert.deepEqual(gs["local-projects"].a.rootPaths, ["C:/Workspace"]);
});

test("native single and shared workspaces keep separate identities, even if the single was registered first", () => {
  const native = {
    "local-projects": {
      server: { name: "Server", rootPaths: ["C:/Api"] },
      suite: { name: "Product", rootPaths: ["C:/Web", "C:/Api"] },
      mirror: { name: "Duplicate", rootPaths: ["c:/api", "c:/web"] },
    },
    "thread-project-assignments": { a: { projectId: "server" }, b: { projectId: "suite" } },
  };
  const rows = ["a", "b", "kimi:one", "claude:one", "antigravity:legacy"].map((id) => ({ id, cwd: "C:/Api" }));
  const sidebarEdits = { ...defaults, workspaces: { "kimi:one": "suite", "claude:one": "single:c:/api" } };
  const initial = build(rows, { gs: native, sidebarEdits });
  assert.deepEqual(initial.catalog.visible.map((p) => p.name), ["Product"]);
  assert.deepEqual(initial.catalog.resolve("suite").rootPaths, ["C:/Web", "C:/Api"]);
  assert.equal(initial.location.get("a").id, "other");
  assert.equal(initial.location.get("claude:one").id, "other");
  assert.equal(initial.location.get("antigravity:legacy").id, "other");
  const separate = build(rows, { gs: native, sidebarEdits, projectLayout: { standalone: ["C:/API", "c:/api"] } });
  assert.deepEqual(separate.catalog.visible.map((p) => p.id), ["suite", "single:c:/api"]);
  for (const id of ["a", "claude:one", "antigravity:legacy"]) assert.equal(separate.location.get(id).id, "single:c:/api");
  for (const id of ["b", "kimi:one"]) assert.equal(separate.location.get(id).id, "suite");
});

test("favorites take precedence over saved project order without mutating it", () => {
  const order = Object.freeze(["a", "b"]);
  const fav = build([], { projectLayout: { order, favorites: ["b"] } });
  assert.deepEqual(fav.projects.map((p) => p.id), ["b", "a"]);
  assert.deepEqual(build([], { projectLayout: { order } }).projects.map((p) => p.id), ["a", "b"]);
});

test("external moves survive the loss of the destination's last native chat", () => {
  const rows = [{ id: "kimi:1", cwd: "/src" }, { id: "kimi:2", cwd: "/dest" }];
  const before = build(rows, { gs: {} });
  const edits = { ...defaults, moves: { "kimi:1": moveTarget(before.location.get("kimi:2")) } };
  const after = build(rows.slice(0, 1), { gs: {}, sidebarEdits: edits });
  assert.equal(after.location.get("kimi:1").path, "/dest");
  assert.equal(after.projects.length, 1);
});

test("duplicates, pinned rows, hidden projects and search results have only one sidebar location", () => {
  const rows = [
    { id: "kimi:1", name: "Inspection", cwd: "C:/Workspace" },
    { id: "claude:1", name: "Review", cwd: "C:/Workspace" },
    { id: "codex", name: "Other", cwd: "" },
  ];
  const { catalog } = build(rows);
  const group = buildSidebarProjects(catalog, [rows, rows], defaults, ["claude:1"]);
  assert.equal(group.location.size, 3);
  assert.deepEqual(group.pinnedThreads.map((r) => r.id), ["claude:1"]);
  assert.deepEqual(group.location.get("kimi:1").threads.map((r) => r.id), ["kimi:1"]);
  const filtered = buildSidebarProjects(catalog, [rows.slice(0, 2)], defaults, [], "rev");
  assert.equal(filtered.projects.length, 1);
  assert.equal(filtered.projects[0].threads[0].id, "claude:1");
  const archived = buildSidebarProjects(catalog, [[]], defaults, [], "", true);
  assert.deepEqual(archived.projects, []);
  assert.deepEqual(archived.pinned, []);
});

test("an inferred home folder never becomes a project and remote assignments stay on their own host", () => {
  const state = {
    ...gs,
    "remote-projects": [{ id: "server", label: "Workspace", remotePath: "C:/Workspace" }],
    "thread-project-assignments": { remote: { projectId: "server" } },
  };
  const rows = [{ id: "kimi:1", cwd: "C:/Users/demo" }, { id: "remote", cwd: "C:/Workspace" }];
  const group = build(rows, { gs: state, appInfo: { home: "c:\\users\\Demo" }, pinnedProjectPaths: ["C:/WORKSPACE"] });
  assert.equal(group.location.get("kimi:1").kind, "virtual");
  assert.equal(group.location.get("remote").kind, "remote");
  assert.equal(group.pinned[0].id, "a");
});
