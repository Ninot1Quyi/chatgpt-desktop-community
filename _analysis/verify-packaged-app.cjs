// Run with the packaged Electron executable in Node mode to read its own ASAR.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const expected = require("../package.json");
const providers = require("../modules/agent-runtimes/providers.json");

const target = process.argv.find((arg) => arg.startsWith("--target="))?.slice(9);
assert.ok(target && process.versions.electron, "Specify the build target and run using packaged Electron");
const resources = process.resourcesPath;
const archive = path.join(resources, "app.asar");
const read = (...parts) => fs.readFileSync(path.join(...parts), "utf8");
const metadata = JSON.parse(read(archive, "package.json"));
assert.equal(metadata.name, expected.name);
assert.equal(metadata.version, expected.version);
assert.equal(metadata.chatgptDesktopTarget, target);
assert.deepEqual(JSON.parse(read(resources, "community-providers.json")), providers);
assert.equal(providers.antigravity.label, "Antigravity");
assert.ok(read(archive, metadata.main).includes("ANTIGRAVITY_CLI_PATH"), "Missing Antigravity CLI resolver");
assert.ok(!fs.existsSync(path.join(resources, "codex-runtime")), "Unexpected bundled Codex runtime");
console.log(`Verified ${metadata.name} ${metadata.version}, ${target}, Electron ${process.versions.electron} and agent providers.`);
