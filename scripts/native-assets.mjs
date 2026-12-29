import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { collectLighting } from "../modules/desktop-shell/native/light-assets.mjs";
import { PRODUCT, mainAliases, nativeAliases, nativeDistribution, rendererAliases, readTargetArg, resolveTarget } from "../build/targets.mjs";

const target = resolveTarget(readTargetArg(process.argv));
const out = process.argv[3];
const aliases = nativeAliases(target);
const renderer = rendererAliases(target);
const inputs = new Set(["build/targets.mjs", "scripts/native-assets.mjs", "package.json"]);
const runtimeInputs = new Set();
const save = (name, content) => fs.writeFileSync(path.join(out, name), content);
const metadata = JSON.parse(fs.readFileSync("package.json", "utf8"));
collectLighting(inputs, save);
const releaseTarget = resolveTarget(target.updateTarget);
const distribution = nativeDistribution(releaseTarget);
inputs.add(distribution);
const { releaseFiles } = await import(pathToFileURL(distribution));
const updates = releaseFiles({ product: PRODUCT, target: releaseTarget, version: "__VERSION__" });
console.log("cargo:rustc-env=UPDATE_INSTALLER=" + updates.installer);
console.log("cargo:rustc-env=UPDATE_CHECKSUM=" + updates.checksum);
const profileModule = mainAliases(target)["@modules/agent-runtimes/web-profile"];
const releaseModule = mainAliases(target)["@modules/agent-runtimes/codex-release"];
const releases = (await import(pathToFileURL(releaseModule).href)).default;
inputs.add(path.relative(process.cwd(), releaseModule).replaceAll("\\", "/"));
console.log(`cargo:rustc-env=CODEX_RELEASE_API=${releases.CODEX_RELEASE_API}`);
save("codex-release.js", `(() => {
  const module = { exports: {} };
  ${fs.readFileSync(releaseModule, "utf8")}
  return raw => JSON.stringify(module.exports.codexReleaseManifestFromPayload(JSON.parse(raw)));
})()`);
const profile = (await import(pathToFileURL(profileModule).href)).default;
inputs.add(path.relative(process.cwd(), profileModule).replaceAll("\\", "/"));
save("profile.js", profile.PROFILE_EVALUATION_SCRIPT);
console.log(`cargo:rustc-env=KIMI_WEB_ORIGIN=${profile.KIMI_WEB_ORIGIN}`);

save("modules.rs", Object.entries(aliases).map(([name, file]) =>
  `#[path = ${JSON.stringify(file.replaceAll("\\", "/"))}] mod ${name};`).join("\n"));
console.log(`cargo:rustc-env=PRODUCT_VERSION=${metadata.version}`);
console.log(`cargo:rustc-env=PRODUCT_NAME=${PRODUCT.productName}`);
console.log(`cargo:rustc-env=PRODUCT_ID=${PRODUCT.appId}`);

async function bundle(name, entry, platform, alias) {
  const result = await build({
    entryPoints: [entry], bundle: true, format: "iife", platform,
    plugins: [{
      name: "native-aliases",
      setup(build) {
        if (name === "providers.js") {
          build.onResolve({ filter: /^(?:node:(?:child_process|crypto|events|fs(?:\/promises)?|os|path|readline|sqlite|stream\/promises|util)|extract-zip)$/ },
            ({ path: id }) => ({ path: id, namespace: "provider-io" }));
          build.onLoad({ filter: /.*/, namespace: "provider-io" }, ({ path: id }) => ({
            contents: 'module.exports = require("@modules/agent-runtimes/native-io").modules[' + JSON.stringify(id) + '];',
            loader: "js",
          }));
        }
        build.onResolve({ filter: /^(?:@modules\/|@app\/)/ }, ({ path: id }) => {
          const file = alias[id] || (id.startsWith("@app/") && path.resolve(alias["@app"], id.slice(5)));
          if (!file) throw new Error("Unknown native alias " + id);
          return { path: file };
        });
      },
    }],
    target: "es2022", minify: true, metafile: true, write: false,
    define: { "process.env.NODE_ENV": '"production"' },
  });
  save(name, result.outputFiles[0].contents);
  for (const file of Object.keys(result.metafile.inputs)) {
    if (file.startsWith("provider-io:")) continue;
    inputs.add(file);
    runtimeInputs.add(file);
  }
}

await bundle("logic.js", "main/native/logic/index.mjs", "neutral", renderer);
await bundle("providers.js", "main/native/logic/providers.cjs", "neutral", mainAliases(target));

