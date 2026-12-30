const fs = require("node:fs");
const { createHash } = require("node:crypto");
const path = require("node:path");
const { pipeline } = require("node:stream/promises");

const MAX_BYTES = 1024 * 1024 * 1024;

function failure(code) {
  return Object.assign(new Error(code), { code });
}

async function checksum(file, algorithm) {
  const hash = createHash(algorithm);
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

// The digest identifies immutable bytes, including across release changes. A
// partial file is never extracted or executed until the entire digest matches.
async function downloadRuntime({ root, asset, fetchImpl, progress, idleMs = 60000 }) {
  const { downloadUrl } = asset;
  let { size } = asset;
  if (size != null && (!Number.isSafeInteger(size) || size <= 0 || size > MAX_BYTES)) throw failure("BAD_LENGTH");
  const algorithm = asset.sha512 ? "sha512" : "sha256";
  const digest = asset[algorithm];
  const pattern = asset.sha512 ? /^[0-9a-f]{128}$/ : /^[0-9a-f]{64}$/;
  if (typeof digest !== "string" || !pattern.test(digest)) throw new Error("Invalid runtime digest");
  const file = path.join(root, `download-${digest}.part`);
  const stat = await fs.promises.lstat(file).catch((err) => {
    if (err.code !== "ENOENT") throw err;
  });
  if (stat && (!stat.isFile() || stat.nlink !== 1)) throw failure("INVALID_CACHE");
  let offset = stat?.size || 0;
  // Kimi and Antigravity manifests can omit the size. Ask only on retry,
  // and still validate Content-Range and the digest of the whole file.
  if (offset && !size) {
    const head = await fetchImpl(downloadUrl, {
      method: "HEAD", signal: AbortSignal.timeout(10000), cache: "no-store",
    }).catch(() => null);
    const length = head?.ok && Number(head.headers.get("content-length"));
    if (Number.isSafeInteger(length) && length > 0 && length <= MAX_BYTES) size = length;
  }
  if (offset && (!size || offset > size)) {
    await fs.promises.unlink(file);
    offset = 0;
  }

  if (!size || offset < size) {
    const controller = new AbortController();
    // No wall-clock deadline. A slow but progressing transfer can finish.
    const timer = setTimeout(() => controller.abort(), idleMs);
    let lastUpdate = 0;
    try {
      progress({ step: "download", received: offset, total: size });
      const response = await fetchImpl(downloadUrl, {
        signal: controller.signal,
        headers: offset ? { Range: `bytes=${offset}-` } : {},
        cache: "no-store",
      });
      if (!response.ok || !response.body) throw failure(`HTTP_${response.status}`);
      if (response.status === 206) {
        const range = response.headers.get("content-range");
        if (!size || range !== `bytes ${offset}-${size - 1}/${size}`) {
          await response.body.cancel?.();
          throw failure("BAD_RANGE");
        }
      } else {
        // Some proxies ignore Range. A full 200 must replace the old prefix.
        offset = 0;
      }
      const total = size || Number(response.headers?.get("content-length")) || undefined;
      let received = offset;
      await pipeline(response.body, async function* (chunks) {
        for await (const chunk of chunks) {
          timer.refresh();
          received += chunk.length;
          if (received > MAX_BYTES || (total && received > total)) throw failure("BAD_LENGTH");
          if (Date.now() - lastUpdate >= 400) {
            progress({ step: "download", received, total });
            lastUpdate = Date.now();
          }
          yield chunk;
        }
      }, fs.createWriteStream(file, { flags: offset ? "a" : "w" }), { signal: controller.signal });
      if (total && received !== total) throw failure("INCOMPLETE");
    } catch (err) {
      if (controller.signal.aborted) throw failure("IDLE_TIMEOUT");
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  progress({ step: "verify" });
  if (await checksum(file, algorithm) !== digest) {
    await fs.promises.unlink(file);
    throw failure("DIGEST_MISMATCH");
  }
  return file;
}

module.exports = { downloadRuntime, checksum };
