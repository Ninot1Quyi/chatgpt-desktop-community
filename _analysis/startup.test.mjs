import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { runInNewContext } from "node:vm";
import { buildSync } from "esbuild";
import { rendererAliases, resolveTarget } from "../build/targets.mjs";
import { activeCodexId, readHandoffs } from "../modules/conversations/renderer/handoff.mjs";
import { nativeSnapshot } from "../modules/conversations/renderer/pull.mjs";
import { digestRange } from "../modules/conversations/renderer/continuity.mjs";

const { metafile, outputFiles } = buildSync({
  entryPoints: ["renderer/src/store.js"],
  alias: rendererAliases(resolveTarget("win32-x64")),
  bundle: true,
  metafile: true,
  write: false,
  platform: "node",
  packages: "external",
  loader: { ".css": "empty", ".svg": "empty" },
});

test("hot updates to renderer components cannot invalidate the initialized store", () => {
  const components = Object.keys(metafile.inputs).filter((file) => file.endsWith(".jsx"));
  assert.deepEqual(components, []);
});

function createRenderer(request, overrides = {}, localStorage, confirm) {
  const module = { exports: {} };
  const codexBridge = {
    request,
    diagnosticsReport() {},
    profileRead: async () => null,
    prefsWrite: async () => {},
    ...overrides,
  };
  runInNewContext(outputFiles[0].text, {
    module,
    require: createRequire(import.meta.url),
    window: { codexBridge, confirm },
    crypto: { randomUUID },
    TextEncoder,
    localStorage,
    setTimeout,
    clearTimeout,
  });
  return module.exports;
}

function createStore(...args) {
  return createRenderer(...args).useStore;
}

test("local avatar ignores provider photos and a late startup read after a change", async () => {
  let notify;
  let complete;
  let subscriptions = 0;
  const old = new Promise((resolve) => { complete = resolve; });
  const writes = [];
  const store = createStore(null, {
    avatarRead: () => old,
    avatarWrite: async (photo) => { writes.push(photo); notify(photo); },
    onAvatarChanged: (fn) => { subscriptions += 1; notify = fn; },
  });
  const state = store.getState;
  store.setState({ profile: { name: "Atlas", photo: "remote" } });
  state().initAvatar();
  state().initAvatar();
  assert.equal(subscriptions, 1);
  assert.equal(state().localAvatar, null);
  await state().setLocalAvatar("local");
  complete("stale");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(state().localAvatar, "local");
  store.setState({ runtime: "claude", profile: null, externalAccounts: { kimi: { profile: { avatar: "service" } } } });
  assert.equal(state().localAvatar, "local");
  notify("other-window");
  assert.equal(state().localAvatar, "other-window");
  await state().setLocalAvatar(null);
  assert.equal(state().localAvatar, null);
  assert.deepEqual(writes, ["local", null]);
});

test("returning to the app keeps cached lists visible and skips in-flight history reads", async () => {
  const codex = Promise.withResolvers();
  const agy = Promise.withResolvers();
  let pages = 0;
  let sessions = 0;
  const store = createStore(async (method) => {
    assert.equal(method, "thread/list");
    pages++;
    return codex.promise;
  }, {
    antigravityHistoryList: async () => { sessions++; return agy.promise; },
  });
  const get = store.getState;
  store.setState({
    providers: { ...get().providers, antigravity: "enabled" },
    threads: [{ id: "one" }],
    antigravityThreads: [{ id: "antigravity:archived" }],
  });
  const refresh = () => Promise.all(["codex", "antigravity"].map((runtime) =>
    get().refreshHistory(runtime, { background: true })));
  const pending = [refresh(), refresh()];
  assert.equal(get().threadsLoading, false);
  assert.equal(get().antigravityThreadsLoading, false);
  assert.equal(get().threads[0].id, "one");
  assert.equal(get().antigravityThreads[0].id, "antigravity:archived");
  codex.resolve({ data: [{ id: "two" }] });
  agy.resolve({ sessions: [] });
  await Promise.all(pending);
  assert.equal(pages, 1);
  assert.equal(sessions, 1);
  assert.equal(get().threads[0].id, "two");
  assert.equal(get().antigravityThreads.length, 0);
  const manual = get().refreshHistory("antigravity");
  assert.equal(get().antigravityThreadsLoading, true);
  await manual;
  assert.equal(sessions, 2);
});

test("agent colors are opt-in and follow only accepted runtime changes, even with the sidebar closed", () => {
  const saved = new Map();
  const storage = {
    getItem: (key) => saved.get(key) ?? null,
    setItem: (key, value) => saved.set(key, value),
  };
  const { useStore, selectAgentTheme } = createRenderer(async () => ({}), {}, storage);
  const state = useStore.getState;
  assert.equal(state().ui.followAgentTheme, false);
  state().setMode("chatgpt");
  state()._restoreComposer("kimi:sample", "kimi");
  assert.equal(selectAgentTheme(state()), null);
  state().setUi({ followAgentTheme: true, sidebarOpen: false });
  assert.equal(selectAgentTheme(state()), "kimi");
  useStore.setState({ toast() {}, runtimeCatalog: { claude: { available: false } } });
  assert.equal(state().setRuntime("claude"), false);
  assert.equal(selectAgentTheme(state()), "kimi");
  state()._restoreComposer("claude:sample", "claude");
  assert.equal(selectAgentTheme(state()), "claude");
  const restored = createStore(async () => ({}), {}, storage).getState;
  assert.equal(selectAgentTheme(restored()), "claude");
  restored()._restoreComposer("native", "codex");
  assert.equal(selectAgentTheme(restored()), "codex");
  restored().setUi({ followAgentTheme: false });
  assert.equal(selectAgentTheme(restored()), null);
  assert.equal(restored().runtime, "codex");
  assert.equal(restored().ui.theme, "system");
});

function switchingFixture(origin) {
  const ids = { codex: "native", claude: "claude:abc", kimi: "kimi:session_xyz", antigravity: "antigravity:abc" };
  const saved = new Map();
  const storage = {
    getItem: (key) => saved.get(key) ?? null,
    setItem: (key, value) => saved.set(key, value),
  };
  const sessions = {};
  const requests = [];
  const transfers = [];
  const imports = [];
  const confirmations = [];
  const root = ids[origin];
  let store;
  const state = () => store.getState();
  const newSession = (id) => ({
    thread: { id, name: id, cwd: "C:/project" },
    turns: [],
  });
  function turn(id, prompt) {
    return {
      id: randomUUID(), status: "completed", threadId: id,
      items: [
        { type: "userMessage", id: randomUUID(), content: [{ type: "text", text: prompt }] },
        { type: "reasoning", id: randomUUID(), content: ["private-thought"] },
        { type: "commandExecution", id: randomUUID(), aggregatedOutput: "private-log" },
        { type: "agentMessage", id: randomUUID(), text: `Reply from ${id}` },
      ],
    };
  }
  sessions[root] = newSession(root);
  sessions[root].turns.push(turn(root, "Original objective"));
  // Session creation must never reuse an existing ID, including the imported root.
  function createId(agent) {
    if (sessions[ids[agent]]) ids[agent] = (agent === "codex" ? "" : agent + ":") + randomUUID();
    return ids[agent];
  }
  const list = (agent) => Object.values(sessions).map((s) => s.thread)
    .filter((t) => agent === "codex" ? !t.id.includes(":") : t.id.startsWith(agent + ":"));
  const bridge = {
    antigravityHistoryRead: async (id) => structuredClone(sessions[id]),
    antigravityHistoryList: async () => ({ sessions: list("antigravity") }),
    claudeHistoryRead: async (id) => structuredClone(sessions[id]),
    kimiHistoryRead: async (id) => structuredClone(sessions[id]),
    kimiHistoryList: async () => ({ sessions: list("kimi") }),
    claudeHistoryList: async () => ({ sessions: list("claude") }),
    async agentRuntimeSyncHistory(request, beforeWrite) {
      assert.equal("prompt" in request, false);
      await beforeWrite?.();
      transfers.push(request);
      const id = request.sessionId ? request.runtime + ":" + request.sessionId : createId(request.runtime);
      const session = sessions[id] ||= newSession(id);
      assert.equal(session.turns.length, request.nativeCount);
      for (const { user, reply } of request.nativeHistory) {
        const entry = turn(id, user);
        entry.items.at(-1).text = reply;
        session.turns.push(entry);
      }
      return { sessionId: id.split(":")[1], turnCount: session.turns.length };
    },
    async agentRuntimeSend(request) {
      assert.equal(request.nativeHistory, undefined);
      requests.push(request);
      const id = request.sessionId ? request.runtime + ":" + request.sessionId : createId(request.runtime);
      const session = sessions[id] ||= newSession(id);
      session.turns.push(turn(id, request.prompt));
      if (request.latestOnly) {
        return { thread: session.thread, turnCount: session.turns.length, turns: session.turns.slice(-1) };
      }
      return session;
    },
    async request(method, params) {
      const id = params.threadId;
      if (method === "thread/list") return { data: list("codex") };
      if (method === "thread/read") return structuredClone({ thread: { ...sessions[id].thread, turns: sessions[id].turns } });
      if (method === "thread/inject_items") {
        assert.ok(sessions[id]);
        imports.push(structuredClone(params));
        return {};
      }
      if (method === "thread/start") {
        createId("codex");
        sessions[ids.codex] = newSession(ids.codex);
        state().handleNotification("thread/started", { thread: sessions[ids.codex].thread });
        return sessions[ids.codex];
      }
      if (method === "turn/start") {
        requests.push(params);
        const reply = turn(id, params.input[0].text);
        sessions[id].turns.push(reply);
        // IPC deserializes a separate object. Later mutations of the mock
        // provider storage must not also change the loaded renderer snapshot.
        const notify = (event, data) => state().handleNotification(event, structuredClone({ threadId: id, ...data }));
        notify("turn/started", { turn: { id: reply.id, items: [] } });
        notify("item/completed", { turnId: reply.id, item: reply.items[0] });
        notify("item/agentMessage/delta", { turnId: reply.id, itemId: reply.items.at(-1).id, delta: "stream" });
        // Codex 0.180.0 omits the prior item/completed user message here.
        notify("turn/completed", { turn: { ...reply, items: reply.items.slice(1) } });
      }
      return {};
    },
  };
  const boot = (consent = true, overrides = {}) => {
    store = createStore(bridge.request, { ...bridge, ...overrides }, storage, (message) => {
      confirmations.push(message);
      return consent;
    });
    store.setState({
      providers: { ...state().providers, antigravity: "enabled" },
      cwd: "C:/unrelated", externalAuth: { kimi: { loggedIn: true }, claude: { loggedIn: true }, antigravity: { loggedIn: true } },
      modelsByRuntime: Object.fromEntries(Object.keys(ids).map((agent) => [agent, [{ model: agent }]])),
      toast() {},
    });
    return state().openThread(root);
  };
  return { root, ids, saved, sessions, requests, imports, transfers, confirmations, boot, state, bridge, turn };
}

const allAgents = ["codex", "claude", "kimi", "antigravity"];
const routes = allAgents.flatMap((a) => allAgents.filter((b) => b !== a).flatMap((b) =>
  allAgents.filter((c) => c !== a && c !== b).map((c) => [a, b, c])));
