import fs from "node:fs/promises";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { writeReleaseMetadata } from "../../shared/artifacts.mjs";
import { withSigning } from "./signing.mjs";
import { macUninstaller, uninstallerArchiveName } from "./uninstaller.mjs";

export function releaseFiles({ product, version, target }) {
  const stem = `${product.productName.replaceAll(" ", "-")}-${version}-${target.id}`;
  const installer = stem + ".dmg";
  const archive = stem + ".zip";
  const uninstaller = uninstallerArchiveName(target.id);
  return { installer, archive, uninstaller, updates: [archive, installer], feed: "latest-mac.yml", checksum: stem + "-rust.sha256" };
}

export async function packageNative(options) {
  return withSigning(options.run, (sign) => buildPackages(options, sign));
}

async function buildPackages(options, sign) {
  const { output, exe, product, version, run } = options;
  const plan = releaseFiles(options);
  const image = path.join(output, plan.installer);
  const archive = path.join(output, plan.archive);
  const app = path.join(output, product.productName + ".app");
  const contents = path.join(app, "Contents");
  const program = path.join(contents, "MacOS", product.packageName);
  const resources = path.join(contents, "Resources");
  const info = {
    CFBundleIdentifier: product.appId,
    CFBundleDisplayName: product.productName,
    CFBundleName: product.productName,
    CFBundleExecutable: product.packageName,
    CFBundleIconFile: "AppIcon",
    CFBundlePackageType: "APPL",
    CFBundleShortVersionString: version,
    CFBundleVersion: version.split("-")[0],
    CommunityNativeHost: true,
    NSHighResolutionCapable: true,
    NSMicrophoneUsageDescription: "Use your microphone when you start a voice chat.",
    LSApplicationCategoryType: "public.app-category.developer-tools",
  };
  await fs.mkdir(path.dirname(program), { recursive: true });
  await fs.mkdir(resources, { recursive: true });
  await fs.copyFile(exe, program);
  await fs.chmod(program, 0o755);
  await fs.copyFile("assets/community-icon.icns", path.join(resources, "AppIcon.icns"));
  execFileSync("plutil", ["-convert", "xml1", "-o", path.join(contents, "Info.plist"), "--", "-"], {
    input: JSON.stringify(info),
  });
  await sign(app, fileURLToPath(new URL("./native.entitlements", import.meta.url)));
  await run("codesign", ["--verify", "--strict", app]);
  const uninstaller = macUninstaller(output, product.packageName, options.target.id);
  await uninstaller.build({ id: product.appId, version }, sign);
  await fs.rm(archive, { force: true });
  await run("ditto", ["-c", "-k", "--keepParent", app, archive]);
  const stage = await fs.mkdtemp(path.join(output, "image-"));
  try {
    await run("ditto", [app, path.join(stage, path.basename(app))]);
    await run("ditto", [uninstaller.app, path.join(stage, path.basename(uninstaller.app))]);
    await fs.symlink("/Applications", path.join(stage, "Applications"));
    await run("hdiutil", ["create", "-ov", "-srcfolder", stage, "-volname", product.productName, "-format", "UDZO", image]);
  } finally {
    await fs.rm(stage, { recursive: true, force: true });
  }
  await sign(image);
  return [app, archive, image, uninstaller.archive, ...await writeReleaseMetadata(output, version, plan)];
}
