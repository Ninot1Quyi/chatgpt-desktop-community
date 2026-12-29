import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import { createReadStream } from "node:fs";
import path from "node:path";

export async function artifactInfo(root, name) {
  if (!/^[A-Za-z0-9_+.-]+$/.test(name) || name === "." || name === "..") {
    throw new Error("Invalid release asset name");
  }
  const sha512 = createHash("sha512");
  const sha256 = createHash("sha256");
  let size = 0;
  for await (const chunk of createReadStream(path.join(root, name))) {
    sha512.update(chunk);
    sha256.update(chunk);
    size += chunk.length;
  }
  if (!size) throw new Error("Empty package " + name);
  return { name, size, sha512: sha512.digest("base64"), sha256: sha256.digest("hex") };
}

// Keep the published feed readable by existing installations. The Rust
// updater additionally requires a native checksum file in the same release.
export function updateFeed(version, files, date) {
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) throw new Error("Invalid product version");
  if (!files.length) throw new Error("Missing update file");
  return [
    "version: " + version,
    "files:",
    ...files.flatMap((file) => [
      "  - url: " + file.name,
      "    sha512: " + file.sha512,
      "    size: " + file.size,
    ]),
    "path: " + files[0].name,
    "sha512: " + files[0].sha512,
    "releaseDate: '" + date.toISOString() + "'",
    "",
  ].join("\n");
}

export async function writeReleaseMetadata(output, version, plan) {
  const files = await Promise.all([plan.installer, plan.archive].map((name) => artifactInfo(output, name)));
  const updates = plan.updates.map((name) => files.find((file) => file.name === name));
  const feed = path.join(output, plan.feed);
  const checksum = path.join(output, plan.checksum);
  await fs.writeFile(checksum, files.map((file) => file.sha256 + "  " + file.name + "\n").join(""));
  await fs.writeFile(feed, updateFeed(version, updates, new Date()));
  return [checksum, feed];
}
