const fs = require("node:fs");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { binaryVersion } = require("./managed-codex.cjs");
const { downloadRuntime, checksum } = require("./runtime-download.cjs");

const execute = promisify(execFile);
const CLAUDE = "https://storage.googleapis.com/claude-code-dist-86c565f3-f756-42ad-8dfa-d59b1c096819/claude-code-releases";
const KIMI = "https://code.kimi.ai/kimi-code";
const AGY = "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests";
const STABLE = /^\d+\.\d+\.\d+$/;
const resolvers = {
  claude: "resolveClaudeBinary",
  kimi: "resolveKimiBinary",
  antigravity: "resolveAntigravityBinary",
};

async function releaseFor(agent, host, fetchImpl) {
  async function read(url) {
    const response = await fetchImpl(url, { signal: AbortSignal.timeout(15000), cache: "no-store" });
    if (!response.ok) throw new Error("Agent release unavailable");
    return response;
  }
  if (agent === "antigravity") {
    const { platform, archiveMember } = host.gravityRelease;
    const { version, url, sha512 } = await (await read(AGY + "/" + platform + ".json")).json();
    if (!STABLE.test(version) || typeof url !== "string"
      || !url.startsWith("https://storage.googleapis.com/antigravity-public/antigravity-cli/" + version + "-")
      || !/^[a-f0-9]{128}$/.test(sha512)) throw new Error("Invalid Antigravity release");
    return { version, downloadUrl: url, sha512, archiveMember };
  }
  const claude = agent === "claude";
  const base = claude ? CLAUDE : KIMI;
  const version = (await (await read(base + "/latest")).text()).trim();
  if (!STABLE.test(version)) throw new Error("Invalid agent version");
  const root = base + (claude ? "/" : "/binaries/") + version;
  const manifest = await (await read(root + "/manifest.json")).json();
  const key = host.codexPackageKey;
  const entry = manifest.platforms?.[key];
  const file = host.runtimeFiles[agent];
  const expected = claude ? file : file.replace("kimi", "kimi-code-" + key);
  if (manifest.version !== version || (claude ? entry?.binary : entry?.filename) !== expected
    || !/^[a-f0-9]{64}$/i.test(entry?.checksum)) throw new Error("Invalid agent release");
  const downloadUrl = claude ? root + "/" + key + "/" + file : root + "/" + expected;
  const asset = { version, downloadUrl, sha256: entry.checksum.toLowerCase(), size: entry.size };
  const compressed = "kimi-code-" + key + ".zst";
  if (agent === "kimi" && entry.zstd?.file === compressed && /^[a-f0-9]{64}$/i.test(entry.zstd.sha256)) {
    asset.compressed = { downloadUrl: root + "/" + compressed, sha256: entry.zstd.sha256.toLowerCase() };
  }
  return asset;
}

