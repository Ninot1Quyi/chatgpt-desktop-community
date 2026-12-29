// Generate the native renderer's lighting tokens from the shared styles.
// Treat a missing palette as an error so a CSS edit can't silently remove it.
import fs from "node:fs";

export function collectLighting(inputs, save) {
  inputs.add("modules/desktop-shell/native/light-assets.mjs");
  function read(file) {
    inputs.add(file);
    return fs.readFileSync(file, "utf8");
  }
  const shared = "modules/desktop-shell/shared/";
  const shell = read(shared + "styles.css");
  const light = read(shared + "agent-light.css");
  const theme = read("renderer/src/theme.css");
  for (const name of ["grain", "refraction"]) save(name + ".svg", read(shared + name + ".svg"));
  const value = (s, re) => {
    const match = s.match(re);
    if (!match) throw new Error("Missing lighting rule " + re.source);
    return match[1];
  };
  const colors = (items) => "[" + items.map((hex) => "0x" + hex).join(",") + "]";
  const palettes = [];
  const accents = [];
  for (const id of ["codex", "claude", "kimi", "antigravity"]) {
    for (const mode of ["", "\\.dark "]) {
      const body = 'body\\[data-agent-theme="' + id + '"\\]';
      const selector = mode + (id === "codex" ? "" : body + " ") + "\\.agent-light";
      const rule = value(light, new RegExp("^" + selector + " \\{\\s*(--shell-start:[^}]+)", "m"));
      palettes.push(colors([...rule.matchAll(/--shell-(?:start|middle|end):\s*#(\w+);/g)].map((m) => m[1])));
      if (id !== "codex") accents.push(value(theme, new RegExp("^" + mode + body + " \\{\\s*--accent: #(\\w+);", "m")));
    }
  }
  const base = [...shell.matchAll(/initial-value:\s*#(\w+);/g)].map((m) => m[1]);
  const dark = [...shell.matchAll(/--shell-(?:start|middle|end):\s*#(\w+);/g)].map((m) => m[1]);
  const bezier = value(theme, /--agent-transition:.*?cubic-bezier\((.*?)\)/).split(",").map(Number);
  const geometry = [...light.matchAll(/--light-folds:\s*([\d.]+);\s*--light-travel:\s*(-\d+)%/g)];
  const peak = Number(value(light, /(\d+)% \{ opacity: calc\(var\(--light-folds\)/)) / 100;
  const amplitude = Number(value(light, /opacity: calc\(var\(--light-folds\) \* ([\d.]+)\)/));
  const paper = value(light, /\.dark \.agent-light \{\s*--light-paper: #(\w+);/);
  const darkFolds = value(light, /\.dark \.agent-light \{\s*--light-paper:[^;]+;\s*--light-folds: ([\d.]+)/);
  const toolbar = 16 * Number(value(theme, /--height-toolbar:\s*([\d.]+)rem;/));
  const mask = [...value(light, /mask-image: linear-gradient\(to bottom, transparent var\(--height-toolbar\), ([^;]+)\);/)
    .matchAll(/([\d.]+)%/g)].map((m) => Number(m[1]) / 100);
  if (mask.length !== 3 || !(mask[0] > 0 && mask[0] < mask[1] && mask[1] < mask[2])) {
    throw new Error("Invalid rail mask");
  }
  save("rail-mask.txt", mask.join(" "));
  save("lighting.rs", [
    "const TOOLBAR:f32=" + toolbar.toFixed(4) + ";",
    "const RAIL_FADE_END:f32=" + mask[0].toFixed(6) + ";",
    "const PALETTES:[[u32;3];8]=[" + palettes.join(",") + "];",
    "const SHELL:[[u32;3];2]=[" + colors(base) + "," + colors(dark) + "];",
    "const ACCENTS:[u32;6]=" + colors(accents) + ";",
    "const FADE_MS:f32=" + value(theme, /--agent-fade:\s*(\d+)ms;/) + ".0;",
    "const CURVE:[f32;4]=[" + bezier.map((v) => v.toFixed(4)).join(",") + "];",
    "const PEAK:f32=" + peak + ";",
    "const AMPLITUDE:f32=" + amplitude + ";",
    "const DEPTH:f32=" + Number(value(light, /--light-depth:\s*(\d+)%/)) / 100 + ";",
    "const DARK_PAPER:u32=0x" + paper + ";",
    "const DARK_FOLDS:f32=" + darkFolds + ";",
    "const FOLDS:[f32;2]=[" + geometry.map((m) => m[1]).join(",") + "];",
    "const TRAVEL:[f32;2]=[" + geometry.map((m) => Number(m[2]) / 100).join(",") + "];",
  ].join("\n"));
}
