import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { collectLighting } from "./light-assets.mjs";

test("the Rust compositor consumes both shared SVGs, all eight palettes and the original light pass", () => {
  const inputs = new Set();
  const output = new Map();
  collectLighting(inputs, (name, data) => output.set(name, data));
  for (const file of ["grain.svg", "refraction.svg"]) {
    const source = "modules/desktop-shell/shared/" + file;
    assert.ok(inputs.has(source));
    assert.equal(output.get(file), readFileSync(source, "utf8"));
  }
  const tokens = output.get("lighting.rs");
  assert.ok(inputs.has("renderer/src/theme.css"));
  assert.ok(inputs.has("modules/desktop-shell/shared/agent-light.css"));
  const get = (key) => JSON.parse(tokens.split("\n")
    .find((line) => line.startsWith("const " + key + ":"))
    .split("=")[1].slice(0, -1).replace(/0x[\da-f]+/gi, (n) => Number(n)));
  assert.deepEqual(get("PALETTES"), [
    [0xfaf1ea, 0xebc8cb, 0xacbfd6], [0x312932, 0x593b48, 0x273e59],
    [0xfff0d9, 0xffb295, 0xc6abc7], [0x362823, 0x743e2f, 0x45304f],
    [0xeaf6f7, 0xb2d3df, 0x88c4bc], [0x202f38, 0x294e60, 0x164343],
    [0xfaecf7, 0xe2b4e2, 0x91a7ed], [0x2c263e, 0x5d3464, 0x263f7b],
  ]);
  assert.deepEqual(get("CURVE"), [0.37, 0, 0.63, 1]);
  assert.equal(get("FADE_MS"), 640);
  assert.equal(get("PEAK"), 0.42);
  assert.equal(get("AMPLITUDE"), 1.65);
  assert.equal(get("TOOLBAR"), 46);
  assert.deepEqual(get("TRAVEL"), [-0.70, -1.22]);
  assert.deepEqual(get("FOLDS"), [0.38, 0.3]);
  assert.equal(get("DARK_FOLDS"), 0.16);
  assert.equal(output.get("rail-mask.txt"), "0.25 0.83 1.05");
});
