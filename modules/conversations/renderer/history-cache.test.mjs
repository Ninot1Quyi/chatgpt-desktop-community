import assert from "node:assert/strict";
import test from "node:test";
import { trimHistory, watchHistoryCache } from "./history-cache.mjs";

test("only idle, reloadable histories are evicted, in last-visit order", () => {
  const conversations = {};
  const chat = (id, extra) => { conversations[id] = { loaded: true, turns: [], ...extra }; };
  for (const id of ["shown", "one", "two", "three", "four", "queue", "approval", "local-thread:1", "external"]) chat(id);
  chat("running", { activeTurnId: "a" });
  chat("loading", { loading: true });
  chat("error", { error: "retry" });
  chat("optimistic", { turns: [{ id: "local-turn:1" }] });
  chat("diff", { diff: "pending" });
  const state = {
    conversations, activeThreadId: "shown", approvals: [{ params: { threadId: "approval" } }],
    queue: [{ threadId: "queue" }], externalRunContexts: { active: { threadId: "external" } },
  };
  const recent = new Map([["one", 2], ["two", 1], ["three", 4], ["four", 3]]);
  const visible = trimHistory(state, recent, 3);
  assert.deepEqual(Object.keys(visible), Object.keys(conversations).filter((id) => id !== "two"));
  assert.equal(visible.shown, conversations.shown);
  assert.equal(trimHistory({ ...state, conversations: visible }, recent, 3), visible);
  const hidden = trimHistory(state, recent, 1);
  assert.deepEqual(Object.keys(hidden), Object.keys(conversations).filter((id) => !["one", "two", "four"].includes(id)));
});

test("minimizing keeps the current and last visited chat and removes subscriptions on teardown", () => {
  const doc = new EventTarget();
  const entry = { loaded: true, turns: [] };
  const state = { activeThreadId: "c", conversations: { a: entry, b: entry, c: entry }, approvals: [], queue: [], externalRunContexts: {} };
  let listener;
  const stop = watchHistoryCache({
    getState: () => state,
    setState: (patch) => Object.assign(state, patch),
    subscribe(fn) {
      listener = fn;
      return () => { listener = null; };
    },
  }, doc);
  listener(state, { activeThreadId: "b" });
  doc.hidden = true;
  doc.dispatchEvent(new Event("visibilitychange"));
  assert.deepEqual(Object.keys(state.conversations), ["b", "c"]);
  stop();
  assert.equal(listener, null);
});
