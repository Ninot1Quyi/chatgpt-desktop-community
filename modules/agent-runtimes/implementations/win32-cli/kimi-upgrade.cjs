const fs = require("node:fs/promises");
const path = require("node:path");
const { downloadRuntime } = require("../../main/runtime-download.cjs");

// Windows native Kimi can announce a release via "upgrade" without installing
// it. Use the official installer's bare executable and SHA-256 manifest.
async function upgradeKimi(binary, { directory, version, fetchImpl, progress, probe, checkCurrent }) {
  progress({ step: "release" });
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error("Invalid Kimi version");
  const base = "https://code.kimi.ai/kimi-code/binaries/" + version;
  const response = await fetchImpl(base + "/manifest.json", {
    signal: AbortSignal.timeout(12000), cache: "no-store",
  });
  if (!response.ok) throw new Error("Kimi release unavailable");
  const release = await response.json();
  const entry = release?.platforms?.["win32-x64"];
  if (release?.version !== version || entry?.filename !== "kimi-code-win32-x64.exe"
    || typeof entry.checksum !== "string" || !/^[a-f0-9]{64}$/i.test(entry.checksum)) {
    throw new Error("Invalid Kimi release");
  }
  progress({ step: "prepare" });
  const root = path.join(directory, "kimi-runtime");
  await fs.mkdir(root, { recursive: true });
  const asset = { downloadUrl: base + "/" + entry.filename, sha256: entry.checksum.toLowerCase() };
  // The manifest has no byte count. Only request one when resuming a partial file.
  const partial = path.join(root, "download-" + asset.sha256 + ".part");
  if (await fs.lstat(partial).catch(() => null)) {
    const head = await fetchImpl(asset.downloadUrl, { method: "HEAD", signal: AbortSignal.timeout(10000) }).catch(() => null);
    if (head?.ok) asset.size = Number(head.headers.get("content-length")) || undefined;
  }
  const file = await downloadRuntime({ root, asset, fetchImpl, progress });
  progress({ step: "save" });
  const work = await fs.mkdtemp(path.join(path.dirname(binary), ".community-update-"));
  const staged = path.join(work, "kimi.exe");
  const previous = path.join(work, "previous.exe");
  const backup = binary + ".community.bak";
  try {
    await fs.copyFile(file, staged, fs.constants.COPYFILE_EXCL);
    progress({ step: "probe" });
    if (await probe(staged, 30000) !== version) throw new Error("Unexpected Kimi version");
    progress({ step: "check" });
    if (!(await fs.lstat(binary)).isFile()) throw new Error("Unsupported Kimi installation");
    await fs.copyFile(binary, previous, fs.constants.COPYFILE_EXCL);
    await checkCurrent();
    progress({ step: "save" });
    // Same-volume replacement leaves the existing executable in place if
    // Windows denies the rename. Keep Kimi's own .bak untouched.
    await fs.rename(previous, backup);
    await fs.rename(staged, binary);
    progress({ step: "probe" });
    try {
      if (await probe(binary, 30000) !== version) throw new Error("Installed Kimi version mismatch");
    } catch (error) {
      progress({ step: "rollback" });
      await fs.rename(backup, binary);
      progress({ step: "probe" });
      throw error;
    }
    await fs.unlink(file).catch(() => {});
    return { current: version };
  } finally {
    await fs.rm(work, { recursive: true, force: true }).catch(() => {});
  }
}

module.exports = { upgradeKimi };
