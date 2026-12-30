import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import { nativeCargo, nativeDistribution } from "../build/targets.mjs";

function run(command, args, options) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: "inherit", windowsHide: true, ...options });
    child.on("error", reject);
    child.on("exit", (code, signal) => {
      if (code !== 0) reject(new Error(`${command} exited with ${signal || code}`));
      else resolve();
    });
  });
}

async function readSelection(repoRoot, binary, target) {
  // Cargo's dep-info identifies the exact OUT_DIR used by this binary even
  // when several target triples and build-script versions exist side by side.
  const depInfo = await fs.readFile(binary.replace(/\.exe$/, "") + ".d", "utf8");
  const first = depInfo.split(/\r?\n/, 1)[0];
  const files = first.slice(first.indexOf(": ") + 2).split(/(?<!\\) /).map((item) => item.replaceAll("\\ ", " "));
  const generated = files.find((item) => path.basename(item) === "modules.rs");
  if (!generated) throw new Error("Cargo did not record native module dependencies");
  const selection = JSON.parse(await fs.readFile(path.join(path.dirname(generated), "selection.json"), "utf8"));
  if (selection.target !== target.id) throw new Error("Wrong target for native assets");
  const relative = (p) => path.relative(repoRoot, path.resolve(p)).replaceAll("\\", "/");
  const rust = files.map(relative).filter((p) => p.endsWith(".rs") && /^(?:modules|main)\//.test(p));
  return {
    main: [...new Set([...rust, ...selection.modules.map(relative)])].sort(),
    renderer: [...new Set(selection.inputs.map(relative))].sort(),
    runtimeInputs: selection.runtimeInputs.map(relative).sort(),
  };
}

export async function runNative({ action, target, repoRoot, product, version, staged }) {
  const debug = action === "dev";
  const base = path.join(repoRoot, ".cache", "native");
  const env = {
    ...process.env,
    CHATGPT_DESKTOP_TARGET: target.id,
    CARGO_TARGET_DIR: base,
    CARGO_BUILD_JOBS: process.env.CARGO_BUILD_JOBS || "5",
    RUSTUP_TOOLCHAIN: process.env.RUSTUP_TOOLCHAIN || "1.101.0",
  };
  const options = { cwd: repoRoot, env };
  const visual = debug && !!env.COMMUNITY_VISUAL;
  if (debug) {
    // Building a visual test must not overwrite a running development window on Windows.
    env.CARGO_BUILD_BUILD_DIR = base;
    env.CARGO_TARGET_DIR = path.join(base, visual ? "visual-build" : "development");
  }
  const cargo = nativeCargo(target);
  const additions = cargo
    ? await (await import(pathToFileURL(cargo))).prepareCargo({ base, options })
    : { args: [], inputs: [] };
  if (action === "test" || action === "clippy") {
    const args = [action, "--locked", "--manifest-path", "main/native/Cargo.toml", ...additions.args];
    if (action === "clippy") args.push("--all-targets", "--features", "visual-tests", "--", "-D", "warnings");
    else args.push("--", "--test-threads=3");
    return run("cargo", args, options);
  }
  const file = product.packageName + (target.platform === "win32" ? ".exe" : "");
  const archs = target.arch === "universal" ? ["arm64", "x64"] : [target.arch];
  const binaries = [];
  const selections = [];
  for (const arch of archs) {
    const host = (target.platform === process.platform && arch === process.arch);
    const triple = target.runtimeTarget.startsWith("darwin")
      ? (arch === "arm64" ? "aarch64-apple-darwin" : "x86_64-apple-darwin")
      : "x86_64-pc-windows-msvc";
    const args = ["build", "--locked", "--manifest-path", "main/native/Cargo.toml", ...additions.args];
    if (visual) {
      if (!env.COMMUNITY_BACKGROUND || !["gallery", "archive", "lighting", "lighting-dark", "markdown", "activity", "chrome", "updates", "updates-dark", "handoff", "cli", "cli-dark"].includes(env.COMMUNITY_FIXTURE)) {
        throw new Error("Native visual checks require an isolated background fixture");
      }
      args.push("--features", "visual-tests");
    }
    if (!debug) args.push("--release");
    if (!host) args.push("--target", triple);
    await run("cargo", args, options);
    const binary = path.join(env.CARGO_TARGET_DIR, host ? "" : triple, debug ? "debug" : "release", file);
    binaries.push(binary);
    const selection = await readSelection(repoRoot, binary, target);
    selection.main.push(...additions.inputs.map((entry) => path.relative(repoRoot, entry).replaceAll("\\", "/")));
    selections.push(selection);
  }
  // Allow rebuilding a portable app without replacing the executable in use.
  const output = path.join(repoRoot, "release", target.id, staged ? "staged" : "");
  const exe = path.join(output, "app", file);
  if (!debug) {
    await fs.mkdir(path.dirname(exe), { recursive: true });
    const temporary = exe + "." + process.pid + ".tmp";
    try {
      if (binaries.length > 1) await run("lipo", ["-create", ...binaries, "-output", temporary], options);
      else await fs.copyFile(binaries[0], temporary);
      const existing = await fs.readFile(exe).catch((e) => {
        if (e.code !== "ENOENT") throw e;
        return null;
      });
      if (!existing || !existing.equals(await fs.readFile(temporary))) {
        await fs.rename(temporary, exe).catch((e) => {
          if (e.code === "EPERM" || e.code === "EBUSY") {
            throw new Error("The portable executable is open. Close it or use --staged to build alongside it.", { cause: e });
          }
          throw e;
        });
      }
    } finally {
      await fs.rm(temporary, { force: true });
    }
    console.log(path.relative(repoRoot, exe));
  }
  const binary = debug ? binaries[0] : exe;
  const meta = path.join(repoRoot, ".build-meta", target.id);
  await fs.mkdir(meta, { recursive: true });
  const binariesHash = createHash("sha256").update(await fs.readFile(binary)).digest("hex");
  const selected = selections[0];
  for (const entry of selections.slice(1)) {
    if (JSON.stringify(entry) !== JSON.stringify(selected)) {
      throw new Error("Universal binary architecture slices select different modules");
    }
  }
  const profile = debug ? "dev" : staged ? "staged" : "release";
  await fs.writeFile(path.join(meta, profile + ".json"), JSON.stringify({
    target: target.id, selectedImplementations: target.modules, ...selected, archs, version,
    profile, host: "rust", appId: product.appId,
    binary: path.relative(repoRoot, binary), sha256: binariesHash,
  }, null, 2) + "\n");
  await run(process.execPath, ["_analysis/bundle-selection-check.mjs", "--target=" + target.id, "--profile=" + profile], options);
  if (action === "start" || debug) await run(binary, [], options);
  if (action === "package") {
    const { packageNative } = await import(pathToFileURL(nativeDistribution(target)));
    const artifacts = await packageNative({
      output, exe, product, version, target,
      run: (name, args, extraEnv) => run(name, args, { ...options, env: { ...env, ...extraEnv } }),
    });
    for (const artifact of artifacts) {
      const info = await fs.stat(artifact);
      if (!info.size && !info.isDirectory()) throw new Error("Empty package " + artifact);
      console.log(path.relative(repoRoot, artifact));
    }
  }
}
