// Check the actual files downloaded from both CI runners before publishing.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { nativeDistribution, PRODUCT, resolveTarget } from "../build/targets.mjs";
import { artifactInfo, updateFeed } from "../modules/distribution/shared/artifacts.mjs";

const { version } = JSON.parse(await fs.readFile(new URL("../package.json", import.meta.url), "utf8"));

export async function verifyReleaseMetadata(output, plan) {
  assert.ok(plan.checksum.endsWith("-rust.sha256"), "Missing native release marker");
  const files = await Promise.all([plan.installer, plan.archive].map((name) => artifactInfo(output, name)));
  const feed = await fs.readFile(path.join(output, plan.feed), "utf8");
  const timestamp = feed.match(/^releaseDate: '(.+)'$/m)?.[1];
  assert.ok(timestamp, "Missing release date in " + plan.feed);
  const updates = plan.updates.map((name) => files.find((file) => file.name === name));
  assert.equal(feed, updateFeed(version, updates, new Date(timestamp)), "Mismatched update feed " + plan.feed);
  assert.equal(await fs.readFile(path.join(output, plan.checksum), "utf8"),
    files.map((file) => file.sha256 + "  " + file.name + "\n").join(""), "Mismatched " + plan.checksum);
}

export async function verifyReleaseAssets(output) {
  const expected = [];
  for (const id of ["win32-x64", "darwin-universal"]) {
    const target = resolveTarget(id);
    const { releaseFiles } = await import(pathToFileURL(nativeDistribution(target)));
    const plan = releaseFiles({ product: PRODUCT, version, target });
    await verifyReleaseMetadata(output, plan);
    expected.push(plan.installer, plan.archive, plan.feed, plan.checksum, path.join("uninstaller", plan.uninstaller));
  }
  const names = await fs.readdir(output, { recursive: true });
  assert.deepEqual(names.sort(), ["uninstaller", ...expected].sort(), "Unexpected or missing release assets");
  for (const name of expected) {
    const stat = await fs.lstat(path.join(output, name));
    assert.ok(stat.isFile() && stat.size, "Invalid release asset " + name);
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  assert.ok(process.argv[2], "Pass the directory containing the merged release assets");
  await verifyReleaseAssets(process.argv[2]);
  console.log("Verified Windows and macOS Rust release files and update feeds", version);
}
