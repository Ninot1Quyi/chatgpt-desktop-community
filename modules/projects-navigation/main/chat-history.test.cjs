const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { filterCodexPage, registerChatHistory } = require("./chat-history.cjs");

function tempHome(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "community-chat-test-"));
  t.after(() => fs.rmSync(dir, { force: true, recursive: true }));
  return dir;
}

test("Codex list excludes stale local rollouts, keeps remote and fileless sessions and retains the cursor", async (t) => {
  const home = tempHome(t);
  const active = path.join(home, "sessions", "active.jsonl");
  const archived = path.join(home, "archived_sessions", "archived.jsonl");
  for (const file of [active, archived]) {
    fs.mkdirSync(path.dirname(file));
    fs.writeFileSync(file, "");
  }
  const data = [
    { id: "active", path: path.toNamespacedPath(active) },
    { id: "deleted", path: path.toNamespacedPath(active + ".missing") },
    { id: "moved", path: archived },
    { id: "remote", path: path.join(home, "sessions-other", "remote.jsonl") },
    { id: "new" },
    { id: "archived", archived: true },
  ];
  const page = await filterCodexPage({ data, nextCursor: "next" }, home, false);
  assert.deepEqual(page.data.map((item) => item.id), ["active", "remote", "new"]);
  assert.equal(page.nextCursor, "next");
  const archive = await filterCodexPage({ data: [data[1], data[2]] }, home, true);
  assert.deepEqual(archive.data, [data[2]]);
});

test("local chat state survives restart and edits from separate windows without storing message text", (t) => {
  const home = tempHome(t);
  const broadcast = t.mock.fn();
  function start() {
    const handlers = {};
    registerChatHistory({
      userDataPath: home, broadcast,
      ipcMain: { handle: (channel, fn) => { handlers[channel] = fn; } },
    });
    return {
      read: handlers["chat-history:read"],
      set: (threadId, status) => handlers["chat-history:set"](null, { threadId, status, title: "private" }),
    };
  }
  const first = start();
  first.set("claude:same", "archived");
  first.set("kimi:same", "removed");
  first.set("same", "archived");
  assert.equal(broadcast.mock.callCount(), 3);
  const next = start();
  assert.deepEqual(next.read().entries, { "claude:same": "archived", "kimi:same": "removed", same: "archived" });
  next.set("same", "visible");
  assert.throws(() => next.set("same", "invalid"));
  assert.deepEqual(start().read().entries, { "claude:same": "archived", "kimi:same": "removed" });
});
