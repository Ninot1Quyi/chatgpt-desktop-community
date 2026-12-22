import assert from "node:assert/strict";
import test from "node:test";

import {
  archivedHistory,
  createPinnedPatch,
  createProjectOrderPatch,
  createProjectsNavigationState,
  createReorderedIdsPatch,
  createThreadProjectAssignmentPatch,
  mostRecentThreadId,
  sameNavLocation,
  sidebarExpandedRuntime,
  sidebarRuntimeOrder,
  togglePinnedId,
} from "./state.js";

test("sidebar favorites respect the manual order inside each group and never mutate it", () => {
  const order = Object.freeze(["kimi", "codex", "claude"]);
  assert.deepEqual(sidebarRuntimeOrder(order, ["claude", "kimi"]), ["kimi", "claude", "codex"]);
  assert.deepEqual(sidebarRuntimeOrder(order, ["codex"]), ["codex", "kimi", "claude"]);
  assert.deepEqual(sidebarRuntimeOrder(order, [...order].reverse()), order);
  assert.deepEqual(sidebarRuntimeOrder(order, []), ["kimi", "codex", "claude"]);
});

test("archives use original records, skip missing pages and never merge IDs across providers", async () => {
  const api = {
    async rpc(method, { archived, cursor }) {
      assert.equal(method, "thread/list");
      if (archived) return { data: [{ id: "native" }, { id: "removed" }] };
      if (!cursor) return { data: [], nextCursor: "next" };
      return { data: [{ id: "same" }, { id: "visible" }] };
    },
    claudeHistoryList: async () => ({ sessions: [{ id: "claude:same" }, { id: "kimi:other" }] }),
    kimiHistoryList: async () => ({ sessions: [{ id: "kimi:same" }] }),
  };
  const entries = {
    same: "archived", removed: "removed", missing: "archived",
    "claude:same": "archived", "kimi:same": "removed", "kimi:other": "archived",
  };
  const result = await archivedHistory(api, entries, "codex");
  assert.equal(result.failed, false);
  assert.deepEqual(result.rows.map((row) => row.id).sort(), ["native", "same"]);
  assert.equal(result.rows.find((row) => row.id === "native").nativeArchive, true);
  assert.equal(result.rows.find((row) => row.id === "same").nativeArchive, false);
  const claude = await archivedHistory(api, entries, "claude");
  assert.deepEqual(claude.rows.map((row) => row.id), ["claude:same"]);
  const kimi = await archivedHistory(api, entries, "kimi");
  assert.deepEqual(kimi.rows, []);
});

test("opening Kimi archives only reads Kimi and never trusts another provider's flags", async () => {
  const calls = [];
  const api = {
    rpc: () => calls.push("codex"),
    claudeHistoryList: () => calls.push("claude"),
    kimiHistoryList: async () => {
      calls.push("kimi");
      return { sessions: [{ id: "kimi:a", nativeArchive: true }, { id: "claude:a" }] };
    },
  };
  const entries = { a: "archived", "claude:a": "archived", "kimi:a": "archived" };
  const { rows } = await archivedHistory(api, entries, "kimi");
  assert.deepEqual(calls, ["kimi"]);
  assert.deepEqual(rows.map((row) => [row.id, row.nativeArchive]), [["kimi:a", false]]);
  await archivedHistory(api, {}, "kimi");
  assert.deepEqual(calls, ["kimi"]);
});

test("leaving a large archive stops paging after the first visible results", async () => {
  const controller = new AbortController();
  const calls = [];
  const api = { rpc: async (_, options) => {
    calls.push(options);
    return { data: [{ id: "first" }], nextCursor: "next" };
  } };
  const result = await archivedHistory(api, {}, "codex", {
    signal: controller.signal,
    onPreview: () => controller.abort(),
  });
  assert.equal(calls.length, 1);
  assert.equal(result.rows[0].id, "first");
});

function createHarness(initial = {}, api) {
  let state;
  const get = () => state;
  const set = (patch) => {
    const next = typeof patch === "function" ? patch(state) : patch;
    state = { ...state, ...next };
  };
  const slice = createProjectsNavigationState(set, get, api);
  state = {
    activeThreadId: null,
    kimiThreads: [],
    claudeThreads: [],
    conversations: {},
    ui: { navView: "chats" },
    setUi(patch) {
      set((s) => ({ ui: { ...s.ui, ...patch } }));
    },
    openThread(threadId) {
      state.setUi({ navView: "chats" });
      set({ activeThreadId: threadId });
    },
    ...slice,
    ...initial,
  };
  return { get: () => state };
}

test("archiving the active chat keeps a non-favorite agent open while clearing the selection", async () => {
  for (const runtime of ["kimi", "claude", "codex"]) {
    const prefix = runtime === "codex" ? "" : `${runtime}:`;
    const list = runtime === "codex" ? "threads" : `${runtime}Threads`;
    const id = prefix + "current";
    const other = prefix + "other";
    const entries = {};
    let revision = 0;
    const h = createHarness({
      runtime,
      favoriteRuntimeIds: [runtime === "codex" ? "kimi" : "codex"],
      [list]: [{ id }, { id: other }],
      toast(message, type) {
        if (type === "error") assert.fail(message);
      },
    }, {
      async chatHistorySet(key, status) {
        entries[key] = status;
        return { entries: { ...entries }, revision: ++revision };
      },
    });
    assert.equal(sidebarExpandedRuntime(h.get()), null);
    h.get().openThread(id);
    const selected = sidebarExpandedRuntime(h.get());
    assert.equal(selected, runtime);
    assert.ok(await h.get().archiveThread(other));
    assert.equal(h.get().activeThreadId, id);
    assert.equal(sidebarExpandedRuntime(h.get(), id, selected), selected);
    assert.ok(await h.get().archiveThread(id));
    assert.equal(h.get().activeThreadId, null);
    assert.equal(sidebarExpandedRuntime(h.get(), id, selected), runtime);
  }
});

