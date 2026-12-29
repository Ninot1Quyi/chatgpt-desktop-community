import fs from "node:fs";
import { createRequire } from "node:module";
import { buildSync } from "esbuild";
import { nativeAliases, rendererAliases, resolveTarget } from "../build/targets.mjs";

const target = resolveTarget("win32-x64");
export const rust = (file) => fs.readFileSync(new URL("../" + file, import.meta.url), "utf8");
export const hostSource = (name, id) => fs.readFileSync(nativeAliases(resolveTarget(id))[name], "utf8");

// Exercise the same store modules embedded by scripts/native-assets.mjs.
export function logic(alias) {
  const aliases = rendererAliases(target);
  const result = buildSync({
    entryPoints: [aliases[alias]], alias: aliases, bundle: true, format: "cjs",
    platform: "node", write: false,
  });
  const module = { exports: {} };
  new Function("module", "exports", "require", result.outputFiles[0].text)(
    module, module.exports, createRequire(import.meta.url),
  );
  return module.exports;
}

const { visibleTurn } = logic("@modules/conversations/native-presentation");
export function turnView(items, { streaming = false, latest = true, runtime = "codex", language = "en" } = {}) {
  const turn = { items, runtime, id: "turn1", status: streaming ? "inProgress" : "completed" };
  const chat = { turns: latest ? [turn] : [turn, { id: "next" }], activeTurnId: streaming ? turn.id : null };
  return visibleTurn({ ui: { language }, handoffs: {} }, chat, turn, 0);
}
