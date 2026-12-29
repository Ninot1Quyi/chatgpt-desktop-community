import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { targetIds, resolveTarget, nativeAliases, nativeCargo, nativeDistribution } from "../build/targets.mjs";
import { collectLighting } from "../modules/desktop-shell/native/light-assets.mjs";

const byHost = {
  shell: "desktop-shell",
  locator: "runtime-locator",
  agent_host: "agent-runtimes",
  terminal_host: "terminal",
  update_host: "updater",
  browser_host: "workspace-panels",
};

for (const id of targetIds()) {
  test(`Native ${id} includes only the hosts selected by the target manifest`, async () => {
    const target = resolveTarget(id);
    const cargo = nativeCargo(target);
    assert.equal(!!cargo, id === "win32-x64");
    const aliases = { ...nativeAliases(target), distribution: nativeDistribution(target) };
    for (const [key, filename] of Object.entries(aliases)) {
      assert.ok((await fs.stat(filename)).isFile());
      const feature = key === "distribution" ? key : byHost[key];
      const parts = path.relative("modules", filename).split(path.sep);
      if (feature) {
        assert.deepEqual(parts.slice(0, 3), [feature, "implementations", target.modules[feature]]);
      } else {
        assert.equal(parts[1], "native");
      }
    }
    assert.ok(Object.keys(byHost).every((key) => key in aliases));
  });
}

test("Windows frame scheduler refuses unreviewed crate versions or checksums before invoking Cargo", async (t) => {
  const { prepareCargo } = await import(pathToFileURL(nativeCargo(resolveTarget("win32-x64"))));
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "community-lock-"));
  t.after(() => fs.rm(cwd, { recursive: true, force: true }));
  const file = path.join(cwd, "main/native/Cargo.lock");
  await fs.mkdir(path.dirname(file), { recursive: true });
  const lock = await fs.readFile("main/native/Cargo.lock", "utf8");
  const block = lock.split("[[package]]").find((s) => s.trimStart().startsWith('name = "gpui_platform_windows"'));
  assert.ok(block);
  for (const field of ["version", "checksum"]) {
    const changed = block.replace(new RegExp(field + ' = "[^"]+"'), field + ' = "changed"');
    assert.notEqual(block, changed);
    await fs.writeFile(file, "[[package]]" + changed);
    await assert.rejects(prepareCargo({ base: cwd, options: { cwd } }), /Review the Windows frame scheduler/);
  }
});

test("Native transitions take all four light and dark Agent palettes, textures and timing from the CSS", async () => {
  const inputs = new Set();
  const assets = new Map();
  collectLighting(inputs, (name, data) => assets.set(name, data));
  const code = assets.get("lighting.rs");
  assert.ok(inputs.has("renderer/src/theme.css"));
  assert.ok(inputs.has("modules/desktop-shell/shared/agent-light.css"));
  for (const name of ["grain.svg", "refraction.svg"]) {
    assert.equal(assets.get(name), await fs.readFile("modules/desktop-shell/shared/" + name, "utf8"));
  }
  const colors = code.split("\n").find((line) => line.startsWith("const PALETTES"));
  assert.equal(colors.match(/0x[\da-f]{6}/g)?.length, 24);
  assert.ok(code.includes("FADE_MS:f32=640.0;"));
  assert.ok(code.includes("CURVE:[f32;4]=[0.3700,0.0000,0.6300,1.0000];"));
  assert.ok(code.includes("PEAK:f32=0.42;"));
  assert.ok(code.includes("TRAVEL:[f32;2]=[-0.7,-1.22];"));
});
