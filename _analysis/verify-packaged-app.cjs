// Inspect release artifacts without launching the app, installing it or
// touching a user profile. The input executable was verified by Cargo.
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const pkg = require("../package.json");
const providers = require("../modules/agent-runtimes/providers.json");
const root = path.resolve(__dirname, "..");
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const run = (cmd, args) => execFileSync(cmd, args, { windowsHide: true, maxBuffer: 512 * 1024 ** 2 });

function verifyWindows(output, binary, plan) {
  assert.equal(binary.toString("ascii", 0, 2), "MZ");
  const pe = binary.readUInt32LE(60);
  assert.equal(binary.readUInt32LE(pe), 0x4550);
  assert.equal(binary.readUInt16LE(pe + 4), 0x8664, "Expected x86-64");
  assert.equal(binary.readUInt16LE(pe + 24 + 68), 2, "Expected a desktop executable");
  const local = path.join(root, ".cache/native/tools/7z-x64.exe");
  const seven = process.env.SEVEN_ZIP_PATH || (fs.existsSync(local) ? local : "7z.exe");
  const tar = path.join(process.env.SystemRoot, "System32", "tar.exe");
  const zip = path.join(output, plan.archive);
  const program = pkg.productName + "/" + pkg.name + ".exe";
  const helper = "Uninstall " + pkg.productName + " Portable.exe";
  const listing = run(tar, ["-tf", zip]).toString().trim().replaceAll("\\", "/").split(/\r?\n/);
  assert.deepEqual(listing.sort(), [pkg.productName + "/", program, helper].sort());
  assert.equal(hash(run(tar, ["-xOf", zip, program])), hash(binary), "Portable payload changed");
  const tool = path.join(output, "uninstaller", "ChatGPT-Desktop-Community-Uninstall-win32-x64.exe");
  assert.equal(hash(run(tar, ["-xOf", zip, helper])), hash(fs.readFileSync(tool)));
  const setup = path.join(output, plan.installer);
  const unpacked = run(seven, ["x", "-so", setup, "-r", "community-new.exe"]);
  assert.equal(hash(unpacked), hash(binary), "NSIS payload changed");
}

function verifyMac(output, plan, target) {
  const bundle = pkg.productName + ".app";
  const entry = bundle + "/Contents/MacOS/" + pkg.name;
  const file = path.join(output, entry);
  const info = path.join(output, bundle, "Contents/Info.plist");
  for (const [key, expected] of [
    ["CFBundleIdentifier", "com.ninot1quyi.chatgpt-desktop-community"],
    ["CFBundleShortVersionString", pkg.version],
    ["CFBundleExecutable", pkg.name], ["CommunityNativeHost", "true"],
  ]) {
    assert.equal(run("plutil", ["-extract", key, "raw", info]).toString().trim(), expected);
  }
  const archs = { universal: ["arm64", "x86_64"], arm64: ["arm64"], x64: ["x86_64"] };
  run("lipo", [file, "-verify_arch", ...archs[target.arch]]);
  const zip = path.join(output, plan.archive);
  const files = run("unzip", ["-Z1", zip]).toString().split("\n");
  assert.ok(files.includes(entry));
  assert.ok(!files.some((file) => /\.asar|Electron Framework|codex-runtime|node_modules/.test(file)));
  // Code signing changes Mach-O bytes. Compare to the signed copy in the app.
  assert.equal(hash(run("unzip", ["-p", zip, entry])), hash(fs.readFileSync(file)));
  run("codesign", ["--verify", "--strict", "--all-architectures", path.join(output, bundle)]);
  run("hdiutil", ["verify", path.join(output, plan.installer)]);
}

async function verify() {
  const { nativeDistribution, PRODUCT, readTargetArg, resolveTarget } = await import("../build/targets.mjs");
  const { artifactInfo, updateFeed } = await import("../modules/distribution/shared/artifacts.mjs");
  const target = resolveTarget(readTargetArg(process.argv.slice(2)));
  const profile = process.argv.includes("--staged") ? "staged" : "release";
  const output = path.join(root, "release", target.id, profile === "staged" ? "staged" : "");
  const metadata = JSON.parse(fs.readFileSync(path.join(root, ".build-meta", target.id, profile + ".json"), "utf8"));
  assert.equal(metadata.host, "rust");
  assert.equal(metadata.version, pkg.version);
  assert.equal(metadata.appId, PRODUCT.appId);
  assert.ok(metadata.runtimeInputs.includes("modules/agent-runtimes/providers.json"));
  const distribution = await import(pathToFileURL(nativeDistribution(target)));
  const plan = distribution.releaseFiles({ product: PRODUCT, version: pkg.version, target });
  const updater = distribution.releaseFiles({ product: PRODUCT, version: "__VERSION__", target: resolveTarget(target.updateTarget) });
  const binary = fs.readFileSync(path.resolve(root, metadata.binary));
  assert.equal(hash(binary), metadata.sha256);
  for (const item of [pkg.version, pkg.productName, PRODUCT.appId, updater.installer, updater.checksum,
    "ANTIGRAVITY_CLI_PATH", ...Object.values(providers).map(({ label }) => label)]) {
    assert.ok(binary.includes(item), "Missing binary marker " + item);
  }
  for (const item of ["app.asar", "Electron Framework", "ELECTRON_RUN_AS_NODE", "COMMUNITY_FIXTURE"]) {
    assert.ok(!binary.includes(item), "Unexpected binary marker " + item);
  }
  const files = await Promise.all([plan.installer, plan.archive].map((name) => artifactInfo(output, name)));
  const feed = fs.readFileSync(path.join(output, plan.feed), "utf8");
  const date = new Date(feed.match(/^releaseDate: '(.+)'$/m)?.[1]);
  assert.equal(feed, updateFeed(pkg.version, plan.updates.map((name) => files.find((f) => name === f.name)), date));
  assert.equal(fs.readFileSync(path.join(output, plan.checksum), "utf8"),
    files.map((file) => file.sha256 + "  " + file.name + "\n").join(""));
  if (target.platform === "win32") verifyWindows(output, binary, plan);
  else verifyMac(output, plan, target);
  console.log("Verified Rust program, provider catalog, packaging and update metadata", target.id, pkg.version, metadata.sha256);
}

verify().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
