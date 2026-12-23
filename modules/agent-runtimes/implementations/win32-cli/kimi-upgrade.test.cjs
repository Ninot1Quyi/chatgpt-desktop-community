const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const { createHash } = require("node:crypto");
const os = require("node:os");
const path = require("node:path");
const host = require("./host.cjs");
const { createProviderUpdates } = require("../../main/provider-updates.cjs");

async function fixture(t, options = {}) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "community-kimi-upgrade-"));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  const binary = path.join(home, ".kimi-code", "bin", "kimi.exe");
  await fs.mkdir(path.dirname(binary), { recursive: true });
  await fs.writeFile(binary, "0.31.1");
  await fs.writeFile(binary + ".bak", "native backup");
  const version = "2.10.2";
  const checksum = createHash("sha256").update(version).digest("hex");
  const requests = [];
  const steps = [];
  const client = createProviderUpdates({
    homePath: home, directory: home, env: {}, host, enabled: (id) => id === "kimi",
    busy: () => false, publish: (rows) => steps.push(rows.kimi.detail?.step),
    probe: async (file) => {
      const actual = await fs.readFile(file, "utf8");
      if (options.badInstall && file === binary && actual === version) throw new Error("Probe failed");
      return actual;
    },
    fetchImpl: async (url) => {
      requests.push(url);
      if (url.endsWith("/latest")) return new Response(version);
      if (url.endsWith("/manifest.json")) return Response.json({
        version, platforms: { "win32-x64": { filename: "kimi-code-win32-x64.exe", checksum, ...options.asset } },
      });
      return new Response(options.payload || version);
    },
  });
  await client.check();
  assert.equal(client.status().kimi.phase, "available");
  const install = () => client.install("kimi", version);
  return { binary, client, install, requests, steps };
}

test("Windows native Kimi verifies the binary and reports the installed version without a terminal", async (t) => {
  const { binary, client, install, steps, requests } = await fixture(t);
  assert.equal(await install(), "ok");
  assert.equal(client.status().kimi.phase, "current");
  assert.equal(client.status().kimi.current, "2.10.2");
  assert.equal((await client.check(true)).kimi.phase, "current");
  assert.ok(steps.includes("verify"));
  assert.ok(!steps.includes("terminal"));
  assert.equal(requests[2], "https://code.kimi.ai/kimi-code/binaries/2.10.2/kimi-code-win32-x64.exe");
  assert.equal(await fs.readFile(binary + ".community.bak", "utf8"), "0.31.1");
  assert.equal(await fs.readFile(binary + ".bak", "utf8"), "native backup");
});

test("Windows Kimi rejects substituted filenames and corrupt downloads before execution", async (t) => {
  const invalid = await fixture(t, { asset: { filename: "../kimi.exe" } });
  assert.equal(await invalid.install(), "failed");
  assert.equal(invalid.requests.length, 2);
  const broken = await fixture(t, { payload: "truncated" });
  assert.equal(await broken.install(), "failed");
  assert.equal(broken.client.status().kimi.detail.code, "DIGEST_MISMATCH");
  assert.ok(!broken.steps.includes("probe"));
  assert.equal(await fs.readFile(broken.binary, "utf8"), "0.31.1");
});

test("Windows Kimi restores the original executable if the installed copy cannot start", async (t) => {
  const { binary, client, install, steps } = await fixture(t, { badInstall: true });
  assert.equal(await install(), "failed");
  assert.ok(steps.includes("rollback"));
  assert.equal(client.status().kimi.phase, "failed");
  assert.equal(await fs.readFile(binary, "utf8"), "0.31.1");
  assert.equal(await fs.readFile(binary + ".bak", "utf8"), "native backup");
});