for (const order of routes) {
  test(`${order.join(" → ")} switches providers and replays from native histories`, async () => {
    const [origin, second, third] = order;
    const { root, ids, saved, requests, transfers, sessions, imports, confirmations, boot, state } = switchingFixture(origin);
    const originalIds = { ...ids };
    const through = { [origin]: 1 };
    await boot();
    const prompts = ["Original objective"];
    const questions = () => Array.from(state().activeConversation().turns, (turn) => turn.items[0].content[0].text);
    for (const agent of [second, second, third, origin, second]) {
      assert.ok(state().setModel(agent, agent));
      const text = `question-${prompts.length}`;
      const received = requests.length;
      assert.equal(received, prompts.length - 1);
      await state().sendMessage(text);
      const request = requests.at(-1);
      assert.equal(request.model, agent);
      assert.equal(request.cwd, "C:/project");
      assert.equal(request.prompt ?? request.input[0].text, text);
      assert.equal(request.sessionId || request.threadId, originalIds[agent].replace(/^.*:/, ""));
      const missing = prompts.slice(through[agent] || 0);
      if (missing.length) {
        const delta = agent === "codex"
          ? imports.at(-1).items.filter((item) => item.role === "user").map((item) => item.content[0].text)
          : Array.from(transfers.at(-1).nativeHistory, (entry) => entry.user);
        assert.deepEqual(delta, missing);
      }
      through[agent] = prompts.length + 1;
      assert.doesNotMatch(JSON.stringify([transfers, imports]), /private-log|private-thought|Community handoff/);
      prompts.push(text);
      assert.equal(state().activeThreadId, root);
      assert.deepEqual(questions(), prompts);
    }
    assert.equal(confirmations.length, 0);
    assert.equal(Object.keys(sessions).length, order.length);
    assert.equal(transfers.length + imports.length, 4);
    assert.doesNotMatch(saved.get("community.handoffs"), /question-|Original objective|Reply from/);
    await boot();
    assert.equal(state().runtime, second);
    assert.deepEqual(questions(), prompts);
    for (const agent of order) await state().refreshHistory(agent);
    assert.deepEqual([...state().threads, ...state().claudeThreads, ...state().kimiThreads, ...state().antigravityThreads].map((t) => t.id), [root]);
    await state().sendMessage("same after restart");
    assert.equal(requests.at(-1).prompt || requests.at(-1).input[0].text, "same after restart");
    assert.deepEqual(questions(), [...prompts, "same after restart"]);
  });
}

for (const source of allAgents) {
  for (const target of allAgents.filter((agent) => agent !== source)) {
    test(`branch isolation, draft pull and restart: ${source} -> ${target}`, async () => {
      const { boot, state, root, sessions, requests, imports, transfers, saved, turn } = switchingFixture(source);
      sessions[root].turns.push(turn(root, "must keep the old Excel headers"));
      await boot();
      state().setModel(target, target);
      await state().sendMessage("Review here");
      const parentTurns = state().activeConversation().turns;
      assert.equal(parentTurns.length, 3);
      const before = JSON.stringify(sessions);
      const branch = await state().forkConversation(parentTurns[1]);
      assert.equal(state().activeThreadId, branch);
      assert.equal(state().activeConversation().turns.length, 2);
      assert.equal(state().runtime, source);
      assert.equal(state().handoffs[branch].parent, root);
      assert.equal(JSON.stringify(sessions), before);
      assert.equal(activeCodexId(state()), null);
      assert.ok(state().setModel(target, target));
      await state().sendMessage("An alternative");
      const wire = requests.at(-1).prompt || requests.at(-1).input[0].text;
      assert.equal(wire, "An alternative");
      if (target !== "codex") {
        assert.equal(transfers.at(-1).sessionId, null);
        assert.deepEqual(Array.from(transfers.at(-1).nativeHistory, (row) => row.user), [
          "Original objective", "must keep the old Excel headers",
        ]);
      } else {
        assert.deepEqual(imports.at(-1).items.filter((item) => item.role === "user").map((item) => item.content[0].text),
          ["Original objective", "must keep the old Excel headers"]);
      }
      assert.doesNotMatch(wire, /Review here/);
      const own = state().handoffs[branch].hops.at(-1);
      assert.notEqual(own.sessionId, state().handoffs[root].sessions[target]);
      assert.equal(state().sessionOwners[own.sessionId], branch);
      assert.doesNotMatch(saved.get("community.handoffs"), /Excel|Review here|alternative/);
      await boot();
      assert.equal(state().activeConversation().turns.length, 3);
      await state().refreshHistory(source);
      const rows = source === "codex" ? state().threads : state()[source + "Threads"];
      assert.equal(rows.filter((row) => row.id === branch).length, 1);
      await state().openThread(branch);
      assert.equal(state().activeConversation().loaded, true);
      assert.deepEqual(Array.from(state().activeConversation().turns, (t) => t.items[0].content[0].text),
        ["Original objective", "must keep the old Excel headers", "An alternative"]);
      const answer = state().activeConversation().turns.at(-1);
      await state().pullReplyToParent(answer);
      assert.equal(state().activeThreadId, root);
      assert.equal(requests.length, 2);
      const draft = [...saved.entries()].find(([key]) => key.startsWith("composer.draft."))?.[1];
      assert.match(draft, /Reply from/);
      assert.doesNotMatch(draft, /Review here|An alternative|private-/);
      assert.equal(sessions[root].turns.length, 2);
    });
  }
}

test("a mid-segment fork of a mixed timeline cannot reuse a session containing later decisions", async () => {
  const { boot, state, requests, transfers, root } = switchingFixture("codex");
  await boot();
  state().setModel("kimi", "kimi");
  await state().sendMessage("Before the cut");
  await state().sendMessage("must never leak after the cut");
  const child = await state().forkConversation(state().activeConversation().turns[1]);
  await state().sendMessage("start here");
  assert.equal(transfers.at(-1).sessionId, null);
  assert.equal(requests.at(-1).prompt, "start here");
  assert.deepEqual(Array.from(transfers.at(-1).nativeHistory, (row) => row.user), ["Original objective", "Before the cut"]);
  assert.doesNotMatch(JSON.stringify(requests.at(-1)), /never leak/);
  await boot();
  await state().openThread(child);
  assert.equal(state().activeConversation().loaded, true);
  const grandchild = await state().forkConversation(state().activeConversation().turns.at(-1));
  assert.equal(state().handoffs[grandchild].parent, child);
  await boot();
  await state().openThread(grandchild);
  assert.equal(state().activeConversation().turns.length, 3);
  assert.equal(state().handoffs[child].parent, root);
});

test("Antigravity resumes the verified native session after a metadata-only change and restart", async () => {
  const { boot, state, bridge, requests, ids } = switchingFixture("codex");
  await boot(true, {
    agentRuntimeSend: async (request) => ({ ...await bridge.agentRuntimeSend(request), version: "before" }),
  });
  state().setModel("antigravity", "antigravity");
  await state().sendMessage("continue");
  const first = ids.antigravity;
  await boot(true, {
    antigravityHistoryRead: async (id) => ({ ...await bridge.antigravityHistoryRead(id), version: "after" }),
  });
  await state().sendMessage("follow-up");
  assert.equal(requests[1].sessionId, first.slice("antigravity:".length));
  assert.equal(requests[1].nativeVersion, "after");
  assert.equal(requests[1].nativeHistory, undefined);
  assert.equal(requests[1].prompt, "follow-up");
  assert.equal(state().activeConversation().turns.length, 3);
});

test("a changed native prefix cannot become an accepted branch after restart", async () => {
  const { boot, state, sessions, ids, requests, confirmations } = switchingFixture("codex");
  await boot();
  state().setModel("kimi", "kimi");
  assert.equal(confirmations.length, 0);
  await state().sendMessage("first");
  sessions[ids.kimi].turns[0].items.at(-1).text = "changed outside Community";
  await boot();
  assert.equal(state().activeConversation().loaded, false);
  await state().sendMessage("must not be delivered");
  assert.equal(requests.length, 1);
});

test("incomplete native history blocks delivery instead of falling back to a prompt", async () => {
  const { boot, state, root, sessions, requests } = switchingFixture("codex");
  sessions[root].turns[0].items.pop();
  await boot();
  state().setModel("claude", "claude");
  assert.equal(await state().sendMessage("new request"), false);
  assert.equal(requests.length, 0);
  assert.equal(state().activeConversation().turns.length, 1);
});

test("a Kimi middle rewrite with an unchanged final turn is isolated, also after restart", async () => {
  const { boot, state, sessions, ids, requests, root } = switchingFixture("claude");
  await boot();
  state().setModel("kimi", "kimi");
  for (const q of ["one", "two", "three"]) await state().sendMessage(q);
  sessions[ids.kimi].turns[1].items[0].content[0].text = "untrusted native change";
  assert.equal(await state().sendMessage("four"), false);
  assert.equal(requests.length, 3);
  assert.doesNotMatch(requests.at(-1).prompt, /untrusted native change/);
  await boot();
  assert.equal(state().activeConversation().loaded, false);
  assert.equal(state().activeThreadId, root);
  await state().sendMessage("do not send");
  assert.equal(requests.length, 3);
});

test("100 turns retain early instructions, a late steer and a referenced numbered proposal", async () => {
  const { boot, state, root, sessions, requests, transfers, turn } = switchingFixture("codex");
  for (let i = 2; i <= 100; i++) {
    const text = i === 2 ? "不能改数据库" : i === 44 ? "保留原有 Excel 表头" : "x".repeat(500);
    const entry = turn(root, text);
    if (i === 62) entry.items.at(-1).text = "1. Original\n2. Keep both sheets\n3. Revert";
    if (i === 100) entry.items.splice(1, 0, { type: "userMessage", content: [{ type: "text", text: "先只读检查" }] });
    sessions[root].turns.push(entry);
  }
  await boot();
  state().setModel("kimi", "kimi");
  await state().sendMessage("按第二个建议继续");
  const packet = transfers[0].nativeHistory;
  assert.equal(packet.length, 100);
  assert.equal(packet[1].user, "不能改数据库");
  assert.equal(packet[43].user, "保留原有 Excel 表头");
  assert.match(packet[99].user, /先只读检查$/);
  assert.match(packet[61].reply, /Keep both sheets/);
  assert.equal(requests[0].planMode, true);
  assert.equal(requests[0].prompt, "按第二个建议继续");
  assert.doesNotMatch(JSON.stringify(packet), /private-log|private-thought/);
  await state().sendMessage("继续");
  assert.equal(requests.at(-1).planMode, true);
  await state().sendMessage("现在可以修改");
  assert.equal(requests.at(-1).planMode, false);
});

test("the 8 MiB native transfer limit is checked before creating the receiver", async () => {
  const { boot, state, root, sessions, requests, turn } = switchingFixture("claude");
  sessions[root].turns.push(turn(root, "必须保留 " + "o".repeat(8 * 1024 * 1024)));
  await boot();
  state().setModel("kimi", "kimi");
  assert.equal(await state().sendMessage("continue"), false);
  assert.equal(requests.length, 0);
  assert.equal(state().activeConversation().turns.length, 2);
});

test("the full old reply is imported once and never quoted again on a native follow-up", async () => {
  const { boot, state, sessions, requests, transfers, root, turn } = switchingFixture("codex");
  const reply = "The original result " + "z".repeat(900) + " END_OF_REPLY";
  const earlier = turn(root, "question");
  earlier.items.at(-1).text = reply;
  sessions[root].turns.push(earlier);
  await boot();
  state().setModel("kimi", "kimi");
  await state().sendMessage("review");
  assert.doesNotMatch(requests[0].prompt, /END_OF_REPLY/);
  await state().sendMessage("回看第 2 轮");
  assert.equal(transfers[0].nativeHistory[1].reply, reply);
  assert.equal(transfers.length, 1);
  assert.equal(requests[1].prompt, "回看第 2 轮");
  assert.equal(requests[1].nativeHistory, undefined);
  const child = await state().forkConversation(state().activeConversation().turns[0]);
  assert.equal(await state().sendMessage("回看第 2 轮"), false);
  assert.equal(state().activeThreadId, child);
  assert.equal(requests.length, 2);
});

