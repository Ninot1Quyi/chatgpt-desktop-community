import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import {
  readTargetArg,
  resolveTarget,
  nativeAliases,
  nativeCargo,
  PRODUCT,
} from "../build/targets.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const target = resolveTarget(readTargetArg(process.argv.slice(2)));
const profile = process.argv.find((arg) => arg.startsWith("--profile="))?.slice(10) || "release";
if (!["dev", "release", "staged"].includes(profile)) throw new Error("Unknown build profile");
const metadataPath = path.join(repoRoot, ".build-meta", target.id, profile + ".json");
const pkg = JSON.parse(await fs.readFile(path.join(repoRoot, "package.json"), "utf8"));
const metadata = JSON.parse(await fs.readFile(metadataPath, "utf8"));
const errors = [];
const inputs = [...metadata.main, ...metadata.renderer];
if (metadata.host !== "rust" || metadata.profile !== profile ||
    metadata.version !== pkg.version || metadata.appId !== PRODUCT.appId ||
    JSON.stringify(metadata.selectedImplementations) !== JSON.stringify(target.modules)) {
  errors.push("Incorrect build identity, profile or host selection");
}
const archs = target.arch === "universal" ? ["arm64", "x64"] : [target.arch];
if (JSON.stringify(metadata.archs) !== JSON.stringify(archs)) errors.push("Wrong architecture set");
if (metadata.target !== target.id) errors.push("Native target mismatch");
const binary = await fs.readFile(path.resolve(repoRoot, metadata.binary));
if (metadata.sha256 !== createHash("sha256").update(binary).digest("hex")) errors.push("Native binary changed since build");
if (metadata.profile !== "dev") {
  for (const marker of ["COMMUNITY_FIXTURE", "COMMUNITY_VISUAL", "atlas-example", "Demo · Sample data"]) {
    if (binary.includes(marker)) errors.push("Demo content in release executable: " + marker);
  }
  for (const file of ["main/native/src/fixture.rs", "main/native/src/visual.rs"]) {
    if (metadata.main.includes(file)) errors.push("Test-only module included in release: " + file);
  }
}
for (const [key, file] of Object.entries(nativeAliases(target))) {
  const relative = path.relative(repoRoot, file).replaceAll("\\", "/");
  if (!metadata.main.includes(relative)) errors.push("Missing Rust implementation for " + key);
}
const cargo = nativeCargo(target);
if (cargo && !metadata.main.includes(path.relative(repoRoot, cargo).replaceAll("\\", "/"))) {
  errors.push("Missing native shell build configuration");
}
for (const item of ["renderer/src/store.js", "main/native/logic/bridge.mjs", "main/native/logic/index.mjs", "main/native/logic/providers.cjs"]) {
  if (!metadata.runtimeInputs.includes(item)) errors.push("Missing shared logic " + item);
}
for (const item of metadata.runtimeInputs) {
  if (/^node_modules\/(react|react-dom|electron|electron-updater)\/|\.jsx$|\.css$/.test(item)) {
    errors.push("Unexpected runtime dependency " + item);
  }
}

for (const input of inputs) {
  const normalized = input.replaceAll("\\", "/");
  const match = normalized.match(
    /modules\/([^/]+)\/implementations\/([^/]+)\//,
  );
  if (!match) continue;
  const [, moduleName, implementationName] = match;
  const selected = target.modules[moduleName];
  if (!selected) {
    errors.push(`${input}: implementation module is absent from ${target.id}`);
  } else if (selected !== implementationName) {
    errors.push(
      `${input}: ${implementationName} entered ${target.id}; expected ${selected}`,
    );
  }
}

for (const [moduleName, implementationName] of Object.entries(target.modules)) {
  if (moduleName === "distribution") continue;
  const needle = `/modules/${moduleName}/implementations/${implementationName}/`;
  if (!inputs.some((input) => `/${input.replaceAll("\\", "/")}`.includes(needle))) {
    errors.push(`${target.id}: selected ${moduleName}/${implementationName} was not bundled`);
  }
}

if (errors.length) {
  throw new Error(`Bundle selection check failed:\n${errors.join("\n")}`);
}

console.log(`Bundle selection verified for ${target.id} (Rust, ${profile})`);
