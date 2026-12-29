import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { singleId, workspaceDirectories } from "../modules/projects-navigation/shared/project-roots.mjs";

const frontend = path.resolve("front", "src", "components");
const backend = path.resolve("back end");
const shared = path.resolve("shared");

function fixture() {
  const projects = {
    server: { rootPaths: [backend] },
    product: { rootPaths: [frontend, backend] },
    nested: { rootPaths: [path.join(frontend, "different")] },
  };
  let layout;
  return {
    resolve: (cwd, projectId) => workspaceDirectories({ gs: { "local-projects": projects }, layout, cwd, projectId }),
    projects, link(value) { layout = value; },
  };
}

test("both primary folders inherit the other workspace root, never a sibling or a parent outside it", () => {
  const { resolve } = fixture();
  assert.deepEqual(resolve(frontend), [backend]);
  assert.deepEqual(resolve(backend), [frontend]);
  assert.deepEqual(resolve(frontend + path.sep), [backend]);
  assert.deepEqual(resolve(path.join(frontend, "child")), [frontend, backend]);
  assert.deepEqual(resolve(path.join(frontend, "different", "child")), []);
  assert.deepEqual(resolve(path.dirname(frontend)), []);
  assert.deepEqual(resolve(frontend + "-copy"), []);
  assert.deepEqual(resolve(undefined), []);
});

test("one cwd can start either a single repository or an exact workspace, without transitive grants", () => {
  const { resolve, link, projects } = fixture();
  projects.tools = { rootPaths: [frontend, shared] };
  link({ standalone: [frontend] });
  assert.deepEqual(resolve(frontend, singleId(frontend)), []);
  assert.deepEqual(resolve(frontend, null), []);
  assert.deepEqual(resolve(frontend, "product"), [backend]);
  assert.deepEqual(resolve(frontend, "tools"), [shared]);
  assert.throws(() => resolve(backend, "tools"), /workspace has changed/);
  assert.throws(() => resolve(frontend, "deleted"), /workspace has changed/);
  link({ links: [{ from: frontend, to: path.resolve("missing"), projectId: "product" }] });
  assert.deepEqual(resolve(frontend, "product"), [backend, path.resolve("missing")]);
  assert.deepEqual(resolve(frontend, "tools"), [shared]);
});

test("native project and link changes take effect on the next query", () => {
  const { resolve, link, projects } = fixture();
  link({ links: [{ from: frontend, to: shared }] });
  assert.deepEqual(resolve(frontend), [backend, shared]);
  link({ links: [] });
  assert.deepEqual(resolve(frontend), [backend]);
  delete projects.product;
  assert.deepEqual(resolve(frontend), []);
});
