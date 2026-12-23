import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

function run(executable, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { stdio: "inherit", windowsHide: true });
    child.on("error", reject);
    child.on("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${path.basename(executable)} exited with code ${code}`));
    });
  });
}

async function buildUninstaller(outputDir, stagingRoot, version) {
  const toolsDir = path.join(outputDir, "uninstaller");
  const tool = path.join(toolsDir, "ChatGPT-Desktop-Community-Uninstall-win32-x64.exe");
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

async function createPortableArchive({ outputDir, version }) {
  const sourceDir = path.join(outputDir, "win-unpacked");
  const updateConfig = path.join(sourceDir, "resources", "app-update.yml");
  const archive = path.join(
    outputDir,
    `ChatGPT-Desktop-Community-${version}-win32-x64-portable.zip`,
  );
  await fs.access(sourceDir);
  await fs.access(updateConfig);

  const stagingRoot = await fs.mkdtemp(path.join(outputDir, ".portable-stage-"));
  const portableRoot = path.join(stagingRoot, "ChatGPT Desktop Community");
  const tar = path.join(
    process.env.SystemRoot || "C:\\Windows",
    "System32",
    "tar.exe",
  );
  try {
    const tool = await buildUninstaller(outputDir, stagingRoot, version);
    await fs.cp(sourceDir, portableRoot, { recursive: true });
    await fs.rm(path.join(portableRoot, "resources", "app-update.yml"));
    // Keep the helper outside the directory it moves to the Recycle Bin.
    const helper = "Uninstall ChatGPT Desktop Community Portable.exe";
    await fs.copyFile(tool, path.join(stagingRoot, helper));
    await fs.rm(archive, { force: true });
    await run(tar, [
      "-a",
      "-c",
      "-f",
      archive,
      "-C",
      stagingRoot,
      "ChatGPT Desktop Community",
      helper,
    ]);
    return [archive, tool];
  } finally {
    await fs.rm(stagingRoot, { recursive: true, force: true });
  }
}

export function createDistribution({ product, target, version = "0.0.0" }) {
  return {
    builderPlatform: "WINDOWS",
    builderTargets: ["nsis"],
    finalizeArtifacts: ({ outputDir }) => createPortableArchive({
      outputDir,
      version,
    }),
    config: {
      artifactName:
        `ChatGPT-Desktop-Community-Setup-\${version}-${target.id}.\${ext}`,
      win: {
        target: ["nsis"],
        icon: "assets/community-icon.ico",
      },
      nsis: {
        oneClick: true,
        perMachine: false,
        include: fileURLToPath(new URL("./shortcuts.nsh", import.meta.url)),
        shortcutName: product.productName,
      },
    },
  };
}
