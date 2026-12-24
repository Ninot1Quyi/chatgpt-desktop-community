import assert from "node:assert/strict";
import test from "node:test";
import { pollWhileVisible, refreshOnFocus, whileVisible } from "../renderer/src/lib/visibility.mjs";

function page(t) {
  globalThis.document = new EventTarget();
  t.after(() => { delete globalThis.document; });
  return (hidden) => {
    document.hidden = hidden;
    document.dispatchEvent(new Event("visibilitychange"));
  };
}

test("switching windows coalesces history sync, cancels on blur and never polls", (t) => {
  page(t)(false);
  globalThis.window = new EventTarget();
  t.after(() => { delete globalThis.window; });
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  const refresh = t.mock.fn();
  const stop = refreshOnFocus(refresh, 10000);
  const focus = () => window.dispatchEvent(new Event("focus"));
  const blur = () => window.dispatchEvent(new Event("blur"));
  focus();
  blur();
  t.mock.timers.tick(200);
  assert.equal(refresh.mock.callCount(), 0);
  focus();
  t.mock.timers.tick(200);
  assert.equal(refresh.mock.callCount(), 1);
  for (let i = 0; i < 5; i++) {
    blur();
    focus();
    t.mock.timers.tick(500);
  }
  assert.equal(refresh.mock.callCount(), 1);
  t.mock.timers.tick(8000);
  assert.equal(refresh.mock.callCount(), 2);
  t.mock.timers.tick(60000);
  focus();
  stop();
  t.mock.timers.tick(1000);
  assert.equal(refresh.mock.callCount(), 2);
});

test("UI subscriptions detach on hide, resume once and stay detached after unmount", (t) => {
  const hide = page(t);
  hide(true);
  let attached = 0;
  const stop = whileVisible(() => {
    attached++;
    return () => { attached--; };
  });
  assert.equal(attached, 0);
  hide(false);
  hide(false);
  assert.equal(attached, 1);
  hide(true);
  assert.equal(attached, 0);
  hide(false);
  assert.equal(attached, 1);
  stop();
  hide(false);
  assert.equal(attached, 0);
});

test("hidden panels skip polling and resume without overlapping or replaying missed ticks", async (t) => {
  const hide = page(t);
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  const request = Promise.withResolvers();
  const refresh = t.mock.fn(() => request.promise);
  const stop = pollWhileVisible(refresh, 1000);
  t.mock.timers.tick(1000);
  assert.equal(refresh.mock.callCount(), 1);
  request.resolve();
  await request.promise;
  hide(true);
  t.mock.timers.tick(60000);
  assert.equal(refresh.mock.callCount(), 1);
  hide(false);
  assert.equal(refresh.mock.callCount(), 2);
  await request.promise;
  hide(true);
  hide(false);
  assert.equal(refresh.mock.callCount(), 2);
  t.mock.timers.tick(1000);
  assert.equal(refresh.mock.callCount(), 3);
  stop();
  t.mock.timers.tick(60000);
  assert.equal(refresh.mock.callCount(), 3);
});
