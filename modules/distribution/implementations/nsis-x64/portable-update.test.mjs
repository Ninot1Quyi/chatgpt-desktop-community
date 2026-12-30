import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { nsisCompiler } from "./compiler.mjs";

test("a portable update waits for the owner, restarts the same copy and never registers it", {
  skip: process.platform !== "win32",
}, async (t) => {
  const compiler = await nsisCompiler();
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "community-portable-upgrade-"));
  t.after(() => fs.rm(base, { recursive: true, force: true, maxRetries: 5 }));
  const folder = path.join(base, "用户 portable copy");
  await fs.mkdir(folder);
  const target = path.join(folder, "fixture.exe");
  const payload = path.join(base, "payload.exe");
  const installer = path.join(base, "setup.exe");
  const probe = path.join(base, "Probe.cs");
  const csc = path.join(process.env.SystemRoot, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe");
  await fs.writeFile(probe, [
    "using System; using System.IO;",
    "class Probe { static void Main(string[] args) {",
    '  File.WriteAllText(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "started.txt"), "new " + string.Join(" ", args));',
    "} }",
  ].join("\n"));
  execFileSync(csc, ["/nologo", "/target:winexe", "/out:" + payload, probe], { windowsHide: true });
  const dir = fileURLToPath(new URL("./", import.meta.url));
  // Fail the fixture before any uninstaller, registry or shortcut operations,
  // even if a regression takes the regular installation branch.
  const source = await fs.readFile(path.join(dir, "native.nsi"), "utf8");
  const script = path.join(base, "fixture.nsi");
  const guarded = source
    .replace(/^InstallDir .+$/m, 'InstallDir "' + path.join(base, "unexpected") + '"')
    .replace("    WriteUninstaller ", "    SetErrorLevel 80\n    Abort\n    WriteUninstaller ");
  assert.ok(guarded.includes("SetErrorLevel 80") && guarded.includes(path.join(base, "unexpected")));
  await fs.writeFile(script, guarded);
  await fs.copyFile(path.join(dir, "shortcuts.nsh"), path.join(base, "shortcuts.nsh"));
  function compile() {
    execFileSync(compiler.path, [
      "/INPUTCHARSET", "UTF8", "/V2", "/DPRODUCT_NAME=Fixture", "/DPRODUCT_ID=fixture",
      "/DAPP_EXE=fixture.exe", "/DVERSION=1.2.3", "/DNUMERIC_VERSION=1.2.3.0",
      "/DICON_FILE=" + path.resolve("assets/community-icon.ico"),
      "/DSOURCE=" + payload, "/DOUTPUT=" + installer, script,
    ], { windowsHide: true, env: { ...process.env, ...compiler.env } });
  }
  try {
    compile();
  } catch (error) {
    if (error.code === "ENOENT") return t.skip("NSIS unavailable");
    throw error;
  }
  const options = {
    cwd: base, windowsHide: true, timeout: 20000,
    env: { ...process.env, COMMUNITY_PORTABLE_ROOT: folder },
  };
  const args = ["/S", "/UPDATE", "/PORTABLE"];
  assert.throws(() => execFileSync(installer, args, options), { status: 2 });
  await fs.writeFile(target, "old");
  assert.throws(() => execFileSync(installer, ["/S", "/PORTABLE"], options), { status: 2 });
  for (const other of ["community-new.exe", "community-previous.exe", "notes.txt"]) {
    await fs.writeFile(path.join(folder, other), "user data");
  }
  const owner = spawn(process.execPath, ["-e", "setTimeout(() => {}, 1300)"], { windowsHide: true });
  const started = Date.now();
  execFileSync(installer, ["/S", "/UPDATE", "/WAITPID=" + owner.pid, "/PORTABLE"], options);
  assert.ok(Date.now() - started >= 1000, "Installer did not wait for the owner");
  const marker = path.join(folder, "started.txt");
  for (let i = 0; i < 50 && !await fs.stat(marker).catch(() => false); i++) await wait(100);
  assert.equal(await fs.readFile(marker, "utf8"), "new --after-update");
  assert.deepEqual(await fs.readFile(target), await fs.readFile(payload));
  execFileSync(installer, args, options);
  assert.equal(await fs.readFile(target + ".before-1.2.3.bak", "utf8"), "old");
  assert.deepEqual(await fs.readFile(target + ".before-1.2.3.1.bak"), await fs.readFile(payload));

  // Simulate Windows refusing to start the new executable. The installer
  // must restore the old program and restart it without an update argument.
  const refused = guarded.replace(/^ +Exec .+--after-update'$/m, "      SetErrors");
  assert.notEqual(refused, guarded);
  await fs.writeFile(script, refused);
  compile();
  await fs.unlink(marker);
  assert.throws(() => execFileSync(installer, args, options), { status: 2 });
  for (let i = 0; i < 50 && !await fs.stat(marker).catch(() => false); i++) await wait(100);
  assert.equal(await fs.readFile(marker, "utf8"), "new ");
  assert.deepEqual(await fs.readFile(target), await fs.readFile(payload));
  for (const other of ["community-new.exe", "community-previous.exe", "notes.txt"]) {
    assert.equal(await fs.readFile(path.join(folder, other), "utf8"), "user data");
  }
  await assert.rejects(fs.stat(path.join(folder, "Uninstall.exe")), { code: "ENOENT" });
  assert.equal((await fs.readdir(folder)).some((name) => name.endsWith(".tmp")), false);
});
