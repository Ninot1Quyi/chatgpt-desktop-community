import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { buildSync } from "esbuild";
import { rendererAliases, resolveTarget } from "../build/targets.mjs";
import { archivedHistory } from "../modules/projects-navigation/renderer/chat-history.mjs";
import { historyPage } from "../modules/settings/renderer/sections/history-list.mjs";

const bundle = buildSync({
  entryPoints: ["modules/projects-navigation/renderer/sidebar-projects.mjs"],
  alias: rendererAliases(resolveTarget("win32-x64")),
  bundle: true,
  write: false,
  platform: "node",
  packages: "external",
  loader: { ".css": "empty", ".svg": "empty" },
}).outputFiles[0].text;
const module = { exports: {} };
runInNewContext(bundle, { module, require: createRequire(import.meta.url), window: {} });
const { buildSidebarProjects, canMoveChat, createProjectLookup, moveTarget, removedSidebarProjects } = module.exports;
const gs = {
  "local-projects": {
    a: { name: "Workspace", rootPaths: ["C:/Workspace"] },
    b: { name: "Design", rootPaths: ["C:/Workspace/Design"] },
  },
  "project-order": ["b", "a"],
};
const defaults = { projectNames: {}, threadNames: {}, moves: {}, hiddenProjects: {} };

test("moving chats respects explicit Other chats, nested roots and original assignments", () => {
  const state = { ...gs, "thread-project-assignments": { original: { projectId: "a" } } };
  const rows = ["original", "nested", "moved", "free"].map((id) => ({ id, cwd: "C:/Workspace/Design/docs" }));
  const edits = { ...defaults, moves: { moved: { id: "a" }, free: { id: "codex:other-chats" } } };
  const group = buildSidebarProjects("codex", rows, state, edits, [], []);
  assert.deepEqual(rows.map(({ id }) => group.location.get(id).id), ["a", "b", "a", "codex:other-chats"]);
  assert.equal(group.chats[0].id, "free");
  assert.equal(rows[2].cwd, "C:/Workspace/Design/docs");
  assert.equal(state["thread-project-assignments"].moved, undefined);
});

test("removing a pinned project preserves all chats, and restoration preserves pins and names", () => {
  const rows = ["first", "second"].map((id) => ({ id, cwd: "C:/Workspace" }));
  const edits = { ...defaults, projectNames: { a: "Client" }, hiddenProjects: { a: true } };
  const group = buildSidebarProjects("codex", rows, gs, edits, ["a"], ["first"]);
  assert.equal(group.pinned.length, 0);
  assert.equal(removedSidebarProjects("codex", gs, edits, rows)[0].name, "Client");
  assert.equal(group.pinnedThreads.get("first").id, "first");
  assert.deepEqual(Array.from(group.chats, (chat) => chat.id), ["second"]);
  const restored = buildSidebarProjects("codex", rows, gs, { ...edits, hiddenProjects: {} }, ["a"], ["first"]);
  assert.equal(restored.pinned[0].name, "Client");
  assert.equal(restored.pinned[0].threads[0].id, "second");
  assert.equal(gs["local-projects"].a.name, "Workspace");
});

test("the removed projects list only restores the selected agent's projects and standalone directories", () => {
  const hiddenProjects = { a: true, "kimi:project:a": true, "claude:cwd:/notes": true };
  const edits = { ...defaults, hiddenProjects };
  const ids = (runtime) => Array.from(removedSidebarProjects(runtime, gs, edits, []), (row) => row.id);
  assert.deepEqual(ids("codex"), ["a"]);
  assert.deepEqual(ids("kimi"), ["kimi:project:a"]);
  assert.deepEqual(ids("claude"), ["claude:cwd:/notes"]);
  delete hiddenProjects["kimi:project:a"];
  assert.deepEqual(ids("kimi"), []);
  assert.deepEqual(ids("codex"), ["a"]);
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
  const catalog = createProjectLookup("kimi", {}, edits);
  const archived = rows.map((row) => ({ ...row, project: catalog.projectFor(row) }));
  assert.equal(historyPage(archived, "", "", 0).visible.length, 6);
  assert.equal(historyPage(archived, "client", ids[0], 0).count, 1);
  assert.equal(historyPage(archived, "", ids[1], 0).visible[0].project.path, sessions[1].cwd);
  assert.equal(removedSidebarProjects("kimi", {}, edits, []).length, 6);
  const sidebar = buildSidebarProjects("kimi", sessions, {}, edits, [], []);
  assert.equal(sidebar.chats.length, 6);
  assert.equal(sidebar.projectFor(sessions[0]).kind, "virtual");
});

test("archive grouping honors explicit moves into hidden projects and Other chats for each agent", () => {
  for (const runtime of ["kimi", "claude", "codex"]) {
    const prefix = runtime === "codex" ? "" : `${runtime}:`;
    const target = runtime === "codex" ? "b" : `${runtime}:project:b`;
    const other = runtime === "codex" ? "codex:other-chats" : `${runtime}:other`;
    const edits = {
      ...defaults, hiddenProjects: { [target]: true },
      moves: { [prefix + "moved"]: { id: target }, [prefix + "free"]: { id: other } },
    };
    const catalog = createProjectLookup(runtime, gs, edits);
    const lookup = (id) => catalog.projectFor({ id: prefix + id, cwd: "C:/Workspace" }).id;
    assert.equal(lookup("moved"), target);
    assert.equal(lookup("free"), other);
  }
});

test("agent names, pins and move targets stay separate even for identical source paths", () => {
  const rows = ["claude:1", "kimi:1"].map((id) => ({ id, name: "Original", cwd: "C:/Workspace" }));
  const edits = {
    ...defaults,
    projectNames: { "claude:project:b": "Design notes" },
    threadNames: { "claude:1": "Review" },
    moves: { "claude:1": { id: "claude:project:b" } },
  };
  const claude = buildSidebarProjects("claude", rows, gs, edits, [], [], "review");
  const kimi = buildSidebarProjects("kimi", rows, gs, edits, [], []);
  assert.equal(claude.projects[0].name, "Design notes");
  assert.equal(claude.projects[0].threads[0].name, "Review");
  assert.equal(claude.location.size, 1);
  assert.equal(kimi.projects[0].name, "Workspace");
  assert.equal(kimi.projects[0].threads[0].name, "Original");
  assert.equal(canMoveChat("kimi:1", claude.projects[0]), false);
  assert.equal(canMoveChat("claude:1", claude.projects[0]), true);
  assert.equal(rows[0].name, "Original");
});

test("external moves survive the loss of the destination's last native chat", () => {
  const rows = [{ id: "kimi:1", cwd: "/src" }, { id: "kimi:2", cwd: "/dest" }];
  const before = buildSidebarProjects("kimi", rows, {}, defaults, [], []);
  const edits = { ...defaults, moves: { "kimi:1": moveTarget(before.location.get("kimi:2")) } };
  const after = buildSidebarProjects("kimi", rows.slice(0, 1), {}, edits, [], []);
  assert.equal(after.location.get("kimi:1").path, "/dest");
  assert.equal(after.projects.length, 1);
});
