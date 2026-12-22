import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import { buildSync } from "esbuild";
import { rendererAliases, resolveTarget } from "../build/targets.mjs";

const bundle = buildSync({
  entryPoints: ["renderer/src/store.js"],
  alias: rendererAliases(resolveTarget("win32-x64")),
  bundle: true,
  write: false,
  platform: "node",
  packages: "external",
  loader: { ".css": "empty", ".svg": "empty" },
}).outputFiles[0].text;

function createStore(request, overrides = {}, localStorage) {
  const module = { exports: {} };
  const codexBridge = {
    request,
    diagnosticsReport() {},
    profileRead: async () => null,
    prefsWrite: async () => {},
    ...overrides,
  };
  runInNewContext(bundle, {
    module,
    require: createRequire(import.meta.url),
    window: { codexBridge },
    localStorage,
    setTimeout,
    clearTimeout,
  });
  return module.exports.useStore;
}

test("multiple favorite agents survive a reload independently of drag order and chat selection", () => {
  const saved = new Map();
  const storage = {
    getItem: (key) => saved.get(key) ?? null,
    setItem: (key, value) => saved.set(key, value),
  };
  const writes = [];
  const boot = () => createStore(null, {
    prefsWrite: async (key, value) => writes.push([key, Array.from(value)]),
  }, storage);
  const store = boot();
  store.setState({ activeThreadId: "keep-me" });
  const { setRuntimeOrder, toggleFavoriteRuntime } = store.getState();
  setRuntimeOrder(["kimi", "codex", "claude"]);
  toggleFavoriteRuntime("claude");
  toggleFavoriteRuntime("kimi");
  toggleFavoriteRuntime("unknown");
  assert.deepEqual(writes.at(-1), ["community.favoriteRuntimeIds", ["claude", "kimi"]]);
  assert.equal(store.getState().activeThreadId, "keep-me");
  assert.equal(store.getState().runtime, "codex");
  const reloaded = boot();
  assert.deepEqual(Array.from(reloaded.getState().favoriteRuntimeIds), ["claude", "kimi"]);
  reloaded.getState().toggleFavoriteRuntime("kimi");
  assert.deepEqual(Array.from(reloaded.getState().favoriteRuntimeIds), ["claude"]);
  reloaded.getState().toggleFavoriteRuntime("claude");
  assert.deepEqual(Array.from(boot().getState().favoriteRuntimeIds), []);
  assert.deepEqual(Array.from(boot().getState().runtimeOrder), ["kimi", "codex", "claude"]);
  saved.set("community.favoriteRuntimeIds", JSON.stringify(["unknown", "kimi", "kimi"]));
  assert.deepEqual(Array.from(boot().getState().favoriteRuntimeIds), ["kimi"]);
});

test("chat history waits for account verification but not appearance or the model catalog", async () => {
  const account = Promise.withResolvers();
  const methods = [];
  const store = createStore((method) => {
    methods.push(method);
    if (method === "account/read") return account.promise;
    return new Promise(() => {});
  });
  let historyLoads = 0;
  store.setState({ loadThreads: async () => { historyLoads++; } });
  const ready = store.getState().bootstrap();
  assert.equal(historyLoads, 0);
  assert.equal(store.getState().accountChecked, false);
  assert.deepEqual(methods.sort(), ["account/read", "config/read", "model/list"]);
  account.resolve({ account: { type: "chatgpt" }, requiresOpenaiAuth: true });
  await ready;
  assert.equal(store.getState().accountChecked, true);
  assert.equal(historyLoads, 1);
});

test("sign-in is still required when the account is missing", async () => {
  const store = createStore(async (method) => {
    if (method === "account/read") return { account: null, requiresOpenaiAuth: true };
    if (method === "model/list") throw new Error("offline");
    return {};
  });
  let historyLoads = 0;
  store.setState({ loadThreads: async () => { historyLoads++; } });
  await store.getState().bootstrap();
  assert.equal(store.getState().requiresOpenaiAuth, true);
  assert.equal(store.getState().accountChecked, true);
  assert.equal(historyLoads, 0);
});

test("late model catalogs respect the selected provider and the latest refresh", async () => {
  const first = Promise.withResolvers();
  const second = Promise.withResolvers();
  const pending = [first, second];
  const store = createStore(() => pending.shift().promise);
  const stale = store.getState().refreshCodexModels();
  const current = store.getState().refreshCodexModels();
  store.setState({ runtime: "claude", model: "claude-model" });
  second.resolve({ data: [{ model: "new" }] });
  await current;
  first.resolve({ data: [{ model: "old" }] });
  await stale;
  const state = store.getState();
  assert.equal(state.modelsByRuntime.codex[0].model, "new");
  assert.equal(state.runtime, "claude");
  assert.equal(state.model, "claude-model");
});

