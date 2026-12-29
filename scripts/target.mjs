import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { PRODUCT, resolveTarget } from "../build/targets.mjs";
import { runNative } from "./native.mjs";

const repoRoot = fileURLToPath(new URL("../", import.meta.url));
const action = process.argv[2];
const { values } = parseArgs({
  args: process.argv.slice(3),
  options: {
    target: { type: "string" },
    staged: { type: "boolean" },
    // Older checkouts documented this switch. There is only one desktop host.
    native: { type: "boolean" },
  },
});
if (!["dev", "build", "package", "start", "test", "clippy"].includes(action)) {
  throw new Error("Usage: node scripts/target.mjs <dev|build|package|start|test|clippy> --target=<target>");
}
const target = resolveTarget(values.target);
const pkg = JSON.parse(await fs.readFile(path.join(repoRoot, "package.json"), "utf8"));
if (pkg.name !== PRODUCT.packageName || pkg.productName !== PRODUCT.productName) {
  throw new Error("The product name must match the target manifest");
}
if (target.platform !== process.platform) {
  throw new Error(`${target.id} requires its native build host (${target.platform})`);
}
await runNative({
  action, target, repoRoot, product: PRODUCT, version: pkg.version, staged: !!values.staged,
});
