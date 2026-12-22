const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const test = require("node:test");
const { createLazyWindow } = require("./lazy-window.cjs");

function fixture() {
  const created = [];
  const shown = [];
  const popup = createLazyWindow(() => {
    const win = new EventEmitter();
    win.visible = false;
    win.hide = () => { win.visible = false; };
    win.isVisible = () => win.visible;
    created.push(win);
    return win;
  }, (win) => {
    win.visible = true;
    shown.push(win);
  });
  return { popup, created, shown };
}

test("auxiliary windows only start on demand and reuse the same renderer", () => {
  const { popup, created, shown } = fixture();
  popup.hide();
  assert.equal(created.length, 0);
  popup.toggle();
  assert.equal(created.length, 1);
  assert.equal(shown.length, 0);
  const first = popup.current();
  first.emit("ready-to-show");
  assert.deepEqual(shown, [first]);
  popup.toggle();
  assert.equal(first.visible, false);
  popup.toggle();
  assert.deepEqual(shown, [first, first]);
  assert.equal(created.length, 1);
});

test("a second toggle or hide before the first paint cancels the pending show", () => {
  for (const cancel of ["toggle", "hide"]) {
    const { popup, created, shown } = fixture();
    popup.toggle();
    popup[cancel]();
    created[0].emit("ready-to-show");
    assert.equal(shown.length, 0);
    popup.toggle();
    assert.deepEqual(shown, [created[0]]);
    assert.equal(created.length, 1);
  }
});

test("a closed popout is recreated and stale load events cannot show it", () => {
  const { popup, created, shown } = fixture();
  popup.toggle();
  created[0].emit("closed");
  assert.equal(popup.current(), null);
  popup.toggle();
  created[0].emit("ready-to-show");
  created[1].emit("ready-to-show");
  assert.deepEqual(shown, [created[1]]);
});
