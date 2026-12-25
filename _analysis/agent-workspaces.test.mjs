import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { registerGlobalStateHandlers } from "../modules/projects-navigation/main/global-state.cjs";
import { withCodexWorkspace } from "../modules/agent-runtimes/main/register-ipc.cjs";
import { singleId } from "../modules/projects-navigation/shared/project-roots.mjs";

const frontend = path.resolve("front", "src", "components");
const backend = path.resolve("back end");
const shared = path.resolve("shared");

function fixture(t) {
  let link, changed;
  const projects = {
    server: { rootPaths: [backend] },
    product: { rootPaths: [frontend, backend] },
    nested: { rootPaths: [path.join(frontend, "different")] },
  };
  const stat = t.mock.fn(async (dir) => {
    if (dir === path.resolve("missing")) throw new Error("not found");
    return { isDirectory: () => dir !== path.resolve("file") };
  });
  const readFileSync = t.mock.fn(() => JSON.stringify({ "local-projects": projects }));
  const workspace = registerGlobalStateHandlers({
    homePath: path.resolve("home"),
    ipcMain: { handle() {} },
    broadcast() {},
    fs: {
      readFileSync, promises: { stat },
      watch(_dir, callback) { changed = callback; return { close() {} }; },
    },
    preferences: {
      watch(key, callback) {
        assert.equal(key, "community.projectLayout");
        link = callback;
      },
    },
  });
  t.after(workspace.dispose);
  return { resolve: workspace.additionalDirectories, link, projects, changed, readFileSync, stat };
}

test("both primary folders inherit the other workspace root, never a sibling or a parent outside it", async (t) => {
  const { resolve, readFileSync } = fixture(t);
  assert.deepEqual(await resolve(frontend), [backend]);
  assert.deepEqual(await resolve(backend), [frontend]);
  assert.deepEqual(await resolve(frontend + path.sep), [backend]);
  assert.deepEqual(await resolve(path.join(frontend, "child")), [frontend, backend]);
  assert.deepEqual(await resolve(path.join(frontend, "different", "child")), []);
  assert.deepEqual(await resolve(path.dirname(frontend)), []);
  assert.deepEqual(await resolve(frontend + "-copy"), []);
  assert.deepEqual(await resolve(undefined), []);
  assert.equal(readFileSync.mock.callCount(), 1);
});

test("one cwd can start either a single repository or an exact workspace, without transitive grants", async (t) => {
  const { resolve, link, projects, stat } = fixture(t);
  projects.tools = { rootPaths: [frontend, shared] };
  link({ standalone: [frontend] });
  assert.deepEqual(await resolve(frontend, singleId(frontend)), []);
  assert.deepEqual(await resolve(frontend, null), []);
  assert.equal(stat.mock.callCount(), 0);
  assert.deepEqual(await resolve(frontend, "product"), [backend]);
  assert.deepEqual(await resolve(frontend, "tools"), [shared]);
  await assert.rejects(resolve(backend, "tools"), /workspace has changed/);
  await assert.rejects(resolve(frontend, "deleted"), /workspace has changed/);
  link({ links: [{ from: frontend, to: path.resolve("missing"), projectId: "product" }] });
  await assert.rejects(resolve(frontend, "product"), /unavailable/);
  assert.deepEqual(await resolve(frontend, "tools"), [shared]);
});

test("links change on the next send, skip unavailable folders and invalidate on native project changes", async (t) => {
  const { resolve, link, projects, changed, stat } = fixture(t);
  link({ links: [shared, path.resolve("missing"), path.resolve("file"), "relative", backend].map(
    (to) => ({ from: frontend, to })) });
  assert.deepEqual(await resolve(frontend), [backend, shared]);
  assert.equal(stat.mock.callCount(), 4);
  link({ links: [] });
  assert.deepEqual(await resolve(frontend), [backend]);
  delete projects.product;
  changed("change", ".codex-global-state.json");
  assert.deepEqual(await resolve(frontend), []);
});

test("Codex adds matching roots without changing approval mode or mutating shared policies", () => {
  const policy = Object.freeze({ type: "workspaceWrite", networkAccess: false });
  const request = { threadId: "one", cwd: frontend, sandboxPolicy: policy, approvalPolicy: "on-request" };
  const linked = withCodexWorkspace(request, [backend]);
  assert.deepEqual(linked.runtimeWorkspaceRoots, [frontend, backend]);
  assert.deepEqual(linked.sandboxPolicy, { ...policy, writableRoots: [backend] });
  assert.equal(linked.approvalPolicy, request.approvalPolicy);
  const next = withCodexWorkspace(request, []);
  assert.deepEqual(next.runtimeWorkspaceRoots, [frontend]);
  assert.equal(next.sandboxPolicy, policy);
  const full = { type: "dangerFullAccess" };
  assert.equal(withCodexWorkspace({ ...request, sandboxPolicy: full }, [backend]).sandboxPolicy, full);
  assert.deepEqual(withCodexWorkspace({ cwd: frontend }, [backend]).runtimeWorkspaceRoots, [frontend, backend]);
});
