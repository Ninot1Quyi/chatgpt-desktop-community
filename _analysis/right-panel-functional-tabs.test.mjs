import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  iconColorFor,
  iconTokenFor,
} from "../modules/workspace-panels/renderer/panel/fileIconMap.js";

const read = (name) => readFileSync(new URL("../modules/workspace-panels/native/" + name + ".rs", import.meta.url), "utf8");
test("file reads and writes use the real UTF-8 file protocol", () => {
  const files = read("files");
  assert.ok(files.includes('"fs/readFile"') && files.includes('"fs/writeFile"'));
  assert.ok(files.includes("STANDARD.encode(text.as_bytes())"));
  assert.ok(files.includes("STANDARD.decode(encoded)"));
});

test("FileIcon maps reference filename and extension icons with stable colors", () => {
  assert.equal(iconTokenFor(".gitignore"), "git");
  assert.equal(iconTokenFor("Dockerfile"), "docker");
  assert.equal(iconTokenFor("App.tsx"), "react");
  assert.equal(iconTokenFor("README.md"), "markdown");
  assert.match(iconColorFor("react", "dark"), /^#[0-9a-f]{6}$/i);
  assert.match(iconColorFor("react", "light"), /^#[0-9a-f]{6}$/i);
});

test("review uses path-limited Git commands for staging and unstaging", () => {
  const review = read("review");
  assert.ok(review.includes('["add", "--", path]'));
  assert.ok(review.includes('["restore", "--staged", "--", path]'));
  assert.ok(review.includes("if safe"));
});

test("side chat sends into the active conversation and steers an existing turn", () => {
  assert.ok(read("mod").includes('self.client.call("sendSide"'));
  const actions = readFileSync(new URL("../main/native/logic/index.mjs", import.meta.url), "utf8");
  assert.match(actions, /case "sendSide":[\s\S]*?s\.sendMessage\(args\[0\][\s\S]*?s\.isTurnActive\(s.activeThreadId\)/);
});