test("archiving respects manual browsing and collapse, while ordinary navigation follows selection", () => {
  const h = createHarness({ runtime: "kimi", favoriteRuntimeIds: ["codex"] });
  h.get().openThread("kimi:a");
  h.get().forgetSourceChat("kimi:a");
  for (const expanded of [null, "claude", "kimi"]) {
    assert.equal(sidebarExpandedRuntime(h.get(), "kimi:a", expanded), expanded);
  }
  h.get().openThread("kimi:b");
  const next = sidebarExpandedRuntime(h.get(), null, "claude");
  assert.equal(next, "kimi");
  h.get().openNavLocation({ type: "view", navView: "chats" });
  assert.equal(sidebarExpandedRuntime(h.get(), "kimi:b", next), null);
  assert.equal(sidebarExpandedRuntime({ ...h.get(), favoriteRuntimeIds: [] }), "kimi");
});

test("navigation locations compare by page or thread identity", () => {
  assert.equal(
    sameNavLocation({ type: "view", navView: "sites" }, { type: "view", navView: "sites" }),
    true,
  );
  assert.equal(
    sameNavLocation({ type: "thread", threadId: "a" }, { type: "thread", threadId: "b" }),
    false,
  );
});

test("recent-chat navigation skips views and the active thread", () => {
  const history = [
    { type: "thread", threadId: "older" },
    { type: "view", navView: "sites" },
    { type: "thread", threadId: "active" },
    { type: "view", navView: "plugins" },
    { type: "thread", threadId: "previous" },
  ];
  assert.equal(mostRecentThreadId(history, "active"), "previous");
  assert.equal(
    mostRecentThreadId([{ type: "view", navView: "sites" }], "active"),
    null,
  );
});

test("back and forward restore page locations around a thread", () => {
  const h = createHarness({
    activeThreadId: "thread-a",
    ui: { navView: "sites" },
    navBack: [{ type: "thread", threadId: "thread-a" }],
    navFwd: [],
  });

  h.get().goBack();
  assert.equal(h.get().ui.navView, "chats");
  assert.equal(h.get().activeThreadId, "thread-a");
  assert.deepEqual(h.get().navFwd, [{ type: "view", navView: "sites" }]);

  h.get().goForward();
  assert.equal(h.get().ui.navView, "sites");
  assert.equal(h.get().activeThreadId, "thread-a");
  assert.deepEqual(h.get().navBack, [{ type: "thread", threadId: "thread-a" }]);
});

test("opening plain chats view clears active thread during navigation replay", () => {
  const h = createHarness({
    activeThreadId: "thread-a",
    ui: { navView: "pull-requests" },
  });

  h.get().openNavLocation({ type: "view", navView: "chats" });
  assert.equal(h.get().ui.navView, "chats");
  assert.equal(h.get().activeThreadId, null);
});

test("pin patches toggle the same global-state ids used by the official sidebar", () => {
  assert.deepEqual(togglePinnedId(["a", "b"], "b"), ["a"]);
  assert.deepEqual(togglePinnedId(["a"], "b"), ["a", "b"]);
  assert.deepEqual(
    createPinnedPatch({ "pinned-project-ids": ["project-a"] }, "pinned-project-ids", "project-b"),
    { "pinned-project-ids": ["project-a", "project-b"] },
  );
});

test("project drag creates a persisted project-order patch", () => {
  const gs = {
    "project-order": ["project-a"],
    "local-projects": {
      "project-a": { name: "A" },
      "project-b": { name: "B" },
      "project-c": { name: "C" },
    },
  };

  assert.deepEqual(
    createProjectOrderPatch(gs, "project-c", "project-a"),
    { "project-order": ["project-c", "project-a", "project-b"] },
  );
  assert.equal(createProjectOrderPatch(gs, "project-a", "project-a"), null);
});

test("pinned drag creates a persisted pinned-id order patch", () => {
  assert.deepEqual(
    createReorderedIdsPatch(
      { "pinned-thread-ids": ["thread-a", "thread-b", "thread-c"] },
      "pinned-thread-ids",
      "thread-c",
      "thread-a",
    ),
    { "pinned-thread-ids": ["thread-c", "thread-a", "thread-b"] },
  );
  assert.equal(
    createReorderedIdsPatch({ "pinned-project-ids": ["project-a"] }, "pinned-project-ids", "x", "project-a"),
    null,
  );
});

test("thread drag writes and clears codex-global-state project assignments", () => {
  const gs = {
    "thread-project-assignments": {
      "thread-old": { projectId: "project-a" },
      "thread-a": { projectId: "project-a", note: "preserve" },
    },
  };

  assert.deepEqual(
    createThreadProjectAssignmentPatch(gs, "thread-a", "project-b"),
    {
      "thread-project-assignments": {
        "thread-old": { projectId: "project-a" },
        "thread-a": { projectId: "project-b", note: "preserve" },
      },
    },
  );
  assert.deepEqual(
    createThreadProjectAssignmentPatch(gs, "thread-a", null),
    { "thread-project-assignments": { "thread-old": { projectId: "project-a" } } },
  );
});
