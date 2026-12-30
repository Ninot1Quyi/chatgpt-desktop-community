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

test("app-managed CLI lifecycle is independent of logins and preserves user data", async (t) => {
  const { options, calls } = await fixture(t);
  const steps = [];
  const local = createLocalRuntimes({
    ...options, progress: (id, detail) => steps.push([id, detail.step]),
  });
  const home = options.directory;
  const history = path.join(home, "user-history.jsonl");
  await fs.writeFile(history, "keep");
  assert.deepEqual(local.status("kimi", home, {}), { source: "missing", managed: false });
  assert.equal(local.status("kimi", home, { KIMI_CLI_PATH: "missing" }).source, "configured");
  assert.throws(() => local.requireInstalled("kimi", home, {}), /Install the CLI/);
  assert.throws(() => local.uninstall("kimi", home, {}), /No app-managed/);
  assert.equal(calls.length, 0);
  const installing = local.ensure("kimi", home, {});
  assert.throws(() => local.uninstall("kimi", home, {}), /in progress/);
  const file = await installing;
  assert.ok(steps.every(([id]) => id === "kimi"));
  assert.deepEqual([...new Set(steps.map(([, step]) => step))], ["check", "download", "verify", "probe"]);
  assert.deepEqual(local.status("kimi", home, {}), { source: "managed", managed: true });
  local.requireInstalled("kimi", home, {});
  const restarted = createLocalRuntimes(options);
  restarted.uninstall("kimi", home, {});
  assert.equal(restarted.status("kimi", home, {}).source, "missing");
  await assert.rejects(fs.stat(file), { code: "ENOENT" });
  assert.equal(await fs.readFile(history, "utf8"), "keep");
  assert.equal(calls.length, 3);
  assert.equal(await restarted.ensure("kimi", home, {}), file);
  assert.equal(await fs.readFile(file, "utf8"), "test CLI");
});

test("uninstall never follows a system CLI, linked directory, invalid id or hard link", async (t) => {
  const { options, calls } = await fixture(t);
  const home = options.directory;
  const external = path.join(home, "external");
  const target = path.join(external, "claude");
  await fs.mkdir(external);
  await fs.writeFile(target, "system CLI");
  options.platformHost.resolveClaudeBinary = (_home, env) => env.CLAUDE_CLI_PATH;
  const local = createLocalRuntimes(options);
  const env = { CLAUDE_CLI_PATH: target };
  assert.deepEqual(local.status("claude", home, env), { source: "external", managed: false });
  assert.throws(() => local.uninstall("claude", home, env), /No app-managed/);
  for (const id of ["constructor", "__proto__", "../claude", ["claude"], null]) {
    assert.throws(() => local.uninstall(id, home, {}), /Unknown agent/);
  }
  const base = path.join(home, "agent-runtimes");
  const alias = path.join(base, "claude");
  await fs.mkdir(base);
  await fs.symlink(external, alias, "junction");
  assert.equal(local.status("claude", home, {}).source, "invalid");
  assert.throws(() => local.uninstall("claude", home, {}), /No app-managed/);
  await assert.rejects(local.ensure("claude", home, {}), /Invalid CLI directory/);
  await fs.unlink(alias);
  await fs.mkdir(alias);
  await fs.link(target, path.join(alias, "claude"));
  assert.equal(local.status("claude", home, {}).source, "invalid");
  assert.throws(() => local.uninstall("claude", home, {}), /No app-managed/);
  assert.equal(await fs.readFile(target, "utf8"), "system CLI");
  assert.equal(calls.length, 0);
});

test("login without a CLI cannot implicitly install one", async (t) => {
  const { options, calls } = await fixture(t);
  const handlers = new Map();
  require("./register-ipc.cjs").registerAgentRuntimeHandlers({
    homePath: options.directory, directory: options.directory, host: options.platformHost,
    handle: (key, handler) => handlers.set(key, handler), downloadFetch: options.fetchImpl,
    providerSettings: () => ({ claude: "disabled", kimi: "enabled", antigravity: "enabled" }),
  });
  const { result } = await handlers.get("agent-runtime:cli-status")();
  assert.deepEqual(Object.keys(result).sort(), ["antigravity", "kimi"]);
  for (const runtime of ["kimi", "antigravity"]) {
    const login = await handlers.get("agent-runtime:login")({}, { runtime });
    assert.equal(login.ok, false);
    assert.match(login.error, /Install the CLI/);
  }
  const disabled = await handlers.get("agent-runtime:prepare")({}, "claude");
  assert.equal(disabled.ok, false);
  assert.equal(calls.length, 0);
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

test("an interrupted install without a manifest size resumes and verifies the full file", async (t) => {
  const { options } = await fixture(t);
  let count = 0;
  const local = createLocalRuntimes({ ...options, fetchImpl: async (url, init) => {
    if (!url.endsWith("kimi-code-darwin-arm64")) return options.fetchImpl(url);
    if (++count === 1) return new Response("test ", { headers: { "Content-Length": "8" } });
    if (count === 2) {
      assert.equal(init.method, "HEAD");
      return new Response(null, { headers: { "Content-Length": "8" } });
    }
    assert.equal(init.headers.Range, "bytes=5-");
    return new Response("CLI", { status: 206, headers: { "Content-Range": "bytes 5-7/8" } });
  } });
  await assert.rejects(local.ensure("kimi", "", {}), /INCOMPLETE/);
  assert.equal(local.status("kimi", "", {}).source, "missing");
  const file = await local.ensure("kimi", "", {});
  assert.equal(count, 3);
  assert.equal(await fs.readFile(file, "utf8"), "test CLI");
});

test("compressed Kimi verifies the archive and the executable before probing it", async (t) => {
  const { manifest, options } = await fixture(t);
  const entry = manifest.platforms["darwin-arm64"];
  const packed = Buffer.from("compressed");
  const hash = createHash("sha256").update(packed).digest("hex");
  entry.zstd = { file: "kimi-code-darwin-arm64.zst", sha256: "a".repeat(64) };
  let unpacks = 0;
  let probes = 0;
  const local = createLocalRuntimes({
    ...options,
    fetchImpl: async (url) => {
      if (url.endsWith("/latest") || url.endsWith("/manifest.json")) return options.fetchImpl(url);
      assert.ok(url.endsWith("/2.1.0/kimi-code-darwin-arm64.zst"));
      return new Response(packed);
    },
    unpackZstd: async (input, output) => {
      assert.deepEqual(await fs.readFile(input), packed);
      await fs.writeFile(output, ++unpacks === 1 ? "bad CLI" : "test CLI");
    },
    probe: async () => { probes++; return manifest.version; },
  });
  await assert.rejects(local.ensure("kimi", "", {}), /DIGEST_MISMATCH/);
  assert.equal(unpacks, 0);
  entry.zstd.sha256 = hash;
  await assert.rejects(local.ensure("kimi", "", {}), /DIGEST_MISMATCH/);
  assert.equal(probes, 0);
  assert.equal(local.status("kimi", "", {}).source, "missing");
  const file = await local.ensure("kimi", "", {});
  assert.equal(await fs.readFile(file, "utf8"), "test CLI");
  assert.equal(probes, 1);
  assert.deepEqual(await fs.readdir(path.dirname(file)), ["kimi"]);
  entry.zstd.file = "../unsafe.zst";
  const release = await releaseFor("kimi", options.platformHost, options.fetchImpl);
  assert.equal(release.compressed, undefined);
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
