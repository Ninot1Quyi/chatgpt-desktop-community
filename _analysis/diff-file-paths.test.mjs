import assert from "node:assert/strict";
import test from "node:test";
import { diffFileName, parseUnifiedDiff } from "../renderer/src/lib/diff.js";

function file(header) {
  const lines = [
    "diff --git a/example b/example", "--- a/example", "+++ " + header,
    "@@ -1 +1 @@", "--- an old line", "+++ b/a changed line", "",
  ];
  const [entry] = parseUnifiedDiff(lines.join("\r\n"));
  assert.equal(entry.added, 1);
  assert.equal(entry.deleted, 1);
  assert.equal(entry.hunks[0].lines.length, 2);
  return diffFileName(entry);
}

test("diff paths keep literal spaces, excluding Git's tab separator", () => {
  assert.equal(file("b/构建 记录.md\t"), "构建 记录.md");
  assert.equal(file("b/a b \t"), "a b ");
  assert.equal(file("b/a b\t2026-12-01"), "a b");
  assert.equal(file("/dev/null"), "example");
});

test("diff paths decode quoted UTF-8 without double-decoding escapes", () => {
  assert.equal(file('"b/\\346\\236\\204\\345\\273\\272 记录.md"'), "构建 记录.md");
  assert.equal(file('"b/\\\\346.txt"'), "\\346.txt");
  assert.equal(file('"b/a\\tb.txt"'), "a\tb.txt");
});
