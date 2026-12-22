import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const source = fileURLToPath(new URL("./Uninstall.m", import.meta.url));
const name = "Uninstall ChatGPT Desktop Community";

export function macUninstaller(target) {
  const directory = path.resolve("release", target.id, "uninstaller");
  const app = path.join(directory, name + ".app");
  const archive = path.join(directory, `ChatGPT-Desktop-Community-Uninstall-${target.id}.zip`);
  const executable = path.join(app, "Contents", "MacOS", "Uninstall");

  async function afterSign({ packager, arch }) {
    // The helper is a separate app. It must use the same signing identity and
    // notarization policy as the client without signing the client's CLI twice.
    const resources = path.join(app, "Contents", "Resources");
    await fs.mkdir(resources, { recursive: true });
    await fs.mkdir(path.dirname(executable), { recursive: true });
    await fs.copyFile("assets/community-icon.icns", path.join(resources, "AppIcon.icns"));
    const info = {
      CFBundleIdentifier: `${packager.appInfo.id}.uninstall`,
      CFBundleName: name,
      CFBundleExecutable: "Uninstall",
      CFBundleIconFile: "AppIcon",
      CFBundlePackageType: "APPL",
      CFBundleShortVersionString: packager.appInfo.version,
      CFBundleVersion: packager.appInfo.version,
      NSHighResolutionCapable: true,
    };
    execFileSync("plutil", [
      "-convert", "xml1", "-o", path.join(app, "Contents", "Info.plist"), "--", "-",
    ], { input: JSON.stringify(info) });
    execFileSync("xcrun", [
      "clang", "-fobjc-arc", "-Os", "-framework", "AppKit", "-mmacosx-version-min=11.0",
      "-arch", "arm64", "-arch", "x86_64", source, "-o", executable,
    ], { stdio: "inherit" });
    const signed = await packager.sign(app, null, {
      ...packager.platformSpecificBuildOptions,
      binaries: [],
      preAutoEntitlements: false,
    }, arch);
    if (!signed) throw new Error("Failed to sign the Mac uninstaller");
    execFileSync("codesign", ["--verify", "--strict", app]);
    execFileSync("lipo", [executable, "-verify_arch", "arm64", "x86_64"]);
    await fs.rm(archive, { force: true });
    execFileSync("ditto", ["-c", "-k", "--keepParent", app, archive]);
  }

  return { app, archive, afterSign };
}