test("workspace drift and stale receipts block delivery without creating another receiver", async () => {
  const { boot, state, requests, root, sessions } = switchingFixture("codex");
  const actions = [];
  let workspace = "first";
  let blocked = false;
  await boot(true, { conversationJournal: async ({ action }) => {
    actions.push(action);
    if (action === "workspace") return workspace;
    if (action === "begin" && blocked) throw new Error("stale");
    return { saved: true };
  } });
  state().setModel("kimi", "kimi");
  await state().sendMessage("before");
  await state().sendMessage("same workspace");
  assert.ok(requests[1].sessionId);
  workspace = "changed";
  assert.equal(await state().sendMessage("after"), false);
  assert.equal(Object.keys(sessions).length, 2);
  workspace = "first";
  blocked = true;
  assert.equal(await state().sendMessage("must not run"), false);
  assert.equal(requests.length, 2);
  assert.equal(sessions[root].turns.length, 1);
  assert.equal(actions.filter((action) => action === "commit").length, 3);
});

test("Antigravity to Codex keeps one native thread across reply-only completions, restart and incremental returns", async () => {
  const { boot, state, root, sessions, requests, imports, turn, saved } = switchingFixture("antigravity");
  sessions[root].turns.push(turn(root, "Remember 458"));
  const before = structuredClone(sessions[root]);
  await boot();
  state().setModel("codex", "codex");
  assert.equal(imports.length, 0);
  await state().sendMessage("Which number?");
  const id = requests[0].threadId;
  assert.deepEqual(imports[0].items.map((item) => item.role), ["user", "assistant", "user", "assistant"]);
  assert.equal(imports[0].items[2].content[0].text, "Remember 458");
  assert.doesNotMatch(JSON.stringify(imports), /private-|Community handoff/);
  await state().sendMessage("Who are you?");
  await boot();
  assert.equal(state().activeConversation().loaded, true);
  await state().sendMessage("After restart");
  assert.equal(imports.length, 1);
  assert.deepEqual(requests.map((r) => r.input[0].text), ["Which number?", "Who are you?", "After restart"]);
  assert.deepEqual(requests.map((r) => r.threadId), [id, id, id]);
  assert.equal(state().handoffs[root].hops.length, 1);
  assert.equal(state().handoffs[root].hops[0].count, 3);
  state().setModel("antigravity", "antigravity");
  await state().sendMessage("New work");
  await boot();
  state().setModel("codex", "codex");
  await state().sendMessage("Continue");
  assert.equal(imports.length, 2);
  assert.equal(imports[1].threadId, id);
  assert.equal(imports[1].items.length, 2);
  assert.equal(imports[1].items[0].content[0].text, "New work");
  assert.equal(requests.at(-1).threadId, id);
  assert.equal(requests.at(-1).input[0].text, "Continue");
  assert.equal(Object.keys(sessions).filter((key) => !key.includes(":")).length, 1);
  assert.deepEqual(sessions[root].turns.slice(0, 2), before.turns);
  assert.deepEqual(sessions[root].turns.slice(2).map((turn) => turn.items[0].content[0].text),
    ["Which number?", "Who are you?", "After restart", "New work"]);
  assert.doesNotMatch(saved.get("community.handoffs"), /Remember 458|Who are you/);
  await boot();
  assert.deepEqual(Array.from(state().activeConversation().turns, (t) => t.items[0].content[0].text),
    ["Original objective", "Remember 458", "Which number?", "Who are you?", "After restart", "New work", "Continue"]);
});

test("Codex import errors never send the history or the question as a fallback prompt", async () => {
  const { boot, bridge, state, requests, sessions, root } = switchingFixture("antigravity");
  const before = structuredClone(sessions[root]);
  let attempts = 0;
  await boot(true, { request: async (method, params) => {
    if (method === "thread/inject_items") {
      attempts++;
      throw new Error("Method not found");
    }
    return bridge.request(method, params);
  } });
  state().setModel("codex", "codex");
  assert.equal(await state().sendMessage("Do not lose context"), false);
  assert.equal(attempts, 1);
  assert.equal(requests.length, 0);
  assert.deepEqual(sessions[root], before);
  assert.equal(state().handoffs[root], undefined);
  assert.equal(state().activeConversation().handoffPhase, null);
});

test("a restarted Codex server resumes the same thread and retries only the missing request", async () => {
  const { boot, bridge, state, requests, imports, root } = switchingFixture("antigravity");
  await boot();
  state().setModel("codex", "codex");
  await state().sendMessage("first");
  const id = requests[0].threadId;
  state().setModel("kimi", "kimi");
  await state().sendMessage("extra turn");
  const calls = [];
  const unloaded = new Set(["thread/inject_items", "turn/start"]);
  await boot(true, { request: async (method, params) => {
    if (method === "thread/read") return bridge.request(method, params);
    calls.push(method);
    assert.equal(params.threadId, id);
    if (unloaded.delete(method)) throw new Error("thread not found");
    if (method === "thread/resume") return { thread: { id } };
    return bridge.request(method, params);
  } });
  state().setModel("codex", "codex");
  await state().sendMessage("next");
  assert.deepEqual(calls, ["thread/inject_items", "thread/resume", "thread/inject_items", "turn/start", "thread/resume", "turn/start"]);
  assert.equal(imports.length, 2);
  assert.equal(requests.at(-1).input[0].text, "next");
  assert.equal(state().handoffs[root].sessions.codex, id);
});

test("old Codex handoffs with reply-only fingerprints reopen without editing their native messages", async () => {
  const { boot, state, root, saved, sessions, requests } = switchingFixture("antigravity");
  await boot();
  state().setModel("codex", "codex");
  await state().sendMessage("Legacy question");
  const links = JSON.parse(saved.get("community.handoffs"));
  const hop = links[root].hops[0];
  delete links[root].cursors;
  delete links[root].active;
  delete hop.nativeSync;
  delete hop.codexContext;
  hop.coverage = { from: 0, end: 1, partial: [] };
  const turn = sessions[hop.sessionId].turns[0];
  turn.items[0].content[0].text += "\n\n[Community handoff " + hop.id + "]\nPrior conversation excerpts\n[End community handoff " + hop.id + "]";
  hop.digest = digestRange([{ items: turn.items.slice(1) }], 0, 1);
  saved.set("community.handoffs", JSON.stringify(links));
  const before = structuredClone(turn);
  await boot();
  assert.equal(state().activeConversation().loaded, true);
  assert.equal(state().activeConversation().turns.at(-1).items[0].content[0].text, "Legacy question");
  await state().sendMessage("Next");
  assert.equal(requests.at(-1).threadId, hop.sessionId);
  assert.equal(requests.at(-1).input[0].text, "Next");
  assert.deepEqual(turn, before);
  await boot();
  assert.equal(state().activeConversation().loaded, true);
});

test("a resumed Codex receiver detects edits in the middle even with stable native turn IDs", async () => {
  const { boot, state, requests, sessions, ids } = switchingFixture("kimi");
  await boot();
  state().setModel("codex", "codex");
  for (const prompt of ["begin", "middle", "end"]) await state().sendMessage(prompt);
  const old = ids.codex;
  assert.equal(sessions[old].turns.length, 3);
  sessions[old].turns[1].items[0].content[0].text = "foreign rewrite";
  assert.equal(await state().sendMessage("continue"), false);
  assert.equal(requests.length, 3);
  assert.equal(ids.codex, old);
  assert.doesNotMatch(requests.at(-1).input[0].text, /foreign rewrite/);
});

test("a branch opened from the menu respects the selected worktree and restores without touching the parent", async () => {
  const { boot, state, requests, sessions, root } = switchingFixture("kimi");
  await boot();
  const branch = await state().forkConversation(undefined, "C:/isolated");
  await state().sendMessage("keep the API unchanged");
  assert.equal(requests.at(-1).cwd, "C:/isolated");
  assert.notEqual("kimi:" + requests.at(-1).sessionId, root);
  await boot();
  await state().openThread(branch);
  assert.equal(state().activeConversation().thread.cwd, "C:/isolated");
  assert.equal(sessions[root].turns.length, 1);
});

test("a failed prompt after a successful pull keeps its receipt and never repeats the history on retry", async () => {
  const { boot, state, saved, requests, transfers, sessions, root } = switchingFixture("kimi");
  await boot();
  state().setModel("claude", "claude");
  const questions = Array.from({ length: 12 }, (_, i) => "increment " + i);
  for (const text of questions) await state().sendMessage(text);
  await boot(true, { agentRuntimeSend: async () => { throw new Error("retry"); } });
  state().setModel("kimi", "kimi");
  assert.equal(await state().sendMessage("back"), false);
  assert.deepEqual(Array.from(transfers.at(-1).nativeHistory, (m) => m.user), questions);
  assert.equal(transfers.at(-1).sessionId, root.slice(5));
  assert.equal(sessions[root].turns.length, 13);
  assert.equal(JSON.parse(saved.get("community.handoffs"))[root].cursors.kimi.through, 13);
  await boot();
  assert.equal(state().runtime, "kimi");
  await state().sendMessage("back");
  assert.equal(transfers.length, 2);
  assert.equal(requests.at(-1).prompt, "back");
  assert.equal(sessions[root].turns.length, 14);
  state().setModel("claude", "claude");
  await state().sendMessage("next");
  assert.deepEqual(Array.from(transfers.at(-1).nativeHistory, (m) => m.user), ["back"]);
  assert.equal(requests.at(-1).prompt, "next");
});

test("a long return to Codex imports history once with no prompt excerpts, including after restart", async () => {
  const { boot, state, requests, root, sessions, imports } = switchingFixture("codex");
  await boot();
  state().setModel("kimi", "kimi");
  const questions = Array.from({ length: 44 }, (_, i) => i === 0 ? "Do not modify the database" : `${i} ${"Q".repeat(400)}`);
  for (const text of questions) await state().sendMessage(text);
  state().setModel("codex", "codex");
  await state().sendMessage("back");
  const first = requests.at(-1);
  assert.equal(first.input[0].text, "back");
  assert.equal(first.threadId, root);
  assert.equal(imports[0].threadId, root);
  assert.equal(sessions[root].turns.length, 2);
  assert.deepEqual(imports[0].items.filter((item) => item.role === "user").map((item) => item.content[0].text),
    questions);
  await boot();
  await state().sendMessage("next");
  assert.equal(requests.at(-1).input[0].text, "next");
  assert.equal(requests.at(-1).threadId, first.threadId);
  assert.equal(imports.length, 1);
});

for (const agent of allAgents) {
  test(agent + " stops on divergent source history without copying or overwriting either side", async () => {
    const { boot, sessions, turn, state, root, requests, imports, transfers, saved } = switchingFixture(agent);
    const other = agent === "codex" ? "kimi" : "codex";
    await boot();
    state().setModel(other, other);
    await state().sendMessage("work in community");
    sessions[root].turns.push(turn(root, "only in the original client"));
    const original = structuredClone(sessions);
    await boot();
    assert.equal(state().activeConversation().turns.length, 2);
    state().setModel(agent, agent);
    assert.equal(await state().sendMessage("continue here"), false);
    assert.equal(requests.length, 1);
    assert.equal(transfers.length + imports.length, 1);
    assert.equal(state().activeThreadId, root);
    assert.deepEqual(sessions, original);
    assert.doesNotMatch(saved.get("community.handoffs"), /Original objective|only in|continue here/);
    await boot();
    const live = state().activeConversation();
    assert.deepEqual(Array.from(live.turns, (t) => t.items[0].content[0].text),
      ["Original objective", "work in community"]);
    const branch = await state().forkConversation();
    state().setModel(agent, agent);
    await state().sendMessage("on my explicit branch");
    assert.notEqual(state().handoffs[branch].sessions[agent], root);
    assert.deepEqual(sessions[root], original[root]);
  });
}

