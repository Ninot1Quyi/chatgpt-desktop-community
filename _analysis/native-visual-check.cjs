// GPUI captures its own scene and compares fixed, unobstructed strips to
// the original gradient. No desktop capture or access to the user's account.
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const root = path.resolve(__dirname, "..");
const base = path.join(root, ".cache", "native", "visual");

async function check() {
  const { readTargetArg, resolveTarget } = await import("../build/targets.mjs");
  const target = resolveTarget(readTargetArg(process.argv.slice(2)));
  assert.equal(target.id, "win32-x64", "These capture regions use the Windows titlebar");
  const env = { ...process.env, COMMUNITY_BACKGROUND: "1", COMMUNITY_VISUAL: "1" };
  const run = (file, args, extra) => {
    const child = spawnSync(file, args, {
      cwd: root, stdio: "inherit", windowsHide: true, env: { ...env, ...extra },
    });
    if (child.error) throw child.error;
    assert.equal(child.status, 0, "Visual check failed for " + file);
  };
  run(process.execPath, ["scripts/target.mjs", "dev", "--target=" + target.id],
    { COMMUNITY_FIXTURE: "gallery" });
  const binary = path.join(base + "-build", "debug", "chatgpt-desktop-community.exe");
  for (const fixture of ["chrome", "archive", "markdown", "activity", "updates", "updates-dark", "handoff", "lighting", "lighting-dark", "cli", "cli-dark"]) {
    run(binary, [], { COMMUNITY_FIXTURE: fixture });
  }
  const rows = ["light", "dark"].flatMap((mode) =>
    JSON.parse(fs.readFileSync(path.join(base, "comparison-" + mode + ".json"), "utf8")));
  assert.equal(rows.length, 80);
  const maximum = Math.max(...rows.flatMap(({ bar, rail }) => [bar, rail]));
  assert.ok(maximum < 4);
  fs.writeFileSync(path.join(base, "agent-comparison.json"), JSON.stringify(rows, null, 2) + "\n");
  console.log("Compared 80 native frames. Maximum mean RGB error", maximum.toFixed(2));
}

check().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
