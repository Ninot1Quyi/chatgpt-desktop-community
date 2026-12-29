import assert from "node:assert/strict";
import test from "node:test";
import { rust } from "./native-test.mjs";

const view = rust("modules/conversations/native/mod.rs");
const composer = rust("modules/conversations/native/composer.rs");
const scroll = rust("modules/conversations/native/find.rs");

test("the composer stays outside the scrollable conversation list", () => {
  const messages = view.indexOf("list(self.scroll.clone()");
  const body = view.indexOf("page = page.child(body)");
  const input = view.indexOf("child(self.composer(cx))");
  assert.ok(messages >= 0 && body > messages && input > body);
  assert.ok(composer.includes("let inset = if compact { 8. } else { 16. }"));
  assert.ok(composer.includes(".pb(ui_size(inset))"));
});

test("scroll to bottom stays above the composer and restores native tail following", () => {
  assert.match(view, /if !self.following[\s\S]*?cmd\("scrollBottom"\)[\s\S]*?page = page.child\(body\)/);
  assert.ok(composer.includes('"scrollBottom" => self.follow_end()'));
  assert.ok(scroll.includes("self.scroll.set_follow_mode(FollowMode::Tail)"));
});

test("selection suspends anchoring before the first selected character", () => {
  assert.match(view, /MouseButton::Left[\s\S]*?message_press = Some\(event.position\)[\s\S]*?pause_following_tail/);
  assert.match(scroll, /message_press.take\(\)[\s\S]*?self.follow_end\(\);[\s\S]*?self.following = false/);
  assert.ok(rust("main/native/src/desktop.rs").includes("app.finish_message_selection(event.position"));
});