test("a linked agent detects native appends while selected and preserves previous branch ownership", async () => {
  const { boot, ids, sessions, turn, state, root, requests } = switchingFixture("codex");
  await boot();
  state().setModel("kimi", "kimi");
  await state().sendMessage("first");
  const first = ids.kimi;
  sessions[first].turns.push(turn(first, "native-only"));
  assert.equal(await state().sendMessage("second"), false);
  assert.equal(requests.length, 1);
  assert.equal(ids.kimi, first);
  await boot();
  assert.equal(state().sessionOwners[first], root);
  assert.equal(state().activeConversation().turns.length, 2);
  state().handleNotification("turn/started", { threadId: root, turn: turn(root, "foreign") });
  assert.equal(state().activeConversation().turns.length, 2);
});

test("returning to an imported Codex chat verifies its head and writes to the original ID", async () => {
  const { boot, state, bridge, sessions, root, requests } = switchingFixture("codex");
  let reads = 0;
  await boot(true, { request: async (method, params) => {
    if (method === "thread/read") reads++;
    return bridge.request(method, params);
  } });
  state().setModel("kimi", "kimi");
  await state().sendMessage("first");
  state().setModel("codex", "codex");
  await state().sendMessage("next");
  assert.equal(requests.at(-1).threadId, root);
  assert.equal(sessions[root].turns.length, 2);
  assert.equal(reads, 2);
  assert.equal(state().activeConversation().turns.length, 3);
});

test("conditional reads verify the last accepted file version and unavailable history blocks sending", async () => {
  const { boot, state, bridge, requests, saved } = switchingFixture("codex");
  let verified;
  let unavailable = false;
  await boot(true, {
    agentRuntimeSend: async (request) => ({ ...await bridge.agentRuntimeSend(request), version: request.prompt.slice(0, 2) }),
    kimiHistoryRead: async (id, version) => {
      verified = version;
      if (unavailable) throw new Error("not found");
      return { unchanged: true };
    },
  });
  state().setModel("kimi", "kimi");
  await state().sendMessage("one");
  await state().sendMessage("two");
  assert.equal(verified, "on");
  const before = saved.get("community.handoffs");
  unavailable = true;
  await state().sendMessage("three");
  assert.equal(verified, "tw");
  assert.equal(requests.length, 2);
  assert.equal(saved.get("community.handoffs"), before);
  assert.equal(state().activeConversation().activeTurnId, null);
});

test("a Kimi turn rewritten at the same index cannot be resumed by position alone", async () => {
  const { boot, state, sessions, root, requests, ids } = switchingFixture("kimi");
  await boot();
  state().setModel("claude", "claude");
  await state().sendMessage("second");
  sessions[root].turns[0].items.at(-1).text = "changed on disk";
  state().setModel("kimi", "kimi");
  assert.equal(await state().sendMessage("third"), false);
  assert.equal(ids.kimi, root);
  assert.equal(requests.length, 1);
  assert.doesNotMatch(requests.at(-1).prompt, /changed on disk/);
});

test("legacy marker-only links can be reopened and acquire ranges on a successful send", async () => {
  const { boot, state, root, saved, sessions: native, turn } = switchingFixture("claude");
  await boot();
  for (const agent of ["kimi", "codex", "kimi"]) {
    state().setModel(agent, agent);
    await state().sendMessage(agent);
  }
  const { sessions, origin, hops } = state().handoffs[root];
  // Reconstruct the old wire format with a marker but no native seed turns.
  const versions = { [sessions.kimi]: [], [sessions.codex]: [] };
  for (const [i, hop] of hops.entries()) {
    const record = structuredClone(native[hop.sessionId].turns[hop.offset]);
    const messages = i === 0 ? "User #1 · Original objective\nclaude #1 · Reply from " + root : "";
    record.items[0].content[0].text += "\n[Community handoff " + hop.id + "]\nPrior conversation excerpts\n"
      + messages + "\n[End community handoff " + hop.id + "]";
    versions[hop.sessionId].push(record);
  }
  for (const [id, rows] of Object.entries(versions)) native[id].turns = rows;
  saved.set("community.handoffs", JSON.stringify({
    [root]: { sessions, origin, hops: hops.map(({ id, runtime }) => ({ id, runtime })) },
  }));
  native[root].turns.push(turn(root, "outside the old link"));
  await boot();
  assert.equal(state().activeConversation().turns.length, 4);
  assert.equal(state().handoffs[root].base.count, 1);
  await state().sendMessage("more");
  const migrated = JSON.parse(saved.get("community.handoffs"))[root];
  assert.equal(migrated.hops.at(-1).sessionId, sessions.kimi);
  assert.equal(native[sessions.kimi].turns.at(-1).items[0].content[0].text, "more");
  assert.equal(migrated.hops.at(-1).count, 1);
  assert.equal(migrated.hops.at(-1).at, 4);
  await boot();
  assert.equal(state().activeConversation().turns.length, 5);
});

test("previewing several agents and returning to the source never prepares a fork", async () => {
  const { boot, state, root, bridge, requests, saved, sessions, confirmations } = switchingFixture("codex");
  const actions = [];
  await boot(false, {
    conversationJournal: async ({ action }) => { actions.push(action); return {}; },
    request: async (method, params) => { actions.push(method); return bridge.request(method, params); },
    kimiHistoryRead: async () => { actions.push("kimi read"); },
    antigravityHistoryRead: async () => { actions.push("antigravity read"); },
  });
  actions.length = 0;
  for (const runtime of ["kimi", "claude", "antigravity", "kimi"]) {
    assert.equal(state().setModel(runtime, runtime), true);
    assert.equal(state().runtime, runtime);
    assert.equal(state().activeConversation().handoffTarget, runtime);
    assert.ok(!state().activeConversation().handoffPhase);
  }
  assert.equal(saved.has("thread.prefs." + root), false);
  await state().openThread(root);
  assert.equal(state().runtime, "codex");
  assert.equal(state().activeConversation().handoffTarget, null);
  assert.ok(state().setModel("kimi", "kimi"));
  assert.ok(state().setModel("codex", "codex"));
  assert.equal(state().runtime, "codex");
  assert.equal(state().activeConversation().handoffTarget, null);
  assert.deepEqual(confirmations, []);
  assert.deepEqual(actions, []);
  assert.equal(requests.length, 0);
  await state().sendMessage("stay here");
  assert.equal(requests[0].threadId, root);
  assert.equal(requests[0].input[0].text, "stay here");
  assert.deepEqual(Object.keys(sessions), [root]);
  assert.equal(state().handoffs[root], undefined);
});

test("selecting a model waits for Send, then Fork and Pull finish before the new message", async () => {
  const { boot, state, bridge, requests, transfers, imports, sessions, root, saved } = switchingFixture("codex");
  const forking = Promise.withResolvers();
  const finishFork = Promise.withResolvers();
  const sending = Promise.withResolvers();
  const finishSend = Promise.withResolvers();
  const pulling = Promise.withResolvers();
  const finishPull = Promise.withResolvers();
  await boot(false, {
    async agentRuntimeSyncHistory(request) {
      forking.resolve(request);
      await finishFork.promise;
      return bridge.agentRuntimeSyncHistory(request);
    },
    async agentRuntimeSend(request) {
      sending.resolve(request);
      await finishSend.promise;
      return bridge.agentRuntimeSend(request);
    },
    async request(method, params) {
      if (method === "thread/inject_items") {
        pulling.resolve(params);
        await finishPull.promise;
      }
      return bridge.request(method, params);
    },
  });
  const chat = () => state().activeConversation();
  state().setModel("kimi", "kimi");
  state().setModel("antigravity", "antigravity");
  await state().sendMessage("  ");
  await new Promise((resolve) => setTimeout(resolve, 350));
  assert.equal(chat().handoffTarget, "antigravity");
  assert.ok(!chat().handoffPhase && !chat().syncing && !chat().activeTurnId);
  assert.equal(saved.has("thread.prefs." + root), false);
  assert.deepEqual(Object.keys(sessions), [root]);
  assert.equal(state().handoffs[root], undefined);

  const first = state().sendMessage("go");
  const request = await forking.promise;
  assert.equal(request.runtime, "antigravity");
  assert.equal(request.prompt, undefined);
  assert.equal(requests.length, 0);
  assert.equal(chat().handoffPhase, "fork");
  assert.ok(chat().activeTurnId.startsWith("local-turn:"));
  assert.equal(chat().turns.at(-1).items[0].content[0].text, "go");
  assert.equal(state().setModel("kimi", "kimi"), false);
  finishFork.resolve();
  const { runId, runtime, prompt } = await sending.promise;
  assert.equal(prompt, "go");
  assert.equal(chat().handoffPhase, "fork");
  assert.equal(chat().syncing, null);
  state().handleAgentRuntimeEvent({ runId, runtime, handoffReady: true });
  assert.equal(chat().handoffPhase, null);
  finishSend.resolve();
  await first;
  assert.equal(requests.length, 1);
  assert.equal(transfers.length, 1);
  assert.deepEqual(Object.keys(sessions), [root, "antigravity:abc"]);

  state().setModel("codex", "codex");
  await new Promise((resolve) => setTimeout(resolve, 350));
  assert.equal(imports.length, 0);
  assert.equal(state().handoffs[root].active, "antigravity");
  assert.ok(!chat().syncing && !chat().handoffPhase);
  const second = state().sendMessage("back");
  const params = await pulling.promise;
  assert.equal(chat().handoffPhase, "pull");
  assert.equal(params.threadId, root);
  assert.equal(params.items[0].content[0].text, "go");
  assert.equal(requests.length, 1);
  finishPull.resolve();
  await second;
  assert.equal(imports.length, 1);
  assert.equal(requests.length, 2);
  assert.equal(requests[1].input[0].text, "back");
  assert.equal(chat().handoffPhase, null);
  assert.equal(state().handoffs[root].active, "codex");
});

test("a preview is not restored as a completed switch, and later sends reuse the receiver", async () => {
  const { boot, root, state, ids, transfers, requests, sessions, imports } = switchingFixture("codex");
  await boot();
  assert.ok(state().setModel("kimi", "kimi"));
  await new Promise((resolve) => setTimeout(resolve, 350));
  await boot();
  assert.equal(state().runtime, "codex");
  assert.equal(activeCodexId(state()), root);
  assert.equal(transfers.length, 0);
  assert.ok(state().setModel("kimi", "kimi"));
  await state().sendMessage("first");
  const kimi = ids.kimi;
  assert.ok(state().setModel("codex", "codex"));
  await new Promise((resolve) => setTimeout(resolve, 350));
  await boot();
  assert.equal(state().runtime, "kimi");
  assert.equal(state().sessionOwners[kimi], root);
  assert.equal(imports.length, 0);
  assert.ok(state().setModel("codex", "codex"));
  await state().sendMessage("second");
  assert.ok(state().setModel("kimi", "kimi"));
  await state().sendMessage("third");
  assert.equal(requests[2].sessionId, kimi.split(":")[1]);
  assert.deepEqual(Array.from(transfers[1].nativeHistory, (turn) => turn.user), ["second"]);
  assert.equal(transfers.length, 2);
  assert.equal(imports.length, 1);
  assert.deepEqual(Object.keys(sessions), [root, kimi]);
});

test("a newly allocated Codex ID never flashes in the sidebar during a slow import", async () => {
  const { boot, state, bridge, root, ids } = switchingFixture("kimi");
  const injecting = Promise.withResolvers();
  const finish = Promise.withResolvers();
  await boot(false, {
    request: async (method, params) => {
      if (method === "thread/inject_items") {
        injecting.resolve();
        await finish.promise;
      }
      return bridge.request(method, params);
    },
  });
  state().setModel("codex", "codex");
  const sending = state().sendMessage("continue");
  await injecting.promise;
  const refresh = state().refreshHistory("codex");
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(!state().threads.some((r) => r.id === ids.codex));
  finish.resolve();
  await Promise.all([sending, refresh]);
  assert.equal(state().sessionOwners[ids.codex], root);
  assert.ok(!state().threads.some((r) => r.id === ids.codex));
});