test("streaming preserves history and unchanged item identities for memoized message rows", () => {
  const store = createStore();
  const history = Array.from({ length: 160 }, (_, i) => ({ id: String(i), items: [] }));
  const user = { id: "question", type: "userMessage", content: [] };
  const reply = { id: "reply", type: "agentMessage", text: "" };
  const active = { id: "active", items: [user, reply] };
  store.setState({
    activeThreadId: "thread",
    conversations: { thread: { turns: [...history, active], activeTurnId: active.id } },
  });
  const state = store.getState();
  for (const delta of ["one", " two"]) {
    state.handleNotification("item/agentMessage/delta", {
      threadId: "thread", turnId: active.id, itemId: reply.id, delta,
    });
  }
  const { turns } = state.activeConversation();
  assert.equal(turns.length, history.length + 1);
  assert.ok(history.every((turn, i) => turns[i] === turn));
  assert.notEqual(turns.at(-1), active);
  assert.equal(turns.at(-1).items[0], user);
  assert.equal(turns.at(-1).items[1].text, "one two");
  assert.equal(reply.text, "");
});

test("local archives are scoped by agent and stale results cannot resurface a removed chat", async () => {
  const calls = [];
  let snapshot = { revision: 0, entries: {} };
  const stale = Promise.withResolvers();
  let read;
  const store = createStore(async (method, params) => {
    calls.push(method);
    if (params.cursor) return { data: [{ id: "next" }] };
    return { data: [{ id: "same" }, { id: "claude:same" }], nextCursor: "next" };
  }, {
    chatHistoryRead: async () => snapshot,
    onChatHistoryChanged: (cb) => { read = cb; },
    chatHistorySet: async (id, status) => {
      const entries = { ...snapshot.entries, [id]: status };
      if (status === "visible") delete entries[id];
      snapshot = { revision: snapshot.revision + 1, entries };
      read(snapshot);
      return snapshot;
    },
    claudeHistoryList: async () => ({ sessions: [{ id: "claude:same" }, { id: "kimi:same" }] }),
    kimiHistoryList: async () => stale.promise,
  });
  const get = store.getState;
  store.setState({ toast() {}, activeThreadId: "same", navBack: [{ type: "thread", threadId: "same" }] });
  await get().initChatHistory();
  await get().loadThreads();
  await get().loadClaudeThreads();
  const pending = get().loadKimiThreads();
  assert.equal(get().threads.length, 1);
  assert.equal(get().claudeThreads.length, 1);
  await get().archiveThread("same");
  await get().loadThreads();
  assert.equal(get().activeThreadId, null);
  assert.equal(get().navBack.length, 0);
  assert.equal(get().threads[0].id, "next");
  assert.equal(get().claudeThreads[0].id, "claude:same");
  await get().deleteThread("kimi:same");
  stale.resolve({ sessions: [{ id: "kimi:same" }] });
  await pending;
  read({ revision: 0, entries: {} });
  assert.equal(get().kimiThreads.length, 0);
  assert.equal(get().chatVisibility["kimi:same"], "removed");
  await get().openThread("kimi:same");
  assert.equal(get().activeThreadId, null);
  await get().unarchiveThread("same");
  await get().loadThreads();
  assert.equal(get().threads[0].id, "same");
  assert.ok(calls.every((method) => method === "thread/list"));
});

test("a deleted thread cannot be resurrected by a late page, notification or read", async () => {
  const list = Promise.withResolvers();
  const read = Promise.withResolvers();
  const store = createStore((method) => method === "thread/list" ? list.promise : read.promise);
  const get = store.getState;
  const thread = { id: "gone" };
  store.setState({ threads: [thread], navFwd: [{ type: "thread", threadId: thread.id }] });
  const request = get().loadThreads();
  const open = get().openThread(thread.id);
  get().handleNotification("thread/deleted", { threadId: thread.id });
  get().handleNotification("thread/started", { thread });
  list.resolve({ data: [thread] });
  read.resolve({ thread });
  await Promise.all([request, open]);
  assert.equal(get().threads.length, 0);
  assert.equal(get().navFwd.length, 0);
  assert.equal(get().activeThreadId, null);
  assert.equal(get().conversations.gone, undefined);
});
