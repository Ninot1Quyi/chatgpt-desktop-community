import test from "node:test";
import assert from "node:assert/strict";
import { loadApps, loadMcps, loadSkills, watchList } from "./plugin-lists.mjs";

test("pending Apps requests do not block MCP status", async () => {
  const stop = watchList(loadApps(() => new Promise(() => {})), assert.fail, assert.fail);
  try {
    assert.deepEqual(await loadMcps(async () => ({ data: [] })), []);
  } finally {
    stop();
  }
});

test("timed-out requests cannot overwrite a retry after cleanup", async () => {
  const old = Promise.withResolvers();
  const timeout = Promise.withResolvers();
  const results = [];
  const stop = watchList(old.promise, (data) => results.push(data), timeout.resolve, 1);
  assert.equal(await timeout.promise, "Loading timed out.");
  stop();
  watchList(Promise.resolve("new"), (data) => results.push(data), assert.fail);
  old.resolve("old");
  await old.promise;
  assert.deepEqual(results, ["new"]);
});

test("list errors are distinct from empty data and cleanup ignores late failures", async () => {
  const errors = [];
  const request = Promise.reject(new Error("offline"));
  watchList(request, assert.fail, (error) => errors.push(error));
  const stop = watchList(request, assert.fail, (error) => errors.push(error));
  stop();
  await request.catch(() => {});
  assert.deepEqual(errors, ["Could not load this list."]);
});

test("MCPs exclude built-ins and user skills retain their native paths", async () => {
  const servers = [{ name: "configured" }, { name: "builtin" }];
  const rpc = async (method) => method === "config/read"
    ? { config: { mcp_servers: { configured: {} } } }
    : { data: servers };
  assert.deepEqual(await loadMcps(rpc), [servers[0]]);

  const skill = { name: "example", scope: "user", path: "C:\\home\\.codex\\skills\\example\\SKILL.md" };
  const skills = [skill, skill, { ...skill, name: "other", path: "/project/SKILL.md" }];
  assert.deepEqual(await loadSkills(async () => ({ data: [{ skills }] }), "C:\\home"), [skill]);
});
