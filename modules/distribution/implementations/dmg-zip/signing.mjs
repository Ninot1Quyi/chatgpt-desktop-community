import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export function signingMode(env) {
  const mode = env.MACOS_SIGNING_MODE || "adhoc";
  if (!["developer-id", "adhoc"].includes(mode)) throw new Error("Unsupported MACOS_SIGNING_MODE");
  const credentials = ["APPLE_API_KEY", "APPLE_API_KEY_ID", "APPLE_API_ISSUER"];
  if (mode === "adhoc") {
    if (["CSC_LINK", "CSC_KEY_PASSWORD", "CSC_NAME", ...credentials].some((key) => env[key])) {
      throw new Error("Set MACOS_SIGNING_MODE=developer-id when using signing credentials");
    }
    return mode;
  }
  if ((!env.CSC_LINK && (!env.CSC_NAME || env.CSC_NAME === "-")) || credentials.some((key) => !env[key])) {
    throw new Error("Developer ID signing requires an identity and all Apple notarization settings");
  }
  return mode;
}

// Do not log the keychain password or change the user's default keychain.
function security(...args) {
  const result = spawnSync("security", args, { encoding: "utf8" });
  if (result.status !== 0) throw new Error("macOS security failed at " + args[0]);
  return result.stdout;
}

async function notarize(file, run, env, directory) {
  const bundle = file.endsWith(".app");
  const submission = bundle ? path.join(directory, path.basename(file) + ".zip") : file;
  if (bundle) await run("ditto", ["-c", "-k", "--keepParent", file, submission]);
  await run("xcrun", [
    "notarytool", "submit", submission, "--key", env.APPLE_API_KEY, "--key-id", env.APPLE_API_KEY_ID,
    "--issuer", env.APPLE_API_ISSUER, "--wait",
  ]);
  await run("xcrun", ["stapler", "staple", file]);
  await run("xcrun", ["stapler", "validate", file]);
}

export async function withSigning(run, build, env = process.env) {
  const adhoc = signingMode(env) === "adhoc";
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "community-sign-"));
  let keychain;
  try {
    let identity = adhoc ? "-" : env.CSC_NAME;
    if (!adhoc && env.CSC_LINK) {
      const file = path.join(directory, "build.keychain-db");
      const password = randomBytes(32).toString("hex");
      security("create-keychain", "-p", password, file);
      keychain = file;
      security("set-keychain-settings", "-lut", "14400", file);
      security("unlock-keychain", "-p", password, file);
      security("import", env.CSC_LINK, "-k", file, "-P", env.CSC_KEY_PASSWORD ?? "", "-T", "/usr/bin/codesign");
      security("set-key-partition-list", "-S", "apple-tool:,apple:,codesign:", "-s", "-k", password, file);
      const matches = [...security("find-identity", "-v", "-p", "codesigning", file)
        .matchAll(/\b([a-f0-9]{40})\s+"Developer ID Application:/gi)];
      if (matches.length !== 1) throw new Error("Expected one valid Developer ID Application identity");
      identity = matches[0][1];
    }
    return await build(async (file, entitlements) => {
      await run("codesign", [
        "--force", "--sign", identity, ...(keychain ? ["--keychain", keychain] : []),
        ...(file.endsWith(".app") ? ["--options", "runtime"] : []),
        adhoc ? "--timestamp=none" : "--timestamp",
        ...(entitlements ? ["--entitlements", entitlements] : []), file,
      ]);
      await run("codesign", ["--verify", "--strict", "--all-architectures", file]);
      if (!adhoc) await notarize(file, run, env, directory);
    });
  } finally {
    try {
      if (keychain) security("delete-keychain", keychain);
    } finally {
      await fs.rm(directory, { recursive: true, force: true });
    }
  }
}
