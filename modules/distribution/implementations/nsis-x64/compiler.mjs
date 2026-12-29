import fs from "node:fs/promises";
import path from "node:path";

export async function nsisCompiler() {
  if (process.env.MAKENSIS_PATH) return { path: path.resolve(process.env.MAKENSIS_PATH) };
  const roots = [
    process.env.NSISDIR,
    ...[process.env["ProgramFiles(x86)"], process.env.ProgramFiles]
      .filter(Boolean).map((root) => path.join(root, "NSIS")),
    path.resolve(".cache/native/tools/nsis"),
  ].filter(Boolean);
  for (const root of roots) {
    for (const entry of ["Bin/makensis.exe", "makensis.exe"]) {
      const compiler = path.resolve(root, entry);
      if ((await fs.stat(compiler).catch(() => null))?.isFile()) {
        return { path: compiler, env: { NSISDIR: path.resolve(root) } };
      }
    }
  }
  return { path: "makensis.exe" };
}
