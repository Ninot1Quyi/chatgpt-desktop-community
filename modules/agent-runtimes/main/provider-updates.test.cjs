const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const { CODEX_RELEASE_API, CODEX_RUNTIME_SPECS } = require("./codex-release.cjs");
const { createProviderUpdates } = require("./provider-updates.cjs");
const { downloadRuntime } = require("./runtime-download.cjs");
const { createManagedCodex, newer } = require("./managed-codex.cjs");

async function fixture(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "provider-check-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const calls = [];
  const launches = [];
  const probes = [];
  const release = {
    tag_name: "rust-v0.100.1",
    assets: Object.values(CODEX_RUNTIME_SPECS).map(({ asset }) => ({
      name: asset,
      digest: "sha256:" + "f".repeat(64),
      browser_download_url: `https://github.com/openai/codex/releases/download/rust-v0.100.1/${asset}`,
    })),
  };
  let clock = 1;
  const options = {
    directory, homePath: directory, env: {}, now: () => clock, publish() {},
    busy: () => false,
    codexBinary: () => __filename,
    host: {
      resolveClaudeBinary: () => __filename, resolveKimiBinary: () => __filename,
      startUpgrade: (data) => launches.push(data),
    },
    managed: { stage: (manifest) => launches.push(manifest) },
    probe: async (file) => { probes.push(file); return "0.99.9"; },
    fetchImpl: async (url) => {
      calls.push(url);
      if (url === CODEX_RELEASE_API) return Response.json(release);
      return url.includes("kimi.ai") ? new Response("2.10.2\n") : Response.json({ version: "2.1.10" });
    },
  };
  return {
    calls, launches, probes, options, release,
    start: () => createProviderUpdates(options),
    advance: () => { clock += 86400001; },
  };
}

test("only enabled providers are checked and can install updates", async (t) => {
  const f = await fixture(t);
  const enabled = new Set(["claude"]);
  f.options.enabled = (id) => enabled.has(id);
  const client = f.start();
  await client.check();
  assert.deepEqual(Object.keys(client.status()), ["claude"]);
  assert.equal(f.probes.length, 1);
  enabled.clear();
  assert.equal(await client.install("claude", client.status().claude.latest), "retry");
  await client.check(true);
  assert.equal(f.calls.length, 1);
  enabled.add("kimi");
  await client.check();
  assert.equal(client.status().kimi.phase, "available");
  assert.equal(f.calls.length, 2);
  assert.equal(f.probes.length, 2);
});

test("provider checks share work across windows and use the disk cache until the next day", async (t) => {
  const f = await fixture(t);
  const client = f.start();
  assert.deepEqual(client.status(), {});
  await Promise.all([client.check(), client.check(true), client.check()]);
  assert.equal(client.status().codex.phase, "available");
  assert.equal(client.status().kimi.latest, "2.10.2");
  await f.start().check();
  assert.equal(f.probes.length, 3);
  assert.equal(f.calls.length, 3);
  await client.check();
  f.advance();
  await client.check();
  assert.equal(f.calls.length, 6);
  await client.check(true);
  assert.equal(f.calls.length, 9);
  assert.equal(f.probes.length, 6);
  assert.deepEqual(f.launches, []);
  assert.ok(newer("2.10.0", "2.9.99"));
  assert.ok(!newer("2.1.0-beta", "2.0.0"));
  assert.ok(!newer("2.0.0", "2.0.0"));
});

test("failed checks never say up to date, and absent CLIs do not trigger requests", async (t) => {
  const f = await fixture(t);
  f.options.host.resolveKimiBinary = () => null;
  await fs.mkdir(path.join(f.options.directory, ".claude"));
  await fs.writeFile(path.join(f.options.directory, ".claude", "settings.json"), '{"autoUpdatesChannel":"stable"}');
  f.release.prerelease = true;
  const client = f.start();
  const rows = await client.check();
  assert.equal(rows.kimi.phase, "missing");
  assert.equal(rows.codex.phase, "error");
  assert.equal(rows.codex.current, "0.99.9");
  assert.equal(rows.claude.phase, "available");
  assert.ok(f.calls.some((url) => url.endsWith("/stable")));
  assert.equal(f.calls.length, 2);
  f.release.prerelease = false;
  assert.equal((await client.check(true)).codex.phase, "available");
});

