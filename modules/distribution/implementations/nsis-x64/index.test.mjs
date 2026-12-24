import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createDistribution } from "./index.mjs";

test("portable archive ships a separate uninstaller and omits updater metadata", {
  skip: process.platform !== "win32",
}, async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "community-portable-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const outputDir = path.join(root, "release", "win32-x64");
  const unpacked = path.join(outputDir, "win-unpacked");
  await fs.mkdir(path.join(unpacked, "resources"), { recursive: true });
  await fs.writeFile(path.join(unpacked, "ChatGPT Desktop Community.exe"), "app");
  await fs.writeFile(path.join(unpacked, "resources", "app.asar"), "asar");
  await fs.writeFile(path.join(unpacked, "resources", "app-update.yml"), "provider: github");

  const distribution = createDistribution({
    product: { productName: "ChatGPT Desktop Community" },
    target: { id: "win32-x64" },
    version: "9.8.7",
  });
  const [archive, tool] = await distribution.finalizeArtifacts({ outputDir });
  const tar = path.join(process.env.SystemRoot, "System32", "tar.exe");
  const entries = execFileSync(tar, ["-tf", archive], { encoding: "utf8" })
    .replaceAll("\\", "/")
    .split(/\r?\n/)
    .filter(Boolean);

  assert.ok(entries.includes("ChatGPT Desktop Community/"));
  assert.ok(entries.includes("ChatGPT Desktop Community/resources/app.asar"));
  const helper = "Uninstall ChatGPT Desktop Community Portable.exe";
  assert.ok(entries.includes(helper));
  const exe = await fs.readFile(tool);
  assert.equal(exe.toString("ascii", 0, 2), "MZ");
  const versions = execFileSync("powershell.exe", [
    "-NoProfile", "-NonInteractive", "-Command",
    "$v = [Diagnostics.FileVersionInfo]::GetVersionInfo($env:UNINSTALLER_PATH); $v.ProductVersion; $v.FileVersion",
  ], { encoding: "utf8", windowsHide: true, env: { ...process.env, UNINSTALLER_PATH: tool } });
  assert.deepEqual(versions.trim().split(/\r?\n/), ["9.8.7", "9.8.7"]);
  assert.ok(!entries.some((entry) => entry.endsWith(".cs")));
  assert.deepEqual(
    execFileSync(tar, ["-xOf", archive, helper]),
    exe,
  );
  assert.ok(!entries.some((entry) => entry.endsWith("/app-update.yml")));
});

test("portable removal rejects unrelated folders, junctions and installed copies", {
  skip: process.platform !== "win32",
}, async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "community-removal-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const name = "ChatGPT Desktop Community";
  const folder = path.join(root, name);
  const resources = path.join(folder, "resources");
  await fs.mkdir(path.join(resources, "codex-runtime"), { recursive: true });
  await fs.writeFile(path.join(resources, "app.asar"), "fixture");
  await fs.writeFile(path.join(resources, "codex-runtime", "runtime-manifest.json"), "{}");
  const check = path.join(root, "Check.cs");
  const probe = path.join(root, "Check.exe");
  await fs.writeFile(check, `
    [assembly: System.Reflection.AssemblyProduct("${name}")]
    class Check {
      static void Main(string[] paths) {
        foreach (var folder in paths) System.Console.Write(Uninstall.IsPortable(folder) ? "Y" : "N");
      }
    }
  `);
  const csc = path.join(process.env.SystemRoot, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe");
  execFileSync(csc, [
    "/nologo", "/main:Check", "/codepage:65001", "/reference:Microsoft.VisualBasic.dll",
    `/out:${probe}`, fileURLToPath(new URL("./Uninstall.cs", import.meta.url)), check,
  ]);
  const inspect = (...folders) => execFileSync(probe, folders, { encoding: "utf8" });
  assert.equal(inspect(folder), "N");
  await fs.copyFile(probe, path.join(folder, name + ".exe"));
  assert.equal(inspect(folder), "Y");
  await fs.unlink(path.join(resources, "codex-runtime", "runtime-manifest.json"));
  assert.equal(inspect(folder), "N");
  await fs.writeFile(path.join(resources, "community-providers.json"), "{}");
  assert.equal(inspect(folder), "Y");
  const other = path.join(root, "other");
  await fs.rename(folder, other);
  await fs.symlink(other, folder, "junction");
  assert.equal(inspect(folder, other), "NN");
  await fs.unlink(folder);
  await fs.rename(other, folder);
  await fs.writeFile(path.join(resources, "app-update.yml"), "provider: github");
  assert.equal(inspect(folder), "N");
});
