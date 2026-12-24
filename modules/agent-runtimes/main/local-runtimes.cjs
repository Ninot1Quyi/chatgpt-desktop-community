const fs = require("node:fs");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { binaryVersion } = require("./managed-codex.cjs");
const { downloadRuntime } = require("./runtime-download.cjs");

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
  return { version, downloadUrl, sha256: entry.checksum.toLowerCase(), size: entry.size };
}

// Discovery is always offline. Only explicit prepare, login and run requests
// may fetch a binary. Keep all files outside the provider's own directories.
function createLocalRuntimes({ directory, platformHost, fetchImpl, probe = binaryVersion }) {
  const host = { ...platformHost };
  const pending = new Map();
  const destination = (agent) => path.join(directory, "agent-runtimes", agent, host.runtimeFiles[agent]);
  for (const [agent, resolve] of Object.entries(resolvers)) {
    host[resolve] = (home, env) => {
      const local = platformHost[resolve](home, env);
      if (local || !host.runtimeFiles) return local;
      const file = destination(agent);
      return fs.lstatSync(file, { throwIfNoEntry: false })?.isFile() ? file : null;
    };
  }

  async function install(agent, resolve) {
    const asset = await releaseFor(agent, host, fetchImpl);
    const file = destination(agent);
    const root = path.dirname(file);
    await fs.promises.mkdir(root, { recursive: true });
    const payload = await downloadRuntime({ root, asset, fetchImpl, progress: () => {} });
    const work = await fs.promises.mkdtemp(path.join(root, ".stage-"));
    const staged = path.join(work, path.basename(file));
    try {
      if (asset.archiveMember) {
        await execute(host.tarBinary, ["-xzf", payload, "-C", work, asset.archiveMember], {
          timeout: 90000, windowsHide: true,
        });
        await fs.promises.rename(path.join(work, asset.archiveMember), staged);
      } else {
        await fs.promises.rename(payload, staged);
      }
      if (!(await fs.promises.lstat(staged)).isFile()) throw new Error("Invalid agent executable");
      await fs.promises.chmod(staged, 0o755);
      if (await probe(staged, 30000) !== asset.version) throw new Error("Unexpected agent version");
      const existing = resolve();
      if (existing) return existing;
      await fs.promises.rename(staged, file);
      return file;
    } finally {
      if (asset.archiveMember) await fs.promises.unlink(payload).catch(() => {});
      await fs.promises.rm(work, { recursive: true, force: true }).catch(() => {});
    }
  }

  function ensure(agent, home, env = process.env) {
    if (!Object.hasOwn(resolvers, agent)) throw new Error("Unknown agent");
    const resolve = () => host[resolvers[agent]](home, env);
    const local = resolve();
    if (local) return Promise.resolve(local);
    if (env[agent.toUpperCase() + "_CLI_PATH"]) throw new Error("Check the configured agent CLI path");
    if (!pending.has(agent)) {
      pending.set(agent, install(agent, resolve).finally(() => pending.delete(agent)));
    }
    return pending.get(agent);
  }

  return { host, ensure };
}

module.exports = { createLocalRuntimes, releaseFor };
