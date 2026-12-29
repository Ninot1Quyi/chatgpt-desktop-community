import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { nativeDistribution, PRODUCT, resolveTarget } from "../build/targets.mjs";
import { writeReleaseMetadata } from "../modules/distribution/shared/artifacts.mjs";
import { verifyReleaseAssets } from "./verify-release-assets.mjs";

const read = (name) => fs.readFile(new URL("../" + name, import.meta.url), "utf8");
const { version } = JSON.parse(await read("package.json"));
const targets = ["win32-x64", "darwin-universal"];

test("all desktop branches validate native packages and only matching version tags publish", async () => {
  const validation = await read(".github/workflows/validate.yml");
  const release = await read(".github/workflows/release.yml");
  for (const branch of ["main", "codex-communicate-windows", "develop-mac"]) {
    assert.match(validation, new RegExp("^ +- " + branch + "\\r?$", "m"));
  }
  for (const workflow of [validation, release]) {
    assert.ok(workflow.includes("uses: ./.github/actions/setup-native"));
    assert.ok(workflow.includes("npm run package -- --target=${{ matrix.target }}"));
    assert.ok(workflow.includes("npm run test:native -- --target=${{ matrix.target }}"));
    assert.ok(workflow.includes("npm run verify:package -- --target=${{ matrix.target }}"));
    assert.ok(workflow.includes("node _analysis/bundle-selection-check.mjs --target=${{ matrix.target }}"));
    assert.doesNotMatch(workflow, /electron-builder|electron-packager|\.asar/);
  }
  for (const target of targets) {
    assert.ok(release.includes("target: " + target));
    assert.ok(validation.includes("target: " + target));
  }
  for (const target of ["darwin-arm64", "darwin-x64"]) {
    assert.ok(validation.includes("npm run build -- --target=" + target));
    assert.ok(validation.includes("node _analysis/bundle-selection-check.mjs --target=" + target));
  }
  assert.doesNotMatch(validation, /action-gh-release|secrets\.|contents: write/);
  assert.match(release, /on:\s+push:\s+tags: \["v\*"\]\s+permissions:/);
  assert.ok(release.includes("node _analysis/check-release-tag.mjs"));
  assert.ok(release.includes("/*-rust.sha256"));
  const guard = release.indexOf("node _analysis/verify-release-assets.mjs release-assets");
  assert.ok(guard > release.indexOf("uses: actions/download-artifact@"));
  assert.ok(guard < release.indexOf("uses: softprops/action-gh-release@"));
});

test("combined assets require both platforms, native checksums, current feeds and no extra files", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "community-release-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, "uninstaller"));
  const plans = [];
  for (const id of targets) {
    const target = resolveTarget(id);
    const { releaseFiles } = await import(pathToFileURL(nativeDistribution(target)));
    const plan = releaseFiles({ product: PRODUCT, version, target });
    plans.push(plan);
    for (const file of [plan.archive, plan.installer, path.join("uninstaller", plan.uninstaller)]) {
      await fs.writeFile(path.join(root, file), file);
    }
    await writeReleaseMetadata(root, version, plan);
  }
  await verifyReleaseAssets(root);
  const [win, mac] = plans;
  for (const file of [win.archive, mac.installer, win.feed, mac.checksum, path.join("uninstaller", mac.uninstaller)]) {
    const filename = path.join(root, file);
    const original = await fs.readFile(filename);
    await fs.writeFile(filename, file === path.join("uninstaller", mac.uninstaller) ? "" : "stale");
    await assert.rejects(verifyReleaseAssets(root));
    await fs.writeFile(filename, original);
  }
  const extra = path.join(root, "legacy-Setup.exe");
  await fs.writeFile(extra, "unexpected");
  await assert.rejects(verifyReleaseAssets(root), /Unexpected or missing/);
  await fs.unlink(extra);
  await fs.unlink(path.join(root, win.checksum));
  await assert.rejects(verifyReleaseAssets(root), { code: "ENOENT" });
});
