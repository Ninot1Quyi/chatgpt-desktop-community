import assert from "node:assert/strict";
import test from "node:test";
import { rust } from "./native-test.mjs";

test("work details animate on first and later opens unless searching or reducing motion", () => {
  const source = rust("modules/conversations/native/activity.rs");
  const group = source.slice(source.indexOf("fn work_group("), source.indexOf("fn change_rows("));
  assert.match(group, /if found \|\| self\.reduce_motion\(cx\)/);
  assert.match(group, /content\.with_animation\([\s\S]*?details-\{key\}[\s\S]*?\.opacity\(progress\)/);
  assert.doesNotMatch(group, /first_render|first_open/);
});