test("upgrades require idle agents, a known destination, and the exact version shown", async (t) => {
  const f = await fixture(t);
  f.options.busy = (id) => id === "kimi";
  f.options.env.CODEX_CLI_PATH = __filename;
  const client = f.start();
  await client.check();
  assert.equal(await client.install("unknown", "1.0.0"), "retry");
  assert.equal(await client.install("codex", "0.100.1"), "retry");
  assert.equal(await client.install("kimi", "2.10.2"), "busy");
  assert.equal(await client.install("claude", "2.1.11"), "retry");
  assert.deepEqual(f.launches, []);
  const first = client.install("claude", "2.1.10");
  assert.equal(await client.install("claude", "2.1.10"), "retry");
  assert.equal(await first, "ok");
  assert.deepEqual(f.launches, [{ runtime: "claude", binary: __filename }]);
  assert.equal(client.status().claude.phase, "terminal");
});

test("Codex checks the release again before staging, and rejects a substituted asset", async (t) => {
  const f = await fixture(t);
  const client = f.start();
  await client.check();
  const original = f.release.assets[0].browser_download_url;
  f.release.assets[0].browser_download_url = "https://invalid.example/download";
  assert.equal(await client.install("codex", "0.100.1"), "failed");
  assert.deepEqual(f.launches, []);
  f.release.assets[0].browser_download_url = original;
  await client.check(true);
  assert.equal(await client.install("codex", "0.100.1"), "ok");
  assert.equal(client.status().codex.phase, "restart");
  assert.equal(f.launches[0].version, "0.100.1");
});

test("only a digest-verified matching Codex package activates on the next launch", async (t) => {
  const { options: { directory } } = await fixture(t);
  const key = "win32-x64";
  const spec = CODEX_RUNTIME_SPECS[key];
  const version = "1.2.3";
  const input = path.join(directory, "source");
  await fs.mkdir(path.join(input, "bin"), { recursive: true });
  await fs.writeFile(path.join(input, spec.entrypoint), "fake, never executed");
  await fs.writeFile(path.join(input, "codex-package.json"), JSON.stringify({ ...spec, version }));
  execFileSync("tar", ["-czf", "../payload.tar.gz", "codex-package.json", "bin"], { cwd: input });
  const bytes = await fs.readFile(path.join(directory, "payload.tar.gz"));
  const options = {
    directory, host: { codexPackageKey: key, tarBinary: "tar" },
    fetchImpl: async () => new Response(bytes), probe: async () => version,
  };
  const asset = { ...spec, sha256: "bad" };
  const release = { version, runtimes: { [key]: asset } };
  const runtime = createManagedCodex(options);
  assert.equal(runtime.choose("original"), "original");
  await assert.rejects(runtime.stage(release), /digest/);
  assert.equal(runtime.pending, undefined);
  asset.sha256 = createHash("sha256").update(bytes).digest("hex");
  await runtime.stage(release);
  assert.equal(runtime.pending, version);
  assert.equal(runtime.selected, undefined);
  assert.equal(createManagedCodex({ ...options, pinned: true }).choose("pinned"), "pinned");
  const next = createManagedCodex(options);
  assert.equal(next.choose("original"), path.join(directory, "codex-runtime", key, version, spec.entrypoint));
  next.disable();
  assert.equal(next.selected, null);
  assert.equal(next.fallback, "original");

  const calls = [];
  const firstUse = createManagedCodex({
    ...options,
    fetchImpl: async (url) => {
      calls.push(url);
      if (url !== CODEX_RELEASE_API) return new Response(bytes);
      return Response.json({
        tag_name: "rust-v" + version,
        assets: Object.values(CODEX_RUNTIME_SPECS).map(({ asset: name }) => ({
          name, digest: "sha256:" + asset.sha256,
          browser_download_url: "https://github.com/openai/codex/releases/download/rust-v" + version + "/" + name,
        })),
      });
    },
  });
  assert.equal(await firstUse.ensure("system"), "system");
  assert.deepEqual(calls, []);
  const first = firstUse.ensure("codex");
  assert.equal(firstUse.ensure("codex"), first);
  const installed = await first;
  assert.equal(firstUse.pending, undefined);
  assert.equal(await firstUse.ensure("codex"), installed);
  assert.equal(calls.length, 2);
  assert.equal(createManagedCodex(options).choose("codex"), installed);
  assert.equal(createManagedCodex(options).choose("system"), "system");
});

