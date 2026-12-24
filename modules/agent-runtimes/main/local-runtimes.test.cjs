const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { createLocalRuntimes, releaseFor } = require("./local-runtimes.cjs");

async function fixture(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "community-local-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const platformHost = {
    runtimeFiles: { kimi: "kimi", antigravity: "agy", claude: "claude" },
    codexPackageKey: "darwin-arm64",
    gravityRelease: { platform: "darwin_arm64", archiveMember: "antigravity" },
    resolveKimiBinary: () => null, resolveClaudeBinary: () => null, resolveAntigravityBinary: () => null,
  };
  const calls = [];
  const version = "2.1.0";
  const payload = Buffer.from("test CLI");
  const manifest = { version, platforms: { "darwin-arm64": {
    filename: "kimi-code-darwin-arm64", binary: "claude",
    checksum: createHash("sha256").update(payload).digest("hex"),
  } } };
  const fetchImpl = async (url) => {
    calls.push(url);
    if (url.endsWith("/latest")) return new Response(version);
    if (url.endsWith("/manifest.json")) return Response.json(manifest);
    return new Response(payload);
  };
  const options = { directory, platformHost, fetchImpl, probe: async () => version };
  return { options, calls, manifest, ...createLocalRuntimes(options) };
}

test("local discovery is offline, coalesces cold installs, and still prefers the system CLI later", async (t) => {
  const { ensure, host, options, calls } = await fixture(t);
  assert.equal(host.resolveKimiBinary(), null);
  assert.throws(() => ensure("../kimi"), /Unknown agent/);
  assert.throws(() => ensure("kimi", "", { KIMI_CLI_PATH: "missing" }), /configured/);
  assert.equal(calls.length, 0);
  const a = ensure("kimi", "", {});
  const b = ensure("kimi", "", {});
  assert.equal(a, b);
  const binary = await a;
  assert.equal(await fs.readFile(binary, "utf8"), "test CLI");
  assert.equal(createLocalRuntimes(options).host.resolveKimiBinary(), binary);
  options.platformHost.resolveKimiBinary = () => "/system/kimi";
  assert.equal(await ensure("kimi"), "/system/kimi");
  assert.equal(calls.length, 3);
});

test("unverified packages never become discoverable and failed installs can retry", async (t) => {
  const { ensure, host, options, manifest } = await fixture(t);
  const platform = manifest.platforms["darwin-arm64"];
  const checksum = platform.checksum;
  platform.checksum = "a".repeat(64);
  await assert.rejects(ensure("claude", "", {}), /DIGEST_MISMATCH/);
  assert.equal(host.resolveClaudeBinary(), null);
  platform.checksum = checksum;
  const bad = createLocalRuntimes({ ...options, probe: async () => "0.0.1" });
  await assert.rejects(bad.ensure("claude", "", {}), /version/);
  assert.equal(host.resolveClaudeBinary(), null);
  assert.equal(await ensure("claude", "", {}), host.resolveClaudeBinary());
});

test("Antigravity validates the download origin, platform manifest and SHA-512", async (t) => {
  const { options } = await fixture(t);
  const data = { version: "1.6.3", url: "https://example.org/cli", sha512: "f".repeat(128) };
  const fetchImpl = (url) => {
    assert.ok(url.endsWith("/manifests/darwin_arm64.json"));
    return Response.json(data);
  };
  const release = () => releaseFor("antigravity", options.platformHost, fetchImpl);
  await assert.rejects(release(), /Invalid/);
  data.url = "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.6.3-123/darwin-arm/cli_mac_arm64.tar.gz";
  assert.equal((await release()).archiveMember, "antigravity");
  data.sha512 = "f".repeat(64);
  await assert.rejects(release(), /Invalid/);
});
