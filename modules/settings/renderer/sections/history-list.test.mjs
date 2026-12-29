import test from "node:test";
import assert from "node:assert/strict";
import { archiveRows, historyPage, historyProjects, removedProjects } from "./history-list.mjs";

test("archives page after filtering and never combine same-name projects", () => {
  const a = { id: "a", name: "App", path: "/left/App" };
  const b = { id: "b", name: "App", path: "/right/App" };
  const rows = Array.from({ length: 125 }, (_, index) => ({
    id: index, project: index % 2 ? a : b, title: `Review ${index}`,
  }));
  const page = historyPage(rows, "", "", 1);
  assert.equal(page.count, 125);
  assert.equal(page.visible[0].count, 63);
  assert.equal(page.visible[1].count, 62);
  assert.equal(page.visible[0].rows.length, 23);
  assert.equal(page.visible[1].rows.length, 17);
  assert.equal(historyPage(rows, "LEFT", "", 0).count, 62);
  assert.equal(historyPage(rows, "review 124", "a", 0).count, 0);
  assert.equal(historyPage(rows, "review 124", "b", 0).visible[0].rows[0].id, 124);
});

test("removing the last project on a page falls back to a populated page", () => {
  const rows = Array.from({ length: 40 }, (_, id) => ({ id, title: String(id) }));
  const result = historyPage(rows, "", "", 1);
  assert.equal(result.page, 0);
  assert.equal(result.visible[0].rows.length, 40);
  assert.deepEqual(historyPage([], "", "", 1).visible, []);
});

test("archive labels separate repeated project names and keep worktree overrides", () => {
  const roots = ["/left/App", "/right/App"].map((path) => ({ id: path, name: "App", rootPaths: [path], path }));
  const other = { id: "other", name: "Other" };
  const catalog = { other, ordered: roots, projectFor: (row) => row.project || other };
  const rows = [
    { id: "native", cwd: "/u/.codex/worktrees/123/App-preview", nativeArchive: true },
    { id: "local", cwd: "/right/App", name: "old", project: roots[1] },
    { id: "moved", cwd: "/u/.codex/worktrees/123/App-preview", nativeArchive: true },
    { id: "gone", cwd: "/u", nativeArchive: true },
    { id: "restored", cwd: "/left/App" },
  ];
  const visible = archiveRows(catalog, rows, "codex", { local: "archived", gone: "removed" },
    { moves: { moved: "other" }, threadNames: { local: "new" } }, (s) => s, (p) => p.split("/").pop());
  assert.deepEqual(visible.map((row) => row.id), ["native", "local", "moved"]);
  assert.equal(visible[0].project.id, "/left/App");
  assert.equal(visible[1].title, "new");
  assert.equal(visible[2].project.id, "other");
  const labels = historyProjects(visible);
  assert.equal(labels.get("/left/App").label, "App · /left/App");
  assert.equal(labels.get("/right/App").label, "App · /right/App");
  assert.equal(labels.get("other").name, "Other chats");
});

test("removed projects retain their persisted IDs without a current host record", () => {
  const catalog = { resolve: (id) => id === "abc" ? { name: "App", path: "/App" } : null };
  const edits = { hiddenProjects: { "shared:abc": true, "kimi:cwd:/tmp/Code": true }, projectNames: {} };
  assert.deepEqual(removedProjects(catalog, edits, (p) => p.split("/").pop(), () => "Kimi Code"), [
    { id: "shared:abc", title: "App", cwd: "/App" },
    { id: "kimi:cwd:/tmp/Code", title: "Code · Kimi Code", cwd: "/tmp/Code" },
  ]);
});