test("late CLI discovery does not change the destination, but another account blocks the pull", async () => {
  const { boot, root, state, ids, requests, transfers, bridge } = switchingFixture("codex");
  await boot(false, {
    kimiHistoryList: async () => ({ ...await bridge.kimiHistoryList(), configDir: "D:/test/.kimi-code" }),
  });
  state().externalAuth.kimi.accountId = "first";
  state().setModel("kimi", "kimi");
  await state().sendMessage("first");
  await state().refreshHistory("kimi");
  state().runtimeCatalog.kimi = { available: true, path: "D:/test/kimi" };
  await state().sendMessage("second");
  assert.equal(requests.length, 2);
  assert.equal(state().handoffs[root].sessions.kimi, ids.kimi);
  state().setModel("codex", "codex");
  await state().sendMessage("back");
  state().externalAuth.kimi.accountId = "second";
  state().setModel("kimi", "kimi");
  assert.equal(await state().sendMessage("blocked"), false);
  assert.equal(transfers.length, 1);
  assert.equal(requests.length, 3);
  assert.match(state().activeConversation().syncError, /profile changed/);
  state().externalAuth.kimi.accountId = "first";
  state().setModel("kimi", "kimi");
  await state().sendMessage("retry");
  assert.equal(transfers.length, 2);
  assert.equal(requests.length, 4);
  assert.equal(requests.at(-1).sessionId, ids.kimi.split(":")[1]);
});

test("a busy receiver blocks the send and a lost receipt only retries the commit", async () => {
  const { boot, state, root, requests, confirmations, transfers, bridge } = switchingFixture("codex");
  const operations = [];
  let busy = true;
  let failReceipt = true;
  await boot(false, {
    async conversationJournal(request) {
      if (request.action === "workspace") return "stable";
      operations.push(request);
      if (request.action === "commit" && failReceipt) {
        failReceipt = false;
        throw new Error("Lost receipt");
      }
      return { saved: true };
    },
    async agentRuntimeSyncHistory(request, beforeWrite) {
      if (busy) return { error: "The receiving conversation is busy", unchanged: true };
      return bridge.agentRuntimeSyncHistory(request, beforeWrite);
    },
  });
  assert.ok(state().setModel("claude", "claude"));
  assert.equal(await state().sendMessage("draft"), false);
  assert.match(state().activeConversation().syncError, /busy/);
  assert.equal(state().handoffs[root], undefined);
  assert.equal(requests.length, 0);
  assert.equal(transfers.length, 0);
  busy = false;
  await state().sendMessage("draft");
  assert.deepEqual(operations.map((r) => r.action), ["begin", "cancel", "begin", "writing", "commit", "commit", "begin", "commit"]);
  assert.equal(operations[4].operation, operations[5].operation);
  assert.equal(operations[4].link.revision, operations[5].link.revision);
  assert.equal(transfers.length, 1);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].prompt, "draft");
  assert.equal(confirmations.length, 0);
});

test("a duplicate send during a Fork is ignored and cancellation restores the source before a retry", async () => {
  const { boot, state, root, bridge, requests, transfers, sessions, confirmations } = switchingFixture("codex");
  const preparing = Promise.withResolvers();
  const release = Promise.withResolvers();
  const actions = [];
  let workers = 0;
  await boot(false, {
    async conversationJournal({ action }) {
      if (action === "workspace") return "workspace";
      actions.push(action);
      return {};
    },
    async agentRuntimeSyncHistory(request, beforeWrite) {
      workers++;
      preparing.resolve();
      await release.promise;
      await beforeWrite();
      return bridge.agentRuntimeSyncHistory(request);
    },
  });
  const chat = () => state().activeConversation();
  const turns = chat().turns;
  const previous = { plan: ["plan"], diff: "original", tokenUsage: { total: 8 } };
  state()._mutateConv(root, (conv) => ({ ...conv, ...previous }));
  state().setModel("antigravity", "antigravity");
  const pending = state().sendMessage("next", ["test.png"]);
  await preparing.promise;
  const first = chat().activeTurnId;
  assert.equal(chat().syncStage, "ready");
  assert.equal(await state().sendMessage("next", ["test.png"]), false);
  assert.equal(state().queue.length, 0);
  assert.equal(workers, 1);
  assert.equal(state().cancelHistorySync("wrong", first), false);
  assert.equal(state().cancelHistorySync(root, "stale"), false);
  assert.equal(state().cancelHistorySync(root, first), true);
  assert.equal(state().cancelHistorySync(root, first), false);
  assert.equal(chat().syncStage, "rollback");
  assert.equal(await state().sendMessage("next"), false);
  release.resolve();
  assert.equal(await pending, false);
  assert.deepEqual(actions, ["begin", "cancel"]);
  assert.equal(state().handoffs[root], undefined);
  assert.deepEqual(Object.keys(sessions), [root]);
  assert.deepEqual(Array.from(chat().turns), Array.from(turns));
  for (const [key, value] of Object.entries(previous)) assert.equal(chat()[key], value);
  for (const key of ["syncError", "syncStage", "syncing", "activeTurnId", "handoffPhase"]) assert.equal(chat()[key], null);
  assert.equal(requests.length, 0);
  assert.equal(transfers.length, 0);
  assert.equal(state().cancelHistorySync(root, first), false);
  await state().sendMessage("next", ["test.png"]);
  assert.equal(requests.length, 1);
  assert.equal(transfers.length, 1);
  assert.equal(chat().turns.length, 2);
  assert.deepEqual(confirmations, []);
});

test("Stop during Pull keeps the old destination cursor and does not interrupt the model", async () => {
  const { boot, state, root, bridge, requests, transfers, sessions, ids } = switchingFixture("kimi");
  const preparing = Promise.withResolvers();
  const release = Promise.withResolvers();
  let stopped = false;
  await boot(false, {
    agentRuntimeCancel: async () => { stopped = true; },
    async agentRuntimeSyncHistory(request, beforeWrite) {
      if (request.runtime === "kimi") {
        preparing.resolve();
        await release.promise;
      }
      await beforeWrite();
      return bridge.agentRuntimeSyncHistory(request);
    },
  });
  state().setModel("claude", "claude");
  await state().sendMessage("away");
  const prior = state().handoffs[root];
  state().setModel("kimi", "kimi");
  const delivery = state().sendMessage("back");
  await preparing.promise;
  assert.equal(state().activeConversation().handoffPhase, "pull");
  assert.equal(await state().interrupt(), true);
  release.resolve();
  assert.equal(await delivery, false);
  assert.equal(stopped, false);
  assert.equal(state().handoffs[root], prior);
  assert.equal(prior.active, "claude");
  assert.equal(sessions[ids.kimi].turns.length, 1);
  assert.equal(transfers.length, 1);
  assert.equal(requests.length, 1);
  await state().sendMessage("back");
  assert.equal(transfers.length, 2);
  assert.equal(transfers[1].nativeHistory.length, 1);
  assert.equal(requests.length, 2);
});

test("a rejected Codex resume cancels only the unused receipt and retries the original thread once", async () => {
  const { boot, state, root, bridge, requests, imports, confirmations } = switchingFixture("codex");
  let busy = true;
  const actions = [];
  let queries = 0;
  await boot(false, {
    async conversationJournal({ action }) {
      if (action === "workspace") return "workspace";
      actions.push(action);
      return {};
    },
    async codexWriter(id) {
      assert.equal(id, root);
      queries++;
      return { pid: 1234, desktop: true };
    },
    async request(method, params) {
      if (busy && method === "thread/inject_items") throw new Error("thread not found");
      if (busy && method === "thread/resume") throw new Error("thread " + root + " already has an active writer");
      return bridge.request(method, params);
    },
  });
  state().setModel("antigravity", "antigravity");
  await state().sendMessage("away");
  const prior = state().handoffs[root];
  actions.length = 0;
  state().setModel("codex", "codex");
  assert.equal(await state().sendMessage("back"), false);
  assert.deepEqual(actions, ["begin", "writing", "cancel"]);
  assert.equal(queries, 1);
  assert.equal(state().activeConversation().writerBusy.pid, 1234);
  assert.equal(state().activeConversation().syncRetry, true);
  assert.equal(state().activeConversation().pendingReceipt, null);
  assert.equal(state().handoffs[root], prior);
  assert.equal(imports.length, 0);
  assert.equal(requests.length, 1);
  busy = false;
  await state().sendMessage("back");
  assert.equal(imports.length, 1);
  assert.equal(imports[0].threadId, root);
  assert.equal(imports[0].items[0].content[0].text, "away");
  assert.equal(requests.length, 2);
  assert.equal(requests[1].input[0].text, "back");
  assert.deepEqual(confirmations, []);
});

test("rejected turn/start discards just delivery and retry does not import the same history twice", async () => {
  const { boot, state, root, bridge, requests, imports } = switchingFixture("codex");
  let busy = true;
  const actions = [];
  await boot(false, {
    async conversationJournal({ action }) {
      if (action === "workspace") return "workspace";
      actions.push(action);
      return {};
    },
    async request(method, params) {
      if (busy && method === "turn/start") throw new Error("thread " + root + " already has an active writer");
      return bridge.request(method, params);
    },
  });
  state().setModel("kimi", "kimi");
  await state().sendMessage("away");
  state().setModel("codex", "codex");
  actions.length = 0;
  assert.equal(await state().sendMessage("return"), false);
  assert.equal(imports.length, 1);
  assert.equal(requests.length, 1);
  assert.deepEqual(actions, ["begin", "writing", "commit", "begin", "reject"]);
  assert.equal(state().activeConversation().syncRetry, true);
  assert.equal(state().handoffs[root].cursors.codex.through, 2);
  actions.length = 0;
  busy = false;
  await state().sendMessage("return");
  assert.equal(imports.length, 1);
  assert.equal(requests.length, 2);
  assert.equal(requests[1].threadId, root);
  assert.equal(requests[1].input[0].text, "return");
  assert.equal(state().activeConversation().syncError, null);
  assert.ok(!actions.includes("writing"));
});

test("a lost injection acknowledgement stays unconfirmed and cannot be cancelled after submission", async () => {
  const { boot, state, root, bridge, requests, confirmations } = switchingFixture("codex");
  const injected = Promise.withResolvers();
  const finish = Promise.withResolvers();
  const actions = [];
  await boot(false, {
    async conversationJournal({ action }) {
      if (action === "workspace") return "workspace";
      actions.push(action);
      return {};
    },
    async request(method, params) {
      if (method === "thread/inject_items") {
        injected.resolve();
        await finish.promise;
        throw new Error("Connection lost");
      }
      return bridge.request(method, params);
    },
  });
  state().setModel("kimi", "kimi");
  await state().sendMessage("away");
  state().setModel("codex", "codex");
  actions.length = 0;
  const delivery = state().sendMessage("back");
  await injected.promise;
  const chat = () => state().activeConversation();
  assert.equal(chat().syncStage, "saving");
  assert.equal(state().cancelHistorySync(root, chat().activeTurnId), false);
  finish.resolve();
  assert.equal(await delivery, false);
  assert.deepEqual(actions, ["begin", "writing", "unknown"]);
  assert.equal(chat().syncRetry, false);
  assert.equal(requests.length, 1);
  assert.deepEqual(confirmations, []);
});