// Discovery, login and removal never download anything. Only an explicit
// prepare request can populate the application's private runtime directory.
function createLocalRuntimes({ directory, platformHost, fetchImpl, unpackZstd, probe = binaryVersion, progress = () => {} }) {
  const host = { ...platformHost };
  const pending = new Map();
  function validate(agent) {
    if (typeof agent !== "string" || !Object.hasOwn(resolvers, agent)) throw new Error("Unknown agent");
  }
  // Never use the resolved system binary as an uninstall target. In particular
  // do not follow symlinks or junctions substituted for either parent directory.
  function managed(agent) {
    validate(agent);
    const base = path.join(directory, "agent-runtimes");
    const root = path.join(base, agent);
    for (const dir of [base, root]) {
      const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
      if (stat && !stat.isDirectory()) throw new Error("Invalid CLI directory");
    }
    const file = path.join(root, host.runtimeFiles[agent]);
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (stat && (!stat.isFile() || stat.nlink !== 1)) throw new Error("Invalid CLI file");
    return { file, installed: !!stat };
  }
  function status(agent, home, env = process.env) {
    validate(agent);
    const local = platformHost[resolvers[agent]](home, env);
    const configured = env[agent.toUpperCase() + "_CLI_PATH"];
    try {
      const { installed, file } = managed(agent);
      if (local) return { source: "external", managed: installed && !configured && local !== file };
      if (installed) return { source: "managed", managed: true };
      return { source: configured ? "configured" : "missing", managed: false };
    } catch {
      return { source: local ? "external" : "invalid", managed: false };
    }
  }
  for (const [agent, resolve] of Object.entries(resolvers)) {
    host[resolve] = (home, env) => {
      const local = platformHost[resolve](home, env);
      if (local || !host.runtimeFiles) return local;
      try {
        const { file, installed } = managed(agent);
        return installed ? file : null;
      } catch {
        return null;
      }
    };
  }

  async function install(agent, resolve) {
    const { file } = managed(agent);
    const report = (detail) => progress(agent, detail);
    report({ step: "check" });
    const asset = await releaseFor(agent, host, fetchImpl);
    const root = path.dirname(file);
    await fs.promises.mkdir(root, { recursive: true });
    managed(agent);
    const compressed = unpackZstd && asset.compressed;
    const payload = await downloadRuntime({ root, asset: compressed || asset, fetchImpl, progress: report });
    const work = await fs.promises.mkdtemp(path.join(root, ".stage-"));
    const staged = path.join(work, path.basename(file));
    try {
      if (compressed) {
        report({ step: "extract" });
        await unpackZstd(payload, staged);
        if (await checksum(staged, "sha256") !== asset.sha256) throw new Error("DIGEST_MISMATCH");
      } else if (asset.archiveMember) {
        report({ step: "extract" });
        await execute(host.tarBinary, ["-xzf", payload, "-C", work, asset.archiveMember], {
          timeout: 90000, windowsHide: true,
        });
        await fs.promises.rename(path.join(work, asset.archiveMember), staged);
      } else {
        await fs.promises.rename(payload, staged);
      }
      if (!(await fs.promises.lstat(staged)).isFile()) throw new Error("Invalid agent executable");
      await fs.promises.chmod(staged, 0o755);
      report({ step: "probe" });
      if (await probe(staged, 30000) !== asset.version) throw new Error("Unexpected agent version");
      const existing = resolve();
      if (existing) return existing;
      managed(agent);
      await fs.promises.rename(staged, file);
      return file;
    } finally {
      if (asset.archiveMember || compressed) await fs.promises.unlink(payload).catch(() => {});
      await fs.promises.rm(work, { recursive: true, force: true }).catch(() => {});
    }
  }

  function ensure(agent, home, env = process.env) {
    validate(agent);
    const resolve = () => host[resolvers[agent]](home, env);
    const local = resolve();
    if (local) return Promise.resolve(local);
    if (env[agent.toUpperCase() + "_CLI_PATH"]) throw new Error("Check the configured agent CLI path");
    if (!pending.has(agent)) {
      pending.set(agent, install(agent, resolve).finally(() => pending.delete(agent)));
    }
    return pending.get(agent);
  }

  function requireInstalled(agent, home, env = process.env) {
    validate(agent);
    if (pending.has(agent)) throw new Error("CLI installation in progress");
    if (!host[resolvers[agent]](home, env)) throw new Error("Install the CLI in Providers first.");
  }

  function uninstall(agent, home, env = process.env) {
    validate(agent);
    if (pending.has(agent)) throw new Error("CLI installation in progress");
    if (!status(agent, home, env).managed) throw new Error("No app-managed CLI");
    // One fixed file only. Leave the provider's own settings, credentials,
    // history and any externally installed executable untouched.
    fs.unlinkSync(managed(agent).file);
  }

  return { host, ensure, status, requireInstalled, uninstall };
}

module.exports = { createLocalRuntimes, releaseFor };
