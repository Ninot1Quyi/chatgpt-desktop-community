import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function targetFromArguments(arguments_) {
  const value = arguments_.find((argument) => argument.startsWith("--target="));
  const target = value?.slice("--target=".length);
  if (!target?.startsWith("darwin-")) {
    throw new Error(
      "Usage: node scripts/verify-macos-release.mjs --target=darwin-universal",
    );
  }
  return target;
}

function run(command, arguments_) {
  const result = spawnSync(command, arguments_, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  const output = `${result.stdout || ""}${result.stderr || ""}`.trim();
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      `${command} ${arguments_.join(" ")} failed with status ${result.status}`
      + (output ? `:\n${output}` : ""),
    );
  }
  return output;
}

function exactlyOne(directory, predicate, description) {
  const matches = fs.readdirSync(directory)
    .filter(predicate)
    .map((entry) => path.join(directory, entry));
  if (matches.length !== 1) {
    throw new Error(
      `Expected exactly one ${description} in ${directory}, found ${matches.length}`,
    );
  }
  return matches[0];
}

export function verifyImage(dmg, applications, execute = run) {
  const mount = fs.mkdtempSync(path.join(os.tmpdir(), "community-image-"));
  let attached = false;
  try {
    execute("hdiutil", ["attach", "-readonly", "-nobrowse", "-noautoopen", "-mountpoint", mount, dmg]);
    attached = true;
    if (fs.readlinkSync(path.join(mount, "Applications")) !== "/Applications") {
      throw new Error("Unexpected Applications link in disk image");
    }
    for (const source of applications) {
      const app = path.join(mount, path.basename(source));
      if (!fs.lstatSync(app).isDirectory()) throw new Error("Missing application in disk image");
      execute("codesign", ["--verify", "--strict", "--all-architectures", app]);
      const executable = execute("plutil", [
        "-extract", "CFBundleExecutable", "raw", path.join(source, "Contents", "Info.plist"),
      ]);
      const program = path.join("Contents", "MacOS", executable);
      execute("cmp", [path.join(app, program), path.join(source, program)]);
    }
  } finally {
    if (attached) execute("hdiutil", ["detach", mount]);
    if (fs.existsSync(mount)) fs.rmdirSync(mount);
  }
}

function verifyApplication(appPath, universal) {
  if (universal) {
    const executable = run("plutil", [
      "-extract", "CFBundleExecutable", "raw", path.join(appPath, "Contents", "Info.plist"),
    ]);
    run("lipo", [path.join(appPath, "Contents", "MacOS", executable), "-verify_arch", "arm64", "x86_64"]);
  }
  run("codesign", ["--verify", "--deep", "--strict", "--all-architectures", appPath]);
  const signature = run("codesign", ["-dv", "--verbose=4", appPath]);
  if (!/^CodeDirectory .*flags=.*runtime/m.test(signature)) {
    throw new Error("Application signature does not enable hardened runtime");
  }
  if ((process.env.MACOS_SIGNING_MODE || "adhoc") === "adhoc") {
    if (!/^Signature=adhoc$/m.test(signature)) throw new Error("Expected an ad hoc signature");
    return;
  }
  if (!/^Authority=Developer ID Application:/m.test(signature)) {
    throw new Error("Application is not signed with Developer ID Application");
  }
  if (!/^TeamIdentifier=[A-Z0-9]+$/m.test(signature)) {
    throw new Error("Application signature has no Apple TeamIdentifier");
  }

  run("spctl", ["--assess", "--type", "execute", "--verbose=4", appPath]);
  run("xcrun", ["stapler", "validate", appPath]);
}

function verifyMacosRelease() {
  if (process.platform !== "darwin") {
    throw new Error("macOS release verification must run on macOS");
  }

  const target = targetFromArguments(process.argv.slice(2));
  const outputDirectory = path.join(repoRoot, "release", target);
  const appPath = exactlyOne(
    outputDirectory,
    (entry) => entry.endsWith(".app"),
    "packaged application",
  );

  verifyApplication(appPath, target === "darwin-universal");
  const tools = path.join(outputDirectory, "uninstaller");
  const helper = exactlyOne(tools, (entry) => entry.endsWith(".app"), "uninstaller");
  verifyApplication(helper, true);
  run("unzip", ["-tq", exactlyOne(tools, (entry) => entry.endsWith(".zip"), "uninstaller ZIP")]);

  if (fs.existsSync(path.join(appPath, "Contents", "Resources", "codex-runtime"))) {
    throw new Error("The application must not bundle Codex");
  }

  const dmg = exactlyOne(
    outputDirectory,
    (entry) => entry.endsWith(".dmg"),
    "DMG installer",
  );
  const zip = exactlyOne(
    outputDirectory,
    (entry) => entry.endsWith(".zip"),
    "ZIP update artifact",
  );
  run("hdiutil", ["verify", dmg]);
  run("codesign", ["--verify", "--strict", dmg]);
  verifyImage(dmg, [appPath, helper]);
  if (process.env.MACOS_SIGNING_MODE === "developer-id") run("xcrun", ["stapler", "validate", dmg]);
  run("unzip", ["-tq", zip]);
  exactlyOne(
    outputDirectory,
    (entry) => entry === "latest-mac.yml",
    "macOS update metadata",
  );

  console.log((process.env.MACOS_SIGNING_MODE || "adhoc") === "adhoc"
    ? "Verified ad hoc signatures, hardened runtime, uninstaller and macOS update artifacts."
    : "Verified Developer ID signatures, hardened runtime, notarization, uninstaller and macOS update artifacts.");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  verifyMacosRelease();
}
