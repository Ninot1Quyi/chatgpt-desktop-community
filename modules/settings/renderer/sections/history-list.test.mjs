import test from "node:test";
import assert from "node:assert/strict";
import { historyPage } from "./history-list.mjs";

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
