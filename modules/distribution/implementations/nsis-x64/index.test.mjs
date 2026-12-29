import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { packageNative } from "./native.mjs";

test("portable archive ships a separate uninstaller and omits updater metadata", {
  skip: process.platform !== "win32",
}, async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "community-portable-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const outputDir = path.join(root, "release", "win32-x64");
  await fs.mkdir(outputDir, { recursive: true });
  const exe = path.join(outputDir, "chatgpt-desktop-community.exe");
  await fs.writeFile(exe, "sample");
  const [archive, installer, tool, checksum, feed] = await packageNative({
    output: outputDir, exe, product: { productName: "ChatGPT Desktop Community", appId: "test" },
    target: { id: "win32-x64" }, version: "9.8.7",
    run: async (command, args) => {
      if (command.toLowerCase().endsWith("makensis.exe")) {
        const destination = args.find((arg) => arg.startsWith("/DOUTPUT=")).slice(9);
        await fs.writeFile(destination, "fixture");
        return;
      }
      execFileSync(command, args, { windowsHide: true });
    },
  });
  assert.equal(path.basename(installer), "ChatGPT-Desktop-Community-Setup-9.8.7-win32-x64.exe");
  assert.ok((await fs.readFile(checksum, "utf8")).includes(path.basename(archive)));
  assert.ok((await fs.readFile(feed, "utf8")).includes("path: " + path.basename(installer)));
  const tar = path.join(process.env.SystemRoot, "System32", "tar.exe");
  const entries = execFileSync(tar, ["-tf", archive], { encoding: "utf8" })
    .replaceAll("\\", "/")
    .split(/\r?\n/)
    .filter(Boolean);

  assert.ok(entries.includes("ChatGPT Desktop Community/"));
  assert.ok(entries.includes("ChatGPT Desktop Community/chatgpt-desktop-community.exe"));
  assert.equal(entries.length, 3);
  const helper = "Uninstall ChatGPT Desktop Community Portable.exe";
  assert.ok(entries.includes(helper));
  const helperBytes = await fs.readFile(tool);
  assert.equal(helperBytes.toString("ascii", 0, 2), "MZ");
  const versions = execFileSync("powershell.exe", [
    "-NoProfile", "-NonInteractive", "-Command",
    "$v = [Diagnostics.FileVersionInfo]::GetVersionInfo($env:UNINSTALLER_PATH); $v.ProductVersion; $v.FileVersion",
  ], { encoding: "utf8", windowsHide: true, env: { ...process.env, UNINSTALLER_PATH: tool } });
  assert.deepEqual(versions.trim().split(/\r?\n/), ["9.8.7", "9.8.7"]);
  assert.ok(!entries.some((entry) => entry.endsWith(".cs")));
  assert.deepEqual(
    execFileSync(tar, ["-xOf", archive, helper]),
    helperBytes,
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
  await fs.mkdir(folder, { recursive: true });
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
  await fs.copyFile(probe, path.join(folder, "chatgpt-desktop-community.exe"));
  assert.equal(inspect(folder), "Y");
  const other = path.join(root, "other");
  await fs.rename(folder, other);
  await fs.symlink(other, folder, "junction");
  assert.equal(inspect(folder, other), "NN");
  await fs.unlink(folder);
  await fs.rename(other, folder);
  await fs.writeFile(path.join(folder, "Uninstall.exe"), "installed");
  assert.equal(inspect(folder), "N");
});
