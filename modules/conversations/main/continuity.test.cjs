const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { createJournal } = require("./continuity.cjs");

const begin = { root: "original", action: "begin", pending: { runtime: "kimi", inputDigest: 42, text: "private" }, operation: "op" };
const link = { revision: "v1" };

async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "community-journal-test-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return { dir, journal: createJournal(dir) };
}

test("only one window reserves a head and a stale view cannot overwrite a receipt", async (t) => {
  const { journal, dir } = await fixture(t);
  const [one, two] = await Promise.allSettled([journal.apply(1, begin), journal.apply(2, { ...begin, operation: "other" })]);
  assert.equal(one.status, "fulfilled");
  assert.match(two.reason.message, /already in progress/);
  await assert.rejects(journal.apply(2, { ...begin, action: "commit", link }), /Outdated/);
  await journal.apply(1, { ...begin, action: "accept", link });
  await assert.rejects(journal.apply(2, { ...begin, revision: "v1" }), /already in progress/);
  await journal.apply(1, { ...begin, action: "commit", link: { revision: "v2" } });
  await assert.rejects(journal.apply(2, begin), /another window/);
  assert.equal((await createJournal(dir).apply(2, { action: "read" })).original.revision, "v2");
});

test("crashes retain uncertainty without duplicating message bodies or replaying requests", async (t) => {
  const { dir, journal } = await fixture(t);
  await journal.apply(1, begin);
  const folder = path.join(dir, "conversation-links-v2");
  const file = (await fs.readdir(folder))[0];
  assert.doesNotMatch(await fs.readFile(path.join(folder, file), "utf8"), /private/);
  const restart = createJournal(dir);
  assert.deepEqual(await restart.apply(2, begin), { unresolved: "op" });
  await restart.apply(2, { ...begin, action: "release" });
  await restart.apply(2, { ...begin, operation: "second" });
  restart.disconnect(2);
  assert.deepEqual(await restart.apply(1, begin), { unresolved: "second" });
});
