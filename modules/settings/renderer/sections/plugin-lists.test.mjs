import test from "node:test";
import assert from "node:assert/strict";
import { loadApps, loadInstalled, loadMcps, loadSkills, watchList } from "./plugin-lists.mjs";

test("installed plugins and personal marketplace share one small request while Apps is pending", async () => {
  const calls = [];
  const rpc = async (method) => {
    calls.push(method);
    if (method === "app/list") return new Promise(() => {});
    assert.equal(method, "plugin/installed");
    return {
      marketplaces: [
        { name: "personal", path: "/local", plugins: [{ id: "one", installed: true }] },
        { name: "remote", plugins: [{ id: "two", installed: true }, { id: "other", installed: false }] },
      ],
    };
  };
  const stop = watchList(loadApps(rpc), assert.fail, assert.fail);
  try {
    const { plugins, marketplaces } = await loadInstalled(rpc);
    assert.deepEqual(calls, ["app/list", "plugin/installed"]);
    assert.deepEqual(plugins.map((p) => p.id), ["one", "two"]);
    assert.equal(plugins[0]._marketplacePath, "/local");
    assert.equal(plugins[1]._marketplace, "remote");
    assert.deepEqual(marketplaces.map((m) => m.name), ["personal"]);
  } finally {
    stop();
  }
});

test("only older servers without plugin/installed need the catalog fallback", async () => {
  const calls = [];
  const rpc = async (method) => {
    calls.push(method);
    if (method === "plugin/installed") throw new Error("Method not found");
    return { marketplaces: [] };
  };
  assert.deepEqual(await loadInstalled(rpc), { plugins: [], marketplaces: [] });
  assert.deepEqual(calls, ["plugin/installed", "plugin/list"]);
  calls.length = 0;
  await assert.rejects(loadInstalled(async (method) => {
    calls.push(method);
    throw new Error("offline");
  }), /offline/);
  assert.deepEqual(calls, ["plugin/installed"]);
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