test("a pending Antigravity transfer is acknowledged inline and never re-sends the draft", async () => {
  const { boot, state, root, requests, transfers, confirmations } = switchingFixture("kimi");
  const operations = [];
  let pending = true;
  await boot(true, {
    async conversationJournal(request) {
      operations.push(request.action);
      if (request.action === "workspace") return "stable";
      if (request.action === "begin" && pending) return { unresolved: "earlier", kind: "fork" };
      if (request.action === "release") {
        assert.equal(request.operation, "earlier");
        assert.equal(request.root, root);
        pending = false;
      }
      return { saved: true };
    },
  });
  state().setModel("antigravity", "antigravity");
  await new Promise((resolve) => setTimeout(resolve, 350));
  assert.deepEqual(operations, []);
  assert.equal(await state().sendMessage("draft"), false);
  const chat = () => state().activeConversation();
  assert.equal(chat().pendingReceipt.operation, "earlier");
  assert.equal(chat().handoffPhase, null);
  assert.equal(chat().activeTurnId, null);
  assert.equal(chat().turns.length, 1);
  assert.equal(await state().sendMessage("draft"), false);
  await state().clearPendingSync(root, "wrong");
  await state().clearPendingSync("different", "earlier");
  assert.deepEqual(operations, ["begin"]);
  assert.deepEqual(confirmations, []);
  assert.equal(requests.length, 0);
  assert.equal(transfers.length, 0);
  await state().clearPendingSync(root, "earlier");
  assert.deepEqual(operations, ["begin", "release"]);
  assert.equal(chat().pendingReceipt, null);
  assert.equal(requests.length, 0);
  assert.equal(transfers.length, 0);
  await state().sendMessage("edited draft");
  assert.equal(requests.length, 1);
  assert.equal(requests[0].prompt, "edited draft");
  assert.equal(transfers.length, 1);
});

test("failed send and queued messages do not transfer a chat to the wrong agent", async () => {
  const { boot, state, requests, saved, root } = switchingFixture("codex");
  await boot(true, { agentRuntimeSend: async () => { throw new Error("offline"); } });
  assert.ok(state().setModel("kimi", "kimi"));
  await state().sendMessage("retry me");
  assert.equal(state().activeConversation().handoffPhase, null);
  assert.equal(state().activeConversation().turns.length, 1);
  assert.equal(JSON.parse(saved.get("community.handoffs"))[root].cursors.kimi.count, 1);
  const pending = Promise.withResolvers();
  await boot(true, { agentRuntimeSend: () => pending.promise });
  assert.ok(state().setModel("kimi", "kimi"));
  const sending = state().sendMessage("now running");
  assert.equal(state().setModel("claude", "claude"), false);
  await state().sendMessage("keep in original chat");
  pending.resolve({ thread: { id: "kimi:session_xyz" }, turns: [] });
  await sending;
  state().newChat();
  await new Promise((resolve) => setTimeout(resolve, 90));
  assert.equal(state().queue[0]?.threadId, root);
  assert.equal(requests.length, 0);
});

test("Antigravity handoffs keep a single live view when history lists the child before the reply", async () => {
  const { boot, root, state, ids, bridge, saved } = switchingFixture("codex");
  const started = Promise.withResolvers();
  const finish = Promise.withResolvers();
  const child = ids.antigravity;
  await boot(true, { async agentRuntimeSend(request) {
    const result = await bridge.agentRuntimeSend(request);
    const emit = (data) => state().handleAgentRuntimeEvent({
      runId: request.runId, runtime: "antigravity", ...data,
    });
    emit({ createdSessionId: child.slice("antigravity:".length) });
    emit({ update: { sessionUpdate: "tool_call", toolCallId: "read", kind: "read", title: "Read" } });
    started.resolve();
    await finish.promise;
    return result;
  } });
  state().setModel("antigravity", "antigravity");
  const sending = state().sendMessage("check structure");
  await started.promise;
  await state().refreshHistory("antigravity");
  assert.equal(state().antigravityThreads.length, 0);
  assert.equal(JSON.parse(saved.get("community.handoffs"))[root].sessions.antigravity, child);
  await state().openThread(child);
  assert.equal(state().activeThreadId, root);
  finish.resolve();
  await sending;
  assert.equal(state().sessionOwners[child], root);
  assert.equal(state().activeConversation().turns.at(-1).items.at(-1).text, "Reply from " + child);
  assert.equal(state().activeConversation().turns.at(-1).items[0].content[0].text, "check structure");
});

test("a warm pull projects only the missing suffix, retaining long replies without clipping", async () => {
  const visible = { status: "completed", items: [
    { type: "userMessage", content: [{ type: "text", text: "next" }] },
    { type: "agentMessage", text: "细节".repeat(12000) },
  ] };
  const turns = new Proxy(Array(20001), { get(target, key) {
    if (key === "length") return target.length;
    assert.equal(key, "20000", "must not project an already delivered prefix");
    return visible;
  } });
  const payload = await nativeSnapshot(turns, 20000);
  assert.equal(payload.length, 1);
  assert.equal(payload[0].reply, visible.items[1].text);
});

test("steering, streaming, approval and interrupt use the native IDs during the first Codex handoff", async () => {
  const { boot, state, bridge, root, ids, saved } = switchingFixture("kimi");
  const accepted = Promise.withResolvers();
  const started = Promise.withResolvers();
  const steers = [];
  let stop;
  await boot(true, {
    request: async (method, params) => {
      if (method === "turn/interrupt") { stop = params; return {}; }
      if (method === "turn/steer") { steers.push(params); return { turnId: "live" }; }
      if (method !== "turn/start") return bridge.request(method, params);
      const data = { threadId: params.threadId, turnId: "live" };
      state().handleNotification("turn/started", { ...data, turn: { id: "live" } });
      state().handleNotification("item/started", { ...data, item: { type: "userMessage", id: "q", content: params.input } });
      state().handleNotification("item/agentMessage/delta", { ...data, itemId: "a", delta: "live answer" });
      state().handleServerRequest({ method: "item/commandExecution/requestApproval", id: 42, params: data });
      started.resolve();
      return accepted.promise;
    },
  });
  assert.ok(state().setModel("codex", "codex"));
  assert.equal(activeCodexId(state()), null);
  const send = state().sendMessage("continue");
  await state().sendMessage("early");
  await started.promise;
  const restored = readHandoffs(JSON.parse(saved.get("community.handoffs")));
  assert.equal(restored.handoffs[root]?.cursors.codex.count, 1);
  assert.equal(restored.handoffs[root]?.cursors.codex.through, 2);
  assert.equal(restored.sessionOwners[ids.codex], root);
  await state().sendMessage("correct", ["image.png"], [{ name: "file", path: "project/file" }]);
  assert.deepEqual(steers.map((s) => s.input[0].text), ["early", "correct"]);
  assert.ok(steers.every((s) => s.expectedTurnId === "live" && s.threadId === ids.codex));
  assert.deepEqual(Array.from(steers[1].input, (i) => i.type), ["text", "mention", "localImage"]);
  assert.notEqual(steers[0].clientUserMessageId, steers[1].clientUserMessageId);
  assert.equal(state().queue.length, 0);
  const live = state().activeConversation().turns.at(-1);
  assert.equal(live.items[0].content[0].text, "continue");
  assert.equal(live.items.find((i) => i.type === "agentMessage").text, "live answer");
  assert.equal(live.items.filter((i) => i.type === "userMessage").length, 3);
  for (const [index, steer] of steers.entries()) {
    const item = { type: "userMessage", id: "native-" + index, clientId: steer.clientUserMessageId, content: steer.input };
    for (const event of ["item/started", "item/completed"]) {
      state().handleNotification(event, { threadId: ids.codex, turnId: "live", item });
    }
  }
  const users = state().activeConversation().turns.at(-1).items.filter((i) => i.type === "userMessage");
  assert.deepEqual(Array.from(users, (i) => i.id), ["q", "native-0", "native-1"]);
  assert.equal(state().approvals[0].threadId, root);
  assert.equal(state().approvals[0].raw.threadId, ids.codex);
  assert.equal(activeCodexId(state()), ids.codex);
  await state().interrupt();
  assert.equal(stop.threadId, ids.codex);
  assert.equal(stop.turnId, "live");
  accepted.resolve({});
  await send;
  assert.equal(state().handoffs[root].hops.length, 1);
});

for (const runtime of ["kimi", "claude", "antigravity"]) {
  test(runtime + " accepts two corrections during one linked run and restores the native turns once", async () => {
    const { boot, state, root, ids, sessions, turn } = switchingFixture("codex");
    const ready = Promise.withResolvers();
    const pending = Promise.withResolvers();
    const deliveries = [];
    await boot(true, {
      agentRuntimeSend: (request) => { ready.resolve(request); return pending.promise; },
      agentRuntimeSteer: async (request) => { deliveries.push(request); return true; },
    });
    assert.ok(state().setModel(runtime, runtime));
    const send = state().sendMessage("start");
    await state().sendMessage("a");
    const { runId, prompt } = await ready.promise;
    const event = (data) => state().handleAgentRuntimeEvent({ runId, runtime, ...data });
    state().handleAgentRuntimeEvent({ runId, runtime: "codex", steering: true });
    assert.equal(deliveries.length, 0);
    event({ steering: true });
    const chunk = (text) => event({ update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } });
    chunk("before");
    await state().sendMessage("b");
    chunk("after");
    assert.deepEqual(deliveries.map((d) => d.prompt), ["a", "b"]);
    assert.ok(deliveries.every((d) => d.runtime === runtime && d.runId === runId));
    assert.equal(state().queue.length, 0);
    assert.deepEqual(Array.from(state().activeConversation().turns.at(-1).items,
      (i) => i.text || i.content[0].text), ["start", "a", "before", "b", "after"]);
    const id = ids[runtime];
    const turns = (runtime === "claude" ? [prompt, "a\nb"] : [prompt, "a", "b"]).map((p) => turn(id, p));
    sessions[id] = { thread: { id, cwd: "C:/project" }, turns: [...sessions[root].turns, ...turns] };
    pending.resolve({ ...sessions[id], steerCount: 2, turnCount: turns.length + 1 });
    await send;
    assert.equal(state().handoffs[root].hops[0].count, turns.length);
    const prompts = () => Array.from(state().activeConversation().turns, (t) => t.items[0].content[0].text).join("\n");
    assert.equal(prompts(), "Original objective\nstart\na\nb");
    await boot();
    assert.equal(prompts(), "Original objective\nstart\na\nb");
  });
}

test("a stale external input is queued once without a duplicate user item", async () => {
  const { boot, state, root, sessions } = switchingFixture("kimi");
  const ready = Promise.withResolvers();
  const pending = Promise.withResolvers();
  await boot(true, {
    agentRuntimeSend: (request) => { ready.resolve(request); return pending.promise; },
    agentRuntimeSteer: async () => false,
  });
  const send = state().sendMessage("run");
  const { runId, runtime } = await ready.promise;
  state().handleAgentRuntimeEvent({ runId, runtime, steering: true });
  await state().sendMessage("late correction");
  assert.equal(state().activeConversation().turns.at(-1).items.length, 1);
  assert.deepEqual(Array.from(state().queue, (q) => q.text), ["late correction"]);
  state().newChat();
  pending.resolve(sessions[root]);
  await send;
});

test("invalid saved provider IDs cannot redirect a native session", () => {
  const entry = {
    origin: "codex", sessions: { codex: "a", kimi: "claude:wrong" },
    hops: [{ runtime: "kimi", id: randomUUID() }],
  };
  assert.deepEqual(readHandoffs({ a: entry }), { handoffs: {}, sessionOwners: {} });
});

