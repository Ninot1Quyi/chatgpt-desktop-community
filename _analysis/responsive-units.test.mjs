import assert from "node:assert/strict";
import test from "node:test";
import { rust } from "./native-test.mjs";

test("the native layout keeps logical pixel scaling for window elements", () => {
  const ui = rust("main/native/src/ui.rs");
  assert.ok(ui.includes("fn ui_size"));
  assert.ok(rust("modules/conversations/native/composer.rs").includes("ui_size(inset)"));
});
test("panel sizing previews locally and writes only a ratio on release", () => {
  const layout = rust("modules/desktop-shell/native/layout.rs");
  const drag = layout.slice(layout.indexOf("fn drag_move("), layout.indexOf("fn drag_end("));
  assert.ok(drag.includes("drag.track("));
  assert.doesNotMatch(drag, /self\.act\("ui"/);
  assert.ok(layout.includes("self.layout.drag.take().and_then(Drag::commit)"));
  assert.ok(layout.includes('"rightPanelRatio"') && layout.includes('"sidebarRatio"'));
});