async function downloadFixture(t) {
  const { options: { directory: root } } = await fixture(t);
  const content = Buffer.from("a verified package");
  const sha256 = createHash("sha256").update(content).digest("hex");
  const asset = { size: content.length, sha256, downloadUrl: "https://example.invalid/fixture" };
  const file = path.join(root, `download-${sha256}.part`);
  const progress = [];
  const download = (fetchImpl, idleMs) => downloadRuntime({
    root, asset, fetchImpl, idleMs, progress: (detail) => progress.push(detail),
  });
  return { content, file, download, progress };
}

test("an interrupted package resumes from disk and a verified file can be reused offline", async (t) => {
  const { download, content, file, progress } = await downloadFixture(t);
  await assert.rejects(download(async () => new Response(content.subarray(0, 7))), { code: "INCOMPLETE" });
  assert.equal((await fs.stat(file)).size, 7);
  await download(async (_, { headers }) => {
    assert.equal(headers.Range, "bytes=7-");
    return new Response(content.subarray(7), {
      status: 206,
      headers: { "Content-Range": `bytes 7-${content.length - 1}/${content.length}` },
    });
  });
  assert.deepEqual(await fs.readFile(file), content);
  assert.equal(progress.at(-1).step, "verify");
  assert.equal(await download(() => assert.fail("downloaded twice")), file);
});

test("incorrect ranges never append and servers ignoring Range replace the partial file", async (t) => {
  const { download, content, file } = await downloadFixture(t);
  await fs.writeFile(file, "wrong");
  await assert.rejects(download(async () => new Response(content, {
    status: 206, headers: { "Content-Range": "bytes 0-1/2" },
  })), { code: "BAD_RANGE" });
  assert.equal(await fs.readFile(file, "utf8"), "wrong");
  await download(async () => new Response(content));
  assert.deepEqual(await fs.readFile(file), content);
  await fs.writeFile(file, Buffer.alloc(content.length));
  await assert.rejects(download(() => assert.fail("network not required")), { code: "DIGEST_MISMATCH" });
  await assert.rejects(fs.stat(file), { code: "ENOENT" });
});

test("only an idle transfer times out, even when total elapsed time exceeds the deadline", async (t) => {
  const { download, content } = await downloadFixture(t);
  await assert.rejects(download((_, { signal }) => new Promise((resolve, reject) => {
    signal.addEventListener("abort", () => reject(new Error("timeout")));
  }), 25), { code: "IDLE_TIMEOUT" });
  await download(async () => ({
    ok: true, status: 200,
    body: (async function* () {
      for (const value of content) {
        await new Promise((r) => setTimeout(r, 18));
        yield Buffer.from([value]);
      }
    })(),
  }), 200);
});

test("provider progress reports the failing step and retries without logging signed URLs", async (t) => {
  const f = await fixture(t);
  const logged = [];
  f.options.logFailure = (value) => logged.push(value);
  const client = f.start();
  await client.check();
  f.options.managed.stage = async (_, progress) => {
    progress({ step: "download", total: 100, received: 55 });
    throw Object.assign(new Error("private signed URL"), { code: "IDLE_TIMEOUT" });
  };
  assert.equal(await client.install("codex", "0.100.1"), "failed");
  assert.equal(client.status().codex.detail.received, 55);
  assert.equal(logged[0].code, "IDLE_TIMEOUT");
  assert.doesNotMatch(JSON.stringify(logged), /private/);
  f.options.managed.stage = async () => {};
  assert.equal(await client.install("codex", "0.100.1"), "ok");
});