test("sidebar edits and pins persist locally without patching the source agent's project file", async () => {
  const saved = new Map();
  const storage = {
    getItem: (key) => saved.get(key) ?? null,
    setItem: (key, value) => saved.set(key, value),
  };
  const writes = [];
  const boot = () => createStore(() => writes.push("rpc"), { gsPatch: () => writes.push("gs") }, storage);
  const state = boot().getState();
  state.addLocalProject("/a");
  state.togglePinnedThread("claude:1");
  state.togglePinnedProjectId("folder:/a");
  state.setSidebarEdit("projectNames", "a", "Local title");
  state.setSidebarEdit("moves", "claude:1", { id: "claude:other" });
  state.setSidebarEdit("hiddenProjects", "a", true);
  await state.renameThread("claude:1", "Local name");
  const reloaded = boot().getState();
  assert.equal(reloaded.pinnedThreadIds[0], "claude:1");
  assert.equal(reloaded.pinnedProjectIds[0], "folder:/a");
  assert.equal(reloaded.sidebarEdits.projectNames.a, "Local title");
  assert.equal(reloaded.sidebarEdits.threadNames["claude:1"], "Local name");
  assert.equal(reloaded.sidebarEdits.moves["claude:1"].id, "claude:other");
  assert.equal(reloaded.sidebarEdits.hiddenProjects.a, true);
  reloaded.setSidebarEdit("hiddenProjects", "a", null);
  assert.equal(boot().getState().sidebarEdits.hiddenProjects.a, undefined);
  assert.deepEqual(writes, []);
});

test("linking a second root keeps pre-existing single-repo chats isolated until separately added", async () => {
  const { boot, state, requests } = switchingFixture("codex");
  await boot();
  const cwd = "C:/project";
  const first = state().addLocalProject(cwd);
  state().newChat();
  state().setCwd(cwd, first.id);
  state().setModel("codex", "codex");
  await state().sendMessage("Only this folder");
  const old = state().activeThreadId;
  assert.equal(requests.at(-1).communityProjectId, "single:c:/project");
  state().linkRepository(first.id, "C:/web");
  await state().sendMessage("Still only that folder");
  assert.equal(requests.at(-1).communityProjectId, "single:c:/project");
  state().newChat();
  state().setCwd(cwd, first.id);
  await state().sendMessage("Both");
  const both = state().activeThreadId;
  assert.equal(requests.at(-1).communityProjectId, first.id);
  const separate = state().addLocalProject(cwd);
  assert.deepEqual(Array.from(separate.rootPaths), [cwd]);
  assert.equal(state().addLocalProject("c:/PROJECT/").id, separate.id);
  assert.equal(state().projectLayout.standalone.length, 1);
  state().setSidebarEdit("moves", both, { id: separate.id });
  state().setCwd(cwd, separate.id);
  await boot();
  assert.equal(state().draftProjectId, separate.id);
  assert.equal(state().workspaceId({ id: old, cwd }), separate.id);
  assert.equal(state().workspaceId({ id: both, cwd }), first.id);
  await state().openThread(both);
  state().setModel("kimi", "kimi");
  await state().sendMessage("Keep both");
  assert.equal(requests.at(-1).communityProjectId, first.id);
  const branch = await state().forkConversation(state().activeConversation().turns[0]);
  assert.equal(state().sidebarEdits.workspaces[branch], first.id);
});

for (const runtime of allAgents) {
  test(`new ${runtime} chat binds the selected project before a later draft changes it`, async () => {
    const { boot, state, requests, bridge } = switchingFixture(runtime);
    const starts = [];
    await boot(true, { request: async (method, params) => {
      if (method === "thread/start") starts.push(params);
      return bridge.request(method, params);
    } });
    const cwd = "C:/project";
    const project = state().addLocalProject(cwd);
    state().linkRepository(project.id, "C:/web");
    const single = state().addLocalProject(cwd);
    for (const [selected, next] of [[project, single], [single, project]]) {
      state().newChat();
      state().setCwd(cwd, selected.id);
      state().setModel(runtime, runtime);
      const pending = state().sendMessage("Check workspace");
      state().setCwd(cwd, next.id);
      await pending;
      if (runtime === "codex") assert.equal(starts.at(-1).communityProjectId, selected.id);
      assert.equal(requests.at(-1).communityProjectId, selected.id);
      assert.equal(state().sidebarEdits.workspaces[state().activeThreadId], selected.id);
    }
  });
}

test("project links, favorites and sorting survive reload without writing native state or changing cwd", () => {
  const saved = new Map();
  const storage = {
    getItem: (key) => saved.get(key) ?? null,
    setItem: (key, value) => saved.set(key, value),
  };
  const writes = [];
  const boot = () => createStore(null, { gsPatch: () => writes.push("gs") }, storage);
  const store = boot();
  store.setState({ activeThreadId: "keep-me", cwd: "/original" });
  const state = store.getState();
  state.addLocalProject("/one");
  state.addLocalProject("/two");
  state.addLocalProject("/three");
  state.setProjectOrder(["folder:/three", "folder:/one", "folder:/two"]);
  state.toggleFavoriteProject("folder:/one");
  state.toggleFavoriteProject("folder:/three");
  assert.ok(state.linkRepository("folder:/one", "/two"));
  assert.equal(state.linkRepository("folder:/one", "/two/"), false);
  assert.equal(state.linkRepository("folder:/two", "/one"), false);
  assert.equal(store.getState().activeThreadId, "keep-me");
  assert.equal(store.getState().cwd, "/original");
  const reloaded = boot().getState();
  assert.deepEqual(Array.from(reloaded.projectLayout.favorites), ["folder:/one", "folder:/three"]);
  assert.deepEqual(Array.from(reloaded.projectLayout.order), ["folder:/three", "folder:/one", "folder:/two"]);
  assert.equal(reloaded.projectLayout.links[0].to, "/two");
  reloaded.togglePinnedProject("/two/sub");
  assert.equal(boot().getState().pinnedProjectIds[0], "folder:/one");
  reloaded.unlinkRepository(reloaded.projectLayout.links[0]);
  assert.equal(boot().getState().projectLayout.links.length, 0);
  assert.deepEqual(writes, []);
});

test("provider usage drops failed, signed-out, disabled and superseded account replies", async () => {
  const replies = [];
  const state = createStore(null, {
    agentRuntimeAccount: () => new Promise((resolve, reject) => replies.push({ resolve, reject })),
  }).getState;
  const login = () => state().applyExternalAuth({ kimi: { loggedIn: true } });
  const request = () => state().refreshExternalAccount("kimi");
  login();
  const older = request();
  const newer = request();
  replies[1].resolve({ quota: 12 });
  await newer;
  replies[0].resolve({ quota: 80 });
  await older;
  assert.equal(state().externalAccounts.kimi.quota, 12);
  const failed = request();
  replies[2].reject(new Error("offline"));
  await failed;
  assert.equal(state().externalAccounts.kimi, null);
  assert.equal(state().externalAccountErrors.kimi, "offline");
  const beforeLogout = request();
  state().applyExternalAuth({});
  login();
  replies[3].resolve({ quota: 32 });
  await beforeLogout;
  assert.equal(state().externalAccounts.kimi, null);
  assert.equal(state().externalAccountLoading.kimi, false);
  const beforeRemoval = request();
  state().setProviderStatus("kimi", "disabled");
  replies[4].resolve({ quota: 23 });
  await beforeRemoval;
  assert.equal(state().externalAccounts.kimi, null);
  assert.equal(state().externalAccountLoading.kimi, false);
});

test("Antigravity rechecks on every reopen, joins overlapping reads and keeps the last successful timestamp", async () => {
  const replies = [];
  const store = createStore(null, {
    agentRuntimeAccount: (runtime, refresh) => {
      const pending = Promise.withResolvers();
      replies.push({ runtime, refresh, ...pending });
      return pending.promise;
    },
  });
  const get = store.getState;
  store.setState({ providers: { ...get().providers, antigravity: "enabled" } });
  const read = (refresh = false) => get().refreshExternalAccount("antigravity", { refresh });
  const account = () => get().externalAccounts.antigravity;
  const sample = { groups: [{ buckets: [{ name: "example", remaining: 41 }] }] };
  const first = read();
  const again = read();
  assert.equal(replies.length, 1);
  assert.equal(replies[0].runtime, "antigravity");
  assert.equal(get().externalAccountLoading.antigravity, true);
  replies[0].resolve(sample);
  assert.equal(await first, await again);
  const before = account();
  assert.ok(before.checkedAt > 0);
  const reopened = read();
  const overlapping = read();
  assert.equal(replies.length, 2);
  assert.equal(replies[1].refresh, false);
  assert.equal(account(), before);
  assert.equal(get().externalAccountLoading.antigravity, true);
  replies[1].resolve({ groups: [{ buckets: [{ name: "example", remaining: 38 }] }] });
  assert.equal(await reopened, await overlapping);
  const last = account();
  assert.equal(last.groups[0].buckets[0].remaining, 38);
  assert.equal(get().externalAccountLoading.antigravity, false);
  const forced = read(true);
  assert.equal(replies[2].refresh, true);
  assert.equal(account(), last);
  assert.equal(get().externalAccountLoading.antigravity, true);
  replies[2].reject(new Error("offline"));
  await forced;
  assert.equal(account(), last);
  assert.equal(get().externalAccountLoading.antigravity, false);
  assert.equal(get().externalAccountErrors.antigravity, "offline");
  const retry = read();
  replies[3].resolve({ groups: [] });
  await retry;
  assert.deepEqual(account().groups, []);
  const afterEmpty = read();
  replies[4].resolve(sample);
  await afterEmpty;
  const beforeLogout = read();
  assert.equal(replies.length, 6);
  get().applyExternalAuth({});
  replies[5].resolve(sample);
  await beforeLogout;
  assert.equal(account(), null);
  assert.equal(get().externalAccountLoading.antigravity, false);
});

test("Antigravity keeps the displayed reading across slow automatic rechecks and inconclusive login probes", async () => {
  const replies = [];
  const store = createStore(null, {
    agentRuntimeAccount: () => {
      const pending = Promise.withResolvers();
      replies.push(pending);
      return pending.promise;
    },
  });
  const get = store.getState;
  const runtime = "antigravity";
  const reading = (remaining) => ({ groups: [{ name: "models", buckets: [
    { name: "example", remaining, reset: "2030-01-01T05:00:00Z" },
    { name: "empty", remaining: 0 },
  ] }] });
  store.setState({ providers: { ...get().providers, antigravity: "enabled" } });
  get().applyExternalAuth({ antigravity: { loggedIn: true } });
  const first = get().refreshExternalAccount(runtime);
  replies[0].resolve(reading(72));
  const previous = await first;
  const frames = [];
  const stop = store.subscribe((s) => frames.push({
    reading: s.externalAccounts[runtime], loading: s.externalAccountLoading[runtime],
    connected: s.externalAuth[runtime]?.loggedIn,
  }));
  const afterTurn = () => get().refreshExternalAccount(runtime, { recheckWhen: () => true });
  const pending = afterTurn();
  get().applyExternalAuth(null);
  get().applyExternalAuth({ antigravity: { loggedIn: false, failed: true } });
  const joined = afterTurn();
  afterTurn();
  assert.equal(replies.length, 2);
  replies[1].resolve({ groups: [] });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(replies.length, 3);
  assert.equal(get().externalAccounts[runtime], previous);
  get().applyExternalAuth({ antigravity: { loggedIn: true } });
  replies[2].resolve(reading(64));
  assert.equal(await pending, await joined);
  stop();
  assert.ok(frames.length >= 4);
  assert.ok(frames.slice(0, -1).every((f) => f.reading === previous && f.loading && f.connected));
  assert.equal(frames.at(-1).reading.groups[0].buckets[0].remaining, 64);
  assert.equal(frames.at(-1).loading, false);
  const last = get().externalAccounts[runtime];
  const malformed = afterTurn();
  replies[3].resolve(null);
  await malformed;
  assert.equal(get().externalAccounts[runtime], last);
  assert.ok(get().externalAccountErrors[runtime]);
  get().applyExternalAuth({ antigravity: { loggedIn: false, failed: false } });
  assert.equal(get().externalAccounts[runtime], null);
});

