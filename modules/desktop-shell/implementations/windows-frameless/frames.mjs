// GPUI 0.3.0 supplies a frame_waker API, but its Windows backend polls every
// display tick. Apply the narrow backend change to a private Cargo path.
// Neither the registry source nor any user-wide Cargo configuration changes.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(import.meta.url);
const patch = fileURLToPath(new URL("gpui-0.3.0.patch", import.meta.url));
const crate = "gpui_platform_windows";
const version = "0.3.0";
const checksum = "95287a8a84146797f782a341fabb59650cb433cb24c5b02711406c3a5b30b700";
const manifest = "main/native/Cargo.toml";

export async function prepareCargo({ base, options }) {
  const { cwd } = options;
  const diff = (await fs.readFile(patch, "utf8")).replaceAll("\r\n", "\n");
  const lock = await fs.readFile(path.join(cwd, "main/native/Cargo.lock"), "utf8");
  const entry = lock.split("[[package]]").find((block) => block.trimStart().startsWith(`name = "${crate}"`));
  if (!entry?.includes(`version = "${version}"`) || !entry.includes(`checksum = "${checksum}"`)) {
    throw new Error("Review the Windows frame scheduler patch for the new GPUI version");
  }
  const key = createHash("sha256").update(entry).update(diff).update(await fs.readFile(script)).digest("hex");
  const dest = path.join(base, crate + "-" + key.slice(0, 16));
  const complete = () => fs.readFile(path.join(dest, ".complete"), "utf8").then((data) => data === key, () => false);
  if (!await complete()) {
    const metadata = execFileSync("cargo", [
      "metadata", "--locked", "--manifest-path", manifest, "--format-version=1",
      "--filter-platform", "x86_64-pc-windows-msvc",
    ], { ...options, windowsHide: true, encoding: "utf8", maxBuffer: 32 * 1024 * 1024, stdio: ["ignore", "pipe", "inherit"] });
    const original = JSON.parse(metadata).packages.find((p) => p.name === crate && p.version === version && p.source?.startsWith("registry+"));
    if (!original) throw new Error("Missing locked Windows renderer");
    const source = path.dirname(original.manifest_path);
    await fs.mkdir(base, { recursive: true });
    const stage = await fs.mkdtemp(path.join(base, "frames-"));
    try {
      for (const file of ["Cargo.toml", "LICENSE-APACHE", "src"]) {
        await fs.cp(path.join(source, file), path.join(stage, file), { recursive: true });
      }
      const dir = path.relative(cwd, stage).replaceAll("\\", "/");
      execFileSync("git", ["-c", "core.autocrlf=false", "apply", "--no-index", "--directory=" + dir, "-"],
        { ...options, input: diff, windowsHide: true });
      await fs.writeFile(path.join(stage, ".complete"), key);
      try {
        await fs.rename(stage, dest);
      } catch (error) {
        if (!await complete()) throw error;
      }
    } finally {
      await fs.rm(stage, { recursive: true, force: true });
    }
  }
  return {
    args: ["--config", "paths=" + JSON.stringify([dest.replaceAll("\\", "/")])],
    inputs: [script, patch],
  };
}
