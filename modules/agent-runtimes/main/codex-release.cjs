const CODEX_RELEASE_API =
  "https://api.github.com/repos/openai/codex/releases/latest";

const CODEX_RUNTIME_SPECS = Object.freeze({
  "darwin-arm64": Object.freeze({
    asset: "codex-package-aarch64-apple-darwin.tar.gz",
    target: "aarch64-apple-darwin",
    entrypoint: "bin/codex",
  }),
  "darwin-x64": Object.freeze({
    asset: "codex-package-x86_64-apple-darwin.tar.gz",
    target: "x86_64-apple-darwin",
    entrypoint: "bin/codex",
  }),
  "win32-x64": Object.freeze({
    asset: "codex-package-x86_64-pc-windows-msvc.tar.gz",
    target: "x86_64-pc-windows-msvc",
    entrypoint: "bin/codex.exe",
  }),
});

function stableVersion(releaseTag) {
  const match = /^rust-v(\d+\.\d+\.\d+)$/.exec(releaseTag || "");
  if (!match) {
    throw new Error(
      `Latest Codex release tag must be stable rust-vX.Y.Z, received ${releaseTag || "<missing>"}`,
    );
  }
  return match[1];
}

function expectedDownloadUrl(releaseTag, asset) {
  return `https://github.com/openai/codex/releases/download/${releaseTag}/${asset}`;
}

function sha256FromDigest(digest, asset) {
  const match = /^sha256:([0-9a-f]{64})$/i.exec(digest || "");
  if (!match) {
    throw new Error(`Latest Codex release asset ${asset} has no valid SHA-256 digest`);
  }
  return match[1].toLowerCase();
}

function codexReleaseManifestFromPayload(
  payload,
  { resolvedAt = new Date().toISOString() } = {},
) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("Latest Codex release response must be an object");
  }
  if (payload.draft || payload.prerelease) {
    throw new Error("Latest Codex release must not be a draft or prerelease");
  }
  const releaseTag = payload.tag_name;
  const version = stableVersion(releaseTag);
  const assets = new Map(
    (Array.isArray(payload.assets) ? payload.assets : [])
      .map((asset) => [asset?.name, asset]),
  );
  const runtimes = {};
  for (const [key, spec] of Object.entries(CODEX_RUNTIME_SPECS)) {
    const asset = assets.get(spec.asset);
    if (!asset) {
      throw new Error(`Latest Codex release is missing ${spec.asset}`);
    }
    const downloadUrl = expectedDownloadUrl(releaseTag, spec.asset);
    if (asset.browser_download_url !== downloadUrl) {
      throw new Error(`Unexpected download URL for ${spec.asset}`);
    }
    runtimes[key] = {
      ...spec,
      sha256: sha256FromDigest(asset.digest, spec.asset),
      ...(Number.isSafeInteger(asset.size) && asset.size > 0 && { size: asset.size }),
      downloadUrl,
    };
  }
  return validateCodexReleaseManifest({
    schemaVersion: 1,
    source: CODEX_RELEASE_API,
    releaseTag,
    version,
    publishedAt: payload.published_at || null,
    resolvedAt,
    runtimes,
  });
}

function validateCodexReleaseManifest(manifest) {
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    throw new Error("Codex release manifest must be an object");
  }
  if (manifest.schemaVersion !== 1 || manifest.source !== CODEX_RELEASE_API) {
    throw new Error("Unsupported Codex release manifest");
  }
  const version = stableVersion(manifest.releaseTag);
  if (manifest.version !== version) {
    throw new Error(
      `Codex release manifest version ${manifest.version || "<missing>"} does not match ${manifest.releaseTag}`,
    );
  }
  const runtimes = {};
  for (const [key, spec] of Object.entries(CODEX_RUNTIME_SPECS)) {
    const runtime = manifest.runtimes?.[key];
    if (
      !runtime
      || runtime.asset !== spec.asset
      || runtime.target !== spec.target
      || runtime.entrypoint !== spec.entrypoint
    ) {
      throw new Error(`Codex release manifest has invalid ${key} metadata`);
    }
    const downloadUrl = expectedDownloadUrl(manifest.releaseTag, spec.asset);
    if (runtime.downloadUrl !== downloadUrl) {
      throw new Error(`Codex release manifest has invalid ${key} download URL`);
    }
    runtimes[key] = {
      ...spec,
      sha256: sha256FromDigest(`sha256:${runtime.sha256 || ""}`, spec.asset),
      ...(Number.isSafeInteger(runtime.size) && runtime.size > 0 && { size: runtime.size }),
      downloadUrl,
    };
  }
  return {
    schemaVersion: 1,
    source: CODEX_RELEASE_API,
    releaseTag: manifest.releaseTag,
    version,
    publishedAt: manifest.publishedAt || null,
    resolvedAt: manifest.resolvedAt || null,
    runtimes,
  };
}

module.exports = {
  CODEX_RELEASE_API,
  CODEX_RUNTIME_SPECS,
  codexReleaseManifestFromPayload,
  validateCodexReleaseManifest,
};
