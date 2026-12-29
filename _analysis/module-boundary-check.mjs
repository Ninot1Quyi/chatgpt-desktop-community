import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  TARGETS,
  nativeAliases,
  nativeDistribution,
  mainAliases,
  rendererAliases,
} from "../build/targets.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const errors = [];
const sourceExtensions = new Set([".js", ".cjs", ".mjs", ".rs"]);

function walk(directory) {
  if (!fs.existsSync(directory)) return [];
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const target = path.join(directory, entry.name);
    return entry.isDirectory() ? walk(target) : [target];
  });
}

function relative(file) {
  return path.relative(repoRoot, file).replaceAll("\\", "/");
}

const sharedSource = [
  ...walk(path.join(repoRoot, "main")),
  ...walk(path.join(repoRoot, "renderer", "src")),
  ...walk(path.join(repoRoot, "modules")),
].filter((file) => (
  sourceExtensions.has(path.extname(file)) &&
  !relative(file).includes("/implementations/")
));

const bannedSharedPatterns = [
  [/\bprocess\.platform\b/, "process.platform"],
  [/\bnavigator\.platform\b/, "navigator.platform"],
  [/\bappInfo\.platform\b/, "appInfo.platform"],
  [/\bisWin\b/, "isWin"],
  [/\bisMac\b/, "isMac"],
  [/\bcfg!?\((?:target_os|windows|unix)\b/, "host-specific Rust conditional"],
  [/\bstd::os::(?:windows|unix)\b/, "host-specific system API"],
];

for (const file of sharedSource) {
  const text = fs.readFileSync(file, "utf8");
  for (const [pattern, label] of bannedSharedPatterns) {
    if (pattern.test(text)) errors.push(`${relative(file)} contains ${label}`);
  }
  if (/from\s+["'][^"']*\/implementations\//.test(text) ||
      /require\(["'][^"']*\/implementations\//.test(text)) {
    errors.push(`${relative(file)} imports another implementation directory`);
  }
}

const sourceRoots = ["main", "modules", "renderer/src", "scripts", "build"];
for (const file of sourceRoots.flatMap((dir) => walk(path.join(repoRoot, dir)))) {
  if (file.endsWith(".jsx")) errors.push(relative(file) + ": unsupported desktop component");
  if (!sourceExtensions.has(path.extname(file)) || file.includes(".test.")) continue;
  const text = fs.readFileSync(file, "utf8");
  if (/(?:from\s+|require\(|import\()["'](?:electron(?:-builder|-updater)?|vite|react(?:-dom)?|app-builder-lib)(?:\/|["'])/.test(text)) {
    errors.push(relative(file) + ": dependency on a retired host");
  }
  if (relative(file).startsWith("main/") && /(?:require\(|from\s+)["']\.\.\/.*?modules\//.test(text)) {
    errors.push(relative(file) + ": bypasses a module public entry");
  }
}
const lock = JSON.parse(fs.readFileSync(path.join(repoRoot, "package-lock.json"), "utf8"));
for (const name of Object.keys(lock.packages)) {
  if (/node_modules\/(?:electron(?:-builder|-updater)?|react(?:-dom)?|vite|app-builder-lib)$/.test(name)) {
    errors.push("Retired desktop dependency: " + name);
  }
}

const requiredModules = [
  "agent-runtimes",
  "conversations",
  "desktop-shell",
  "diagnostics",
  "distribution",
  "preferences",
  "projects-navigation",
  "runtime-locator",
  "settings",
  "shortcuts",
  "terminal",
  "updater",
  "workspace-panels",
];
for (const moduleName of requiredModules) {
  if (!fs.existsSync(path.join(repoRoot, "modules", moduleName))) {
    errors.push(`missing module directory: modules/${moduleName}`);
  }
}

for (const target of Object.values(TARGETS)) {
  for (const entry of Object.values(rendererAliases(target))) {
    if (!fs.existsSync(entry)) errors.push(`${target.id}: missing ${entry}`);
  }
  for (const entry of Object.values(mainAliases(target))) {
    if (!fs.existsSync(entry)) errors.push(`${target.id}: missing ${entry}`);
  }
  for (const entry of Object.values(nativeAliases(target))) {
    if (!fs.existsSync(entry)) errors.push(`${target.id}: missing ${entry}`);
  }
  const distribution = nativeDistribution(target);
  if (!fs.existsSync(distribution)) {
    errors.push(`${target.id}: missing distribution implementation`);
  }
}

const linuxArtifacts = walk(path.join(repoRoot, "modules"))
  .map(relative)
  .filter((file) => /(^|\/)linux([./-]|$)/i.test(file));
for (const file of linuxArtifacts) errors.push(`unexpected Linux placeholder: ${file}`);

const userVisibleNoma = [
  ...sharedSource,
  ...walk(path.join(repoRoot, "modules"))
    .filter((file) => sourceExtensions.has(path.extname(file))),
].filter((file, index, all) => all.indexOf(file) === index)
  .filter((file) => {
    const allowed = relative(file);
    return allowed !== "modules/preferences/native/mod.rs" &&
      allowed !== "modules/preferences/renderer/state.js" &&
      !/^modules\/preferences\/main\/.*\.test\.cjs$/.test(allowed) &&
      !/^modules\/desktop-shell\/implementations\/[^/]+\/main\.cjs$/.test(allowed);
  })
  .filter((file) => /\bNoma\b|\bnoma\./.test(fs.readFileSync(file, "utf8")));
for (const file of userVisibleNoma) {
  errors.push(`${relative(file)} contains legacy Noma identity outside migration code`);
}

if (fs.existsSync(path.join(repoRoot, "platforms"))) {
  errors.push("top-level platforms directory is forbidden");
}

if (errors.length) {
  throw new Error(`Module boundary check failed:\n${errors.join("\n")}`);
}

console.log("Module boundaries verified");