async function dataFile(file) {
  inputs.add(file);
  return import(pathToFileURL(path.resolve(file)));
}
const { ZH_CN: shared } = await dataFile("renderer/src/lib/i18n.mjs");
const { nativeChinese } = await dataFile("main/native/logic/zh.mjs");
const ZH_CN = { ...nativeChinese, ...shared };
const { ACCENTS, BACKGROUNDS, FOREGROUNDS, UI_FONTS, CODE_FONTS } = await dataFile("renderer/src/lib/appearance.js");
const { COMMANDS } = await dataFile(renderer["@modules/shortcuts"]);
const { interactiveCommand, shellLabel, oneShotCommand, shellTitleCommand } = await dataFile(renderer["@modules/terminal"]);
const { revealInFileManager } = await dataFile(renderer["@modules/host-copy"]);
const fileMap = await dataFile(renderer["@modules/workspace-panels/file-icon-map"]);
const fileIcons = { exact: fileMap.EXACT, ext: { ...fileMap.EXT, ...fileMap.COMPLETE_OVERRIDES }, palette: {} };
const icons = {};
const fileDir = "renderer/src/assets/file-icons";
inputs.add(fileDir);
for (const entry of fs.readdirSync(fileDir).filter((name) => name.endsWith(".svg"))) {
  const file = path.join(fileDir, entry);
  inputs.add(file);
  const token = path.basename(entry, ".svg");
  const key = "file:" + token;
  icons[key] = fs.readFileSync(file, "utf8").replaceAll("currentColor", "black");
  fileIcons.palette[token] = { key, colors: ["light", "dark"].map((theme) =>
    Number.parseInt(fileMap.iconColorFor(token, theme).slice(1), 16)) };
}
const appearance = { accent: ACCENTS, background: BACKGROUNDS, foreground: FOREGROUNDS, uiFont: UI_FONTS, codeFont: CODE_FONTS };
save("strings.json", JSON.stringify({ ZH_CN, COMMANDS, interactiveCommand, oneShotCommand: oneShotCommand("__COMMAND__"), shellLabel, shellTitleCommand, revealInFileManager, appearance, fileIcons }));
inputs.add("modules/shortcuts/shared/commands.mjs");

const { ICON_NODES } = await dataFile("renderer/src/components/lucide/nodes.js");
const kimi = fs.readFileSync("renderer/src/assets/kimi.svg", "utf8").match(/data:image\/png;base64,([^"]+)/);
save("kimi.png", Buffer.from(kimi[1], "base64"));
inputs.add("renderer/src/assets/kimi.svg");
for (const [name, nodes] of Object.entries(ICON_NODES)) {
  const body = nodes.map(([tag, attrs]) => {
    const properties = Object.entries(attrs).filter(([k]) => k !== "key")
      .map(([k, v]) => `${k}="${v}"`).join(" ");
    return `<${tag} ${properties}/>`;
  }).join("");
  icons[name] = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="black" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
}
icons.StarFilled = icons.Star.replace('fill="none"', 'fill="black"');
// Vector masks are rasterized by GPUI at the current display scale.
function jsonAsset(filename) {
  inputs.add(filename);
  return JSON.parse(fs.readFileSync(filename, "utf8"));
}
const sections = jsonAsset(renderer["@modules/settings/navigation"]);
const glyphs = jsonAsset("renderer/src/assets/glyphs.json");
for (let [name, svg] of Object.entries(glyphs)) {
  if (!svg.includes('xmlns="')) svg = svg.replace("<svg ", '<svg xmlns="http://www.w3.org/2000/svg" ');
  if (name === "Antigravity") {
    save("antigravity.svg", svg);
    continue;
  }
  // Convert the CSS mirror on the forward glyph to an SVG transform.
  // The native SVG renderer does not evaluate CSS transforms.
  if (name === "IconHeaderForward") {
    svg = svg.replace(' style="transform:scaleX(-1)"', "")
      .replace("><path", '><g transform="translate(20,0) scale(-1,1)"><path')
      .replace("</svg>", "</g></svg>");
  }
  icons[name] = svg.replaceAll("currentColor", "black").replace(/(width|height)="[\d.]+rem"/g, '$1="16"');
}
save("icons.json", JSON.stringify(icons));
save("settings-navigation.rs", [
  "const SECTIONS: &[(&str, &str, &str, &str)] = &[",
  ...sections.map((row) => {
    if (!icons[row[3]]?.startsWith("<svg")) throw new Error("Missing settings icon " + row[1]);
    return "  (" + row.map((item) => JSON.stringify(item)).join(", ") + "),";
  }),
  "];",
].join("\n"));
for (const file of inputs) console.log(`cargo:rerun-if-changed=${path.resolve(file)}`);
save("selection.json", JSON.stringify({
  target: target.id, modules: Object.values(aliases), inputs: [...inputs], runtimeInputs: [...runtimeInputs],
}));
