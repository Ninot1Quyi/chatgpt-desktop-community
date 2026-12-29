import assert from "node:assert/strict";
import test from "node:test";
import { rust } from "./native-test.mjs";

const mac = rust("modules/desktop-shell/implementations/macos-native/chrome.rs");
const win = rust("modules/desktop-shell/implementations/windows-frameless/chrome.rs");

test("titlebar drag and double click target the originating Mac window", () => {
  assert.ok(mac.includes("w.start_window_move()"));
  assert.ok(mac.includes("w.zoom_window()"));
  assert.ok(mac.includes("self.mac_controls(cx).child(drag_surface())"));
});

test("Windows delegates dragging and system controls to native hit testing", () => {
  assert.ok(win.includes("window_control_area(WindowControlArea::Drag)"));
  const host = rust("modules/desktop-shell/implementations/windows-frameless/native.rs");
  for (const hit of ["HTCAPTION", "HTCLIENT", "HTMINBUTTON", "HTMAXBUTTON", "HTCLOSE"]) assert.ok(host.includes(hit));
});