test("Antigravity invalidates old quota replies on account switch and CLI changes", async () => {
  const old = Promise.withResolvers();
  const store = createStore(null, {
    agentRuntimeAccount: () => old.promise,
    agentRuntimeLogin: async () => {},
  });
  const get = store.getState;
  store.setState({
    providers: { ...get().providers, antigravity: "enabled" },
    refreshExternalAuth() {}, refreshRuntimeCatalog() {},
  });
  const pending = get().refreshExternalAccount("antigravity");
  await get().startExternalLogin("antigravity");
  const current = { groups: [{ buckets: [{ remaining: 17 }] }], checkedAt: Date.now() };
  store.setState({ externalAccounts: { antigravity: current } });
  old.resolve({ groups: [] });
  await pending;
  assert.equal(get().externalAccounts.antigravity, current);
  get().applyCliProgress({ runtime: "antigravity", done: true, success: true });
  assert.equal(get().externalAccounts.antigravity, null);
});

test("CLI controls coalesce installs, ignore stale discovery and keep login separate", async () => {
  const downloads = Promise.withResolvers();
  const stale = Promise.withResolvers();
  const calls = [];
  let first = true;
  let kimi = { source: "missing", managed: false };
  const { useStore, runtimeConnected } = createRenderer(null, {
    agentCliStatus: async () => {
      if (first) { first = false; return stale.promise; }
      return { kimi, claude: { source: "external", managed: false } };
    },
    agentRuntimePrepare: async (id) => {
      calls.push("prepare-" + id);
      await downloads.promise;
      kimi = { source: "managed", managed: true };
    },
    agentRuntimeUninstall: async (id) => {
      calls.push("remove-" + id);
      kimi = { source: "missing", managed: false };
    },
    agentRuntimeLogin: async (id) => calls.push("login-" + id),
  });
  const get = useStore.getState;
  useStore.setState({ externalAuth: { kimi: { loggedIn: true } }, refreshRuntimeCatalog() {} });
  const reading = get().refreshCliStatus();
  await get().refreshCliStatus();
  assert.equal(runtimeConnected(get(), "kimi"), false);
  await get().changeCli("claude", "remove");
  const install = get().changeCli("kimi", "install");
  get().applyCliProgress({ runtime: "kimi", detail: { step: "download", received: 32, total: 64 } });
  await get().changeCli("kimi", "install");
  stale.resolve({ kimi: { source: "external" } });
  await reading;
  assert.equal(get().cliActivity.detail.received, 32);
  assert.equal(get().cliStatus.kimi.source, "missing");
  downloads.resolve();
  await install;
  assert.equal(get().cliActivity, null);
  assert.equal(get().cliStatus.kimi.source, "managed");
  assert.equal(runtimeConnected(get(), "kimi"), true);
  assert.deepEqual(calls, ["prepare-kimi"]);
  await get().startExternalLogin("kimi");
  await get().changeCli("kimi", "remove");
  assert.equal(runtimeConnected(get(), "kimi"), false);
  assert.equal(get().externalAuth.kimi.loggedIn, true);
  assert.deepEqual(calls, ["prepare-kimi", "login-kimi", "remove-kimi"]);
});

test("failed CLI installation permits retry without exposing the download URL", async () => {
  let attempts = 0;
  const store = createStore(null, {
    agentCliStatus: async () => ({ codex: { source: attempts < 2 ? "missing" : "managed", managed: attempts >= 2 } }),
    agentRuntimePrepare: async () => {
      if (++attempts === 1) throw new Error("DIGEST_MISMATCH https://example.invalid/signed");
    },
  });
  const get = store.getState;
  await get().refreshCliStatus();
  await get().changeCli("codex", "install");
  assert.equal(get().cliErrors.codex, "verify");
  assert.equal(get().cliActivity, null);
  await get().changeCli("codex", "install");
  assert.equal(get().cliErrors.codex, null);
  assert.equal(get().cliStatus.codex.source, "managed");
  assert.equal(attempts, 2);
});

test("provider changes persist, block late history and catalog replies, and never remove native chats", async () => {
  const saved = new Map();
  const storage = {
    getItem: (key) => saved.get(key) ?? null,
    setItem: (key, value) => saved.set(key, value),
  };
  const history = Promise.withResolvers();
  const models = Promise.withResolvers();
  const calls = [];
  const boot = () => createRenderer(async (method) => { calls.push(method); return {}; }, {
    kimiHistoryList: () => { calls.push("kimi"); return history.promise; },
    agentRuntimeCatalog: () => { calls.push("catalog"); return models.promise; },
    agentRuntimeAuthStatus: async () => { calls.push("auth"); return { kimi: { loggedIn: true } }; },
  }, storage);
  const { useStore, runtimeConnected } = boot();
  const get = useStore.getState;
  const row = { id: "kimi:session", source: "kimi" };
  useStore.setState({
    accountChecked: true, externalAuthChecked: true, externalAuth: { kimi: { loggedIn: true } },
    runtime: "kimi", activeThreadId: row.id, kimiThreads: [row], threads: [{ id: "native" }],
    modelsByRuntime: { codex: [{ model: "gpt" }], kimi: [{ model: "k3" }], claude: [] },
  });
  const pending = [get().loadKimiThreads(), get().refreshRuntimeCatalog()];
  assert.equal(get().setProviderStatus("unknown", "enabled"), false);
  assert.equal(get().setProviderStatus("kimi", "disabled"), true);
  assert.equal(get().runtime, "codex");
  assert.equal(get().activeThreadId, null);
  assert.equal(get().model, "gpt");
  assert.equal(get().threads[0].id, "native");
  assert.equal(get().setRuntime("kimi", { force: true }), false);
  assert.equal(get().setModel("k3", "kimi"), false);
  await get().openThread(row.id);
  assert.equal(get().activeThreadId, null);
  assert.equal(get().setProviderStatus("claude", "removed"), true);
  history.resolve({ sessions: [row] });
  models.resolve({ kimi: { available: true, models: [{ model: "k3" }] } });
  await Promise.all(pending);
  assert.equal(get().kimiThreads.length, 0);
  assert.equal(get().modelsByRuntime.kimi.length, 0);
  assert.equal(get().kimiThreadsLoading, false);
  assert.equal(runtimeConnected(get(), "kimi"), false);
  await Promise.all([get().loadKimiThreads(), get().refreshRuntimeCatalog(), get().refreshExternalAuth()]);
  assert.deepEqual(calls, ["kimi", "catalog"]);
  const restored = boot().useStore.getState;
  assert.equal(restored().providers.kimi, "disabled");
  assert.equal(restored().providers.claude, "removed");
  assert.equal(restored().setProviderStatus("kimi", "enabled"), true);
  assert.equal(restored().setProviderStatus("kimi", "enabled"), false);
  await new Promise(setImmediate);
  assert.equal(restored().kimiThreads[0].id, row.id);
  assert.equal(restored().modelsByRuntime.kimi[0].model, "k3");
  assert.deepEqual(calls, ["kimi", "catalog", "kimi", "auth", "catalog"]);
});

test("a provider cannot be removed mid-task and the last provider can be added back from an empty list", async () => {
  const calls = [];
  const store = createStore(async (method) => { calls.push(method); return {}; }, {
    agentRuntimeAuthStatus: async () => ({ kimi: { loggedIn: true } }),
    agentRuntimeCatalog: async () => ({ kimi: { models: [{ model: "k3" }] } }),
    kimiHistoryList: async () => ({ sessions: [] }),
  });
  const get = store.getState;
  store.setState({ conversations: { x: { runRuntime: "kimi", activeTurnId: "turn" } }, toast() {} });
  assert.equal(get().setProviderStatus("kimi", "removed"), false);
  store.setState({ conversations: {}, queue: [{ threadId: "x", runtime: "kimi" }] });
  assert.equal(get().setProviderStatus("kimi", "disabled"), false);
  store.setState({ queue: [] });
  for (const id of ["kimi", "claude", "codex"]) assert.equal(get().setProviderStatus(id, "removed"), true);
  await Promise.all([get().bootstrap(), get().refreshExternalAuth(), get().loadThreads(), get().sendMessage("blocked")]);
  assert.deepEqual(calls, ["config/read"]);
  assert.equal(get().accountChecked && get().externalAuthChecked, true);
  assert.equal(get().runtime, null);
  assert.equal(get().setProviderStatus("kimi", "enabled"), true);
  await new Promise(setImmediate);
  assert.equal(get().runtime, "kimi");
  assert.equal(get().model, "k3");
});

test("turning off a provider never routes a linked chat to an unrelated agent", async () => {
  const { root, boot, state, requests, saved } = switchingFixture("codex");
  await boot();
  assert.ok(state().setModel("kimi", "kimi"));
  await state().sendMessage("follow up");
  const link = saved.get("community.handoffs");
  assert.ok(link);
  state().setProviderStatus("kimi", "disabled");
  await state().openThread(root);
  assert.equal(state().activeThreadId, null);
  assert.equal(state().isChatHidden(root), true);
  assert.equal(saved.get("community.handoffs"), link);
  assert.equal(requests.length, 1);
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

test("Antigravity is opt-in and cannot delay local models or route Claude by name", async () => {
  const agy = Promise.withResolvers();
  const local = { model: "sonnet" };
  const store = createStore(async () => ({}), {
    agentRuntimeCatalog: async (_refresh, requested) => requested.includes("antigravity")
      ? agy.promise : { claude: { models: [local] } },
    antigravityHistoryRead: async (id) => ({
      thread: { id, modelId: "sonnet-medium" }, turns: [],
    }),
  });
  const get = store.getState;
  assert.equal(get().providers.antigravity, "removed");
  assert.equal(get().setRuntime("antigravity"), false);
  store.setState({
    providers: { ...get().providers, antigravity: "enabled" },
    externalAuth: { claude: { loggedIn: true }, antigravity: { loggedIn: true } },
    toast() {},
  });
  const refresh = get().refreshRuntimeCatalog(false);
  await get().openThread("antigravity:example");
  assert.equal(get().runtime, "antigravity");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(get().modelsByRuntime.claude[0], local);
  agy.resolve({ antigravity: { models: [
    { model: "gemini" },
    { model: "sonnet", variants: { medium: "sonnet-medium" }, supportedReasoningEfforts: [{ reasoningEffort: "medium" }] },
  ] } });
  await refresh;
  assert.equal(get().model, "sonnet");
  assert.equal(get().effort, "medium");
  assert.ok(get().setModel("gemini"));
  assert.ok(get().setModel("sonnet"));
  assert.equal(get().runtime, "antigravity");
  assert.equal(get().handoffs["antigravity:example"], undefined);
});

test("a delayed external catalog cannot undo a successful retry or a model switch", async () => {
  const first = Promise.withResolvers();
  const second = Promise.withResolvers();
  const requests = [first, second];
  const store = createStore(async () => ({ data: [{ model: "gpt" }] }), {
    agentRuntimeCatalog: () => requests.shift().promise,
  });
  store.setState({
    runtime: "kimi",
    model: "k3",
    externalAuth: { kimi: { loggedIn: true }, claude: { loggedIn: true } },
  });
  const state = store.getState();
  const startup = state.refreshRuntimeCatalog();
  const retry = state.refreshRuntimeCatalog();
  second.resolve({
    kimi: { available: true, models: [{ model: "k3" }] },
    claude: { available: true, models: [{ model: "sonnet" }] },
  });
  await retry;
  assert.equal(state.setModel("sonnet", "claude"), true);
  first.resolve({ kimi: { available: false, models: [] } });
  await startup;
  await state.refreshCodexModels();
  assert.equal(store.getState().runtime, "claude");
  assert.equal(store.getState().model, "sonnet");
  assert.equal(state.setModel("gpt", "codex"), true);
  assert.equal(state.setModel("k3", "kimi"), true);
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
