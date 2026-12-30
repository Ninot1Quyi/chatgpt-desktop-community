const fs = require("node:fs/promises");
const path = require("node:path");
const { getClaudeConfigDir } = require("./claude-history.cjs");
const { CODEX_RELEASE_API, codexReleaseManifestFromPayload } = require("./codex-release.cjs");
const { binaryVersion, newer } = require("./managed-codex.cjs");

const DAY = 86400000;
const agents = ["codex", "claude", "kimi"];
const versionPattern = /^\d+\.\d+\.\d+$/;

async function readJson(file) {
  try { return JSON.parse(await fs.readFile(file, "utf8")) || {}; } catch { return {}; }
}

async function remoteVersion(agent, fetchImpl, homePath, env) {
  let url;
  if (agent === "codex") url = CODEX_RELEASE_API;
  if (agent === "kimi") url = "https://code.kimi.ai/kimi-code/latest";
  if (agent === "claude") {
    const settings = await readJson(path.join(getClaudeConfigDir(homePath, env), "settings.json"));
    const tag = settings.autoUpdatesChannel === "stable" ? "stable" : "latest";
    url = `https://registry.npmjs.org/@anthropic-ai%2fclaude-code/${tag}`;
  }
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(10000), cache: "no-store" });
  if (!res.ok) throw new Error("Release check failed");
  if (agent === "codex") return codexReleaseManifestFromPayload(await res.json()).version;
  const version = agent === "kimi" ? (await res.text()).trim() : (await res.json()).version;
  if (typeof version !== "string" || !versionPattern.test(version)) throw new Error("Invalid release version");
  return version;
}

function createProviderUpdates({
  homePath, directory, host, managed, codexBinary, busy, publish, fetchImpl,
  now = Date.now, probe = binaryVersion, env = process.env, logFailure = () => {},
  enabled = () => true,
}) {
  const cacheFile = path.join(directory, "provider-updates.json");
  const snapshot = {};
  const binaries = {
    codex: codexBinary,
    claude: () => host.resolveClaudeBinary(homePath, env),
    kimi: () => host.resolveKimiBinary(homePath, env),
  };
  let inflight;
  let installing;
  let nextCheck = 0;
  const status = () => ({ ...snapshot });
  const report = (agent, value) => {
    snapshot[agent] = value;
    publish(status());
  };

  async function inspect(agent, cached, refresh) {
    const binary = binaries[agent]();
    const custom = !!env[`${agent.toUpperCase()}_CLI_PATH`];
    if (!binary) return { phase: "missing" };
    const info = await fs.stat(binary).catch(() => null);
    const stamp = info && `${info.dev}:${info.ino}:${info.mtimeMs}:${info.size}`;
    const reuse = !refresh && stamp && stamp === cached?.stamp && versionPattern.test(cached?.current);
    const current = reuse ? cached.current : await probe(binary);
    const recent = !refresh && cached?.checkedAt <= now() && now() - cached.checkedAt < DAY;
    if (agent === "codex" && managed.pending) {
      return { current, latest: managed.pending, custom, phase: "restart", stamp };
    }
    if (recent && cached.phase === "error") return { ...cached, current, stamp };
    let latest;
    try {
      latest = recent && versionPattern.test(cached.latest)
        ? cached.latest : await remoteVersion(agent, fetchImpl, homePath, env);
    } catch {
      return { current, phase: "error", stamp, checkedAt: now() };
    }
    const phase = newer(latest, current) ? "available" : "current";
    return { current, latest, custom, phase, stamp, checkedAt: recent ? cached.checkedAt : now() };
  }

  async function run(refresh) {
    const cache = await readJson(cacheFile);
    const save = { ...cache };
    const active = agents.filter(enabled);
    await Promise.all(active.map(async (agent) => {
      report(agent, { ...snapshot[agent], checking: true });
      try {
        const result = await inspect(agent, cache[agent], refresh);
        save[agent] = result.phase === "restart" ? cache[agent] : result;
        report(agent, result);
      } catch {
        report(agent, { phase: "error" });
      }
    }));
    await fs.writeFile(cacheFile, JSON.stringify(save)).catch(() => {});
    const checks = active.map((agent) => save[agent]?.checkedAt).filter(Number.isFinite);
    nextCheck = Math.min(now(), ...checks) + DAY;
  }

  function check(refresh = false) {
    const missing = () => agents.some((id) => enabled(id) && !snapshot[id]);
    if (inflight) return inflight.then((rows) => missing() ? check() : rows);
    if (installing || !agents.some(enabled) || (!refresh && now() < nextCheck && !missing())) return Promise.resolve(status());
    inflight = run(refresh).then(status).finally(() => { inflight = null; });
    return inflight;
  }

  async function install(agent, version) {
    const row = snapshot[agent];
    if (!agents.includes(agent) || !enabled(agent) || !["available", "failed"].includes(row?.phase) || row.custom || row.latest !== version
      || installing || inflight) return "retry";
    if (busy(agent)) return "busy";
    installing = agent;
    const progress = (detail) => report(agent, { ...row, phase: "installing", detail });
    progress({ step: "check" });
    try {
      const binary = binaries[agent]();
      if (!binary || await probe(binary) !== row.current || !newer(version, row.current)) throw new Error("Installation changed");
      if (busy(agent)) {
        report(agent, row);
        return "busy";
      }
      if (agent === "codex") {
        // Never download a URL or trust a digest supplied by the renderer or disk cache.
        progress({ step: "release" });
        const res = await fetchImpl(CODEX_RELEASE_API, { signal: AbortSignal.timeout(12000), cache: "no-store" });
        if (!res.ok) throw new Error("Release check failed");
        const release = codexReleaseManifestFromPayload(await res.json());
        if (release.version !== version || !newer(version, row.current)) throw new Error("Release changed");
        await managed.stage(release, progress);
        report(agent, { ...row, phase: "restart" });
      } else {
        const result = await host.startUpgrade({ runtime: agent, binary }, {
          directory, version, fetchImpl, progress, probe,
          async checkCurrent() {
            if (binaries[agent]() !== binary || await probe(binary) !== row.current || !enabled(agent) || busy(agent)) {
              throw new Error("Installation changed");
            }
          },
        });
        if (result?.current === version) {
          report(agent, { current: version, latest: version, phase: "current", checkedAt: now() });
        } else {
          report(agent, { ...row, phase: "terminal" });
          nextCheck = 0;
        }
      }
      return "ok";
    } catch (error) {
      // Never log raw fetch URLs (including signed redirects), paths or CLI output.
      const raw = String(error.cause?.code || error.code || error.name || "");
      const code = /^[A-Z0-9_]{1,40}$/.test(raw) ? raw : "UNKNOWN";
      const detail = { ...snapshot[agent].detail, code };
      logFailure({ agent, version, ...detail });
      report(agent, { ...row, phase: "failed", detail });
      return "failed";
    } finally {
      installing = null;
    }
  }

  return {
    check, install, status,
    invalidate(agent) {
      delete snapshot[agent];
      nextCheck = 0;
    },
    dueIn: () => agents.some(enabled) ? Math.max(0, nextCheck - now()) : DAY,
    isInstalling: (agent) => installing === agent,
  };
}

module.exports = { createProviderUpdates };
