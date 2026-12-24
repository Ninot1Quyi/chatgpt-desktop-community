const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { execFile } = require("node:child_process");
const { downloadRuntime } = require("./runtime-download.cjs");
const { promisify } = require("node:util");
const { CODEX_RUNTIME_SPECS, CODEX_RELEASE_API, codexReleaseManifestFromPayload } = require("./codex-release.cjs");

const execute = promisify(execFile);
const STABLE = /^\d+\.\d+\.\d+$/;

function newer(version, installed) {
  if (!STABLE.test(version) || !STABLE.test(installed)) return false;
  const a = version.split(".").map(Number);
  const b = installed.split(".").map(Number);
  return (a[0] - b[0] || a[1] - b[1] || a[2] - b[2]) > 0;
}

async function binaryVersion(binary, timeout = 8000) {
  const { stdout } = await execute(binary, ["--version"], {
    timeout, maxBuffer: 16384, encoding: "utf8", windowsHide: true,
  });
  const version = stdout.trim().match(/^(?:codex-cli\s+)?(\d+\.\d+\.\d+)(?:\s|$)/)?.[1];
  if (!version) throw new Error("Unrecognized CLI version");
  return version;
}

// Explicit updates take effect on restart. Only a missing first install can
// be activated immediately, before an app-server has started.
function createManagedCodex({ directory, host, fetchImpl, probe = binaryVersion, pinned = false }) {
  const { codexPackageKey: key, tarBinary } = host;
  const spec = CODEX_RUNTIME_SPECS[key];
  const root = path.join(directory, "codex-runtime", key);
  const pointer = path.join(root, "active.json");
  let selected;
  let fallback;
  let pending;
  let preparing;

  function choose(original) {
    fallback = original;
    if (pinned || !spec) return original;
    try {
      const { version, automatic } = JSON.parse(fs.readFileSync(pointer, "utf8"));
      // A CLI installed by the user later supersedes our first-use fallback.
      if (automatic && original !== "codex") return original;
      if (typeof version !== "string" || !STABLE.test(version)) return original;
      const folder = path.join(root, version);
      const binary = path.join(folder, spec.entrypoint);
      const manifest = JSON.parse(fs.readFileSync(path.join(folder, "codex-package.json"), "utf8"));
      if (manifest.target !== spec.target || manifest.entrypoint !== spec.entrypoint
        || manifest.version !== version || !fs.lstatSync(binary).isFile()) return original;
      const bundled = path.resolve(path.dirname(original), "..", "codex-package.json");
      if (fs.existsSync(bundled)) {
        const base = JSON.parse(fs.readFileSync(bundled, "utf8"));
        if (!newer(version, base.version)) return original;
      }
      selected = binary;
      return binary;
    } catch {
      return original;
    }
  }

  async function stage(release, progress = () => {}, automatic = false) {
    if (pinned || !spec || !STABLE.test(release.version)) throw new Error("Invalid Codex installation");
    const asset = release.runtimes[key];
    progress({ step: "prepare" });
    await fs.promises.mkdir(root, { recursive: true });
    const archive = await downloadRuntime({ root, asset, fetchImpl, progress });
    const work = await fs.promises.mkdtemp(path.join(root, ".stage-"));
    const folder = path.join(work, "package");
    try {
      progress({ step: "extract" });
      await fs.promises.mkdir(folder);
      await execute(tarBinary, ["-xzf", path.relative(work, archive), "-C", "package"], {
        cwd: work, windowsHide: true, timeout: 90000,
      });
      progress({ step: "probe" });
      const manifest = JSON.parse(await fs.promises.readFile(path.join(folder, "codex-package.json"), "utf8"));
      const binary = path.join(folder, spec.entrypoint);
      if (manifest.target !== spec.target || manifest.entrypoint !== spec.entrypoint
        || manifest.version !== release.version || !(await fs.promises.lstat(binary)).isFile()
        || await probe(binary, 30000) !== release.version) throw new Error("Incorrect Codex package");
      progress({ step: "save" });
      const destination = path.join(root, release.version);
      // A previous failed launch may have left this version on disk.
      if (fs.existsSync(destination)) {
        if (selected === path.join(destination, spec.entrypoint)) throw new Error("Already active");
        await fs.promises.rename(destination, path.join(work, "previous"));
      }
      await fs.promises.rename(folder, destination);
      const marker = path.join(work, randomUUID());
      await fs.promises.writeFile(marker, JSON.stringify({ version: release.version, automatic }));
      await fs.promises.rename(marker, pointer);
      pending = release.version;
      await fs.promises.unlink(archive).catch(() => {});
    } finally {
      await fs.promises.rm(work, { recursive: true, force: true }).catch(() => {});
    }
  }

  async function installMissing() {
    if (pinned || !spec) throw new Error("Check CODEX_CLI_PATH or install Codex locally");
    const response = await fetchImpl(CODEX_RELEASE_API, { signal: AbortSignal.timeout(12000), cache: "no-store" });
    if (!response.ok) throw new Error("Codex release unavailable");
    await stage(codexReleaseManifestFromPayload(await response.json()), undefined, true);
    pending = undefined;
    const binary = choose("codex");
    if (!selected) throw new Error("Could not activate Codex");
    return binary;
  }

  function ensure(original) {
    if (selected) return Promise.resolve(selected);
    if (original !== "codex") return Promise.resolve(original);
    if (!fallback) choose(original);
    if (selected) return Promise.resolve(selected);
    preparing ??= installMissing().finally(() => { preparing = null; });
    return preparing;
  }

  return {
    choose, stage, ensure,
    get pending() { return pending; },
    get selected() { return selected; },
    get fallback() { return fallback; },
    disable() {
      if (!selected) return;
      selected = null;
      if (!pending) {
        try { fs.rmSync(pointer, { force: true }); } catch {}
      }
    },
  };
}

module.exports = { binaryVersion, createManagedCodex, newer };
