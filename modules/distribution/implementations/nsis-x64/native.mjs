import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { writeReleaseMetadata } from "../../shared/artifacts.mjs";
import { nsisCompiler } from "./compiler.mjs";

const uninstaller = "ChatGPT-Desktop-Community-Uninstall-win32-x64.exe";

export function releaseFiles({ product, version, target }) {
  const base = product.productName.replaceAll(" ", "-");
  const installer = `${base}-Setup-${version}-${target.id}.exe`;
  return {
    installer,
    uninstaller,
    archive: `${base}-${version}-${target.id}-portable.zip`,
    checksum: `${base}-${version}-${target.id}-rust.sha256`,
    updates: [installer],
    feed: "latest.yml",
  };
}

async function buildUninstaller(outputDir, stagingRoot, version, run) {
  const toolsDir = path.join(outputDir, "uninstaller");
  const tool = path.join(toolsDir, uninstaller);
  await fs.mkdir(toolsDir, { recursive: true });
  const versionFile = path.join(stagingRoot, "Version.cs");
  const numericVersion = JSON.stringify(version.split(/[-+]/, 1)[0]);
  await fs.writeFile(versionFile, [
    "using System.Reflection;",
    `[assembly: AssemblyVersion(${numericVersion})]`,
    `[assembly: AssemblyFileVersion(${numericVersion})]`,
    `[assembly: AssemblyInformationalVersion(${JSON.stringify(version)})]`,
  ].join("\n"));
  const compiler = path.join(process.env.SystemRoot, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe");
  await run(compiler, [
    "/nologo", "/target:winexe", "/platform:x64", "/optimize+", "/codepage:65001",
    "/reference:Microsoft.VisualBasic.dll", `/out:${tool}`,
    `/win32icon:${path.resolve("assets/community-icon.ico")}`,
    fileURLToPath(new URL("./Uninstall.cs", import.meta.url)),
    versionFile,
  ]);
  return tool;
}

async function portableArchive({ output, exe, product, version, run }, archive) {
  const stage = await fs.mkdtemp(path.join(output, ".portable-"));
  try {
    const tool = await buildUninstaller(output, stage, version, run);
    const folder = path.join(stage, product.productName);
    await fs.mkdir(folder);
    await fs.copyFile(exe, path.join(folder, path.basename(exe)));
    const helper = "Uninstall " + product.productName + " Portable.exe";
    await fs.copyFile(tool, path.join(stage, helper));
    const tar = path.join(process.env.SystemRoot, "System32", "tar.exe");
    await run(tar, ["-a", "-cf", archive, "-C", stage, product.productName, helper]);
    return tool;
  } finally {
    await fs.rm(stage, { recursive: true, force: true });
  }
}

export async function packageNative(options) {
  const { output, exe, product, version, run } = options;
  const plan = releaseFiles(options);
  const archive = path.join(output, plan.archive);
  const installer = path.join(output, plan.installer);
  const compiler = await nsisCompiler();
  const build = fileURLToPath(new URL("./native.nsi", import.meta.url));
  const numeric = version.split("-")[0].split(".").slice(0, 3).join(".") + ".0";
  await run(compiler.path, [
    "/INPUTCHARSET", "UTF8", "/V2",
    "/DPRODUCT_NAME=" + product.productName,
    "/DPRODUCT_ID=" + product.appId,
    "/DAPP_EXE=" + path.basename(exe),
    "/DVERSION=" + version,
    "/DNUMERIC_VERSION=" + numeric,
    "/DICON_FILE=" + path.resolve("assets/community-icon.ico"),
    "/DSOURCE=" + exe, "/DOUTPUT=" + installer, build,
  ], compiler.env).catch((error) => {
    if (error.code === "ENOENT") throw new Error("Install NSIS 3 or set MAKENSIS_PATH to makensis.exe");
    throw error;
  });

  const tool = await portableArchive(options, archive);
  return [archive, installer, tool, ...await writeReleaseMetadata(output, version, plan)];
}
