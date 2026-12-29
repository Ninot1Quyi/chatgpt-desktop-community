import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { nsisCompiler } from "./compiler.mjs";

test("native install and removal preserve shortcuts to other programs", {
  skip: process.platform !== "win32",
}, async (t) => {
  const compiler = await nsisCompiler();
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "community-shortcuts-"));
  const output = path.join(folder, "check.exe");
  const probe = fileURLToPath(new URL("./verify-shortcuts.nsi", import.meta.url));
  try {
    try {
      execFileSync(compiler.path, ["/INPUTCHARSET", "UTF8", "/V2", "/DOUTPUT=" + output, probe], {
        env: { ...process.env, ...compiler.env },
        windowsHide: true,
      });
    } catch (error) {
      if (error.code === "ENOENT") return t.skip("NSIS unavailable");
      throw error;
    }
    try {
      execFileSync(output, ["/S"], { cwd: folder, windowsHide: true, timeout: 15000 });
    } catch (error) {
      throw new Error(`NSIS shortcut check failed at step ${error.status ?? error.code}`, { cause: error });
    }
  } finally {
    await fs.rm(folder, { force: true, recursive: true, maxRetries: 3 });
  }
});
