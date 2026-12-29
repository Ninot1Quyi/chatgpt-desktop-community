import assert from "node:assert/strict";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  decodeBase64Secret,
  prepareMacosSigning,
} from "../scripts/prepare-macos-signing.mjs";
import { signingMode, withSigning } from
  "../modules/distribution/implementations/dmg-zip/signing.mjs";
import { verifyImage } from "../scripts/verify-macos-release.mjs";

test("release verification compares both programs on a read-only DMG and detaches after a mismatch", (t) => {
  const apps = ["Community.app", "Uninstall Community.app"];
  let mount;
  t.mock.method(fsSync, "readlinkSync", (file) => {
    assert.equal(file, path.join(mount, "Applications"));
    return "/Applications";
  });
  for (const mismatch of [false, true]) {
    const compared = [];
    const verify = () => verifyImage("Community.dmg", apps, (tool, args) => {
      if (tool === "hdiutil" && args[0] === "attach") {
        assert.ok(args.includes("-readonly") && args.includes("-nobrowse"));
        mount = args[args.indexOf("-mountpoint") + 1];
        assert.ok(fsSync.statSync(mount).isDirectory());
        for (const app of apps) fsSync.mkdirSync(path.join(mount, app));
      } else if (tool === "hdiutil" && args[0] === "detach") {
        assert.equal(args[1], mount);
        for (const app of apps) fsSync.rmdirSync(path.join(mount, app));
      } else if (tool === "codesign") {
        assert.ok(args.includes("--strict") && args.includes("--all-architectures"));
      } else if (tool === "plutil") {
        return "App";
      } else if (tool === "cmp") {
        assert.equal(args[0], path.join(mount, args[1]));
        compared.push(args[1]);
        if (mismatch && compared.length === 2) throw new Error("Payload mismatch");
      } else {
        assert.fail("Unexpected command " + tool);
      }
    });
    if (mismatch) assert.throws(verify, /Payload mismatch/);
    else verify();
    assert.deepEqual(compared, apps.map((app) => path.join(app, "Contents", "MacOS", "App")));
    assert.equal(fsSync.existsSync(mount), false);
  }
});

function fakeCertificate() {
  const certificate = Buffer.alloc(256);
  certificate[0] = 0x30;
  return certificate;
}

function fakeApiKey() {
  return Buffer.from(
    "-----BEGIN PRIVATE KEY-----\n"
    + "dGVzdC1hcHAtc3RvcmUtY29ubmVjdC1rZXk=\n"
    + "-----END PRIVATE KEY-----\n",
  );
}

test("Developer ID requires a complete identity and notarizes before packaging", async () => {
  const env = {
    MACOS_SIGNING_MODE: "developer-id", CSC_NAME: "Developer ID Application: Test",
    APPLE_API_KEY: "example.p8", APPLE_API_KEY_ID: "key", APPLE_API_ISSUER: "issuer",
  };
  for (const key of ["CSC_NAME", "APPLE_API_KEY", "APPLE_API_KEY_ID", "APPLE_API_ISSUER"]) {
    assert.throws(() => signingMode({ ...env, [key]: "" }), /Developer ID/);
  }
  const commands = [];
  await withSigning((tool, args) => { commands.push([tool, ...args]); },
    (sign) => sign("app.app", "native.entitlements"), env);
  assert.deepEqual(commands.map((c) => c.slice(0, 2)), [
    ["codesign", "--force"], ["codesign", "--verify"], ["ditto", "-c"],
    ["xcrun", "notarytool"], ["xcrun", "stapler"], ["xcrun", "stapler"],
  ]);
  assert.ok(["--options", "runtime", "--timestamp", "--entitlements"].every((v) => commands[0].includes(v)));
  assert.ok(commands[1].includes("--strict"));
  assert.ok(commands[3].includes("--wait"));
  assert.equal(commands[4][2], "staple");
  assert.equal(commands[5][2], "validate");
});

test("ad hoc builds sign and verify both apps without attempting notarization", async () => {
  const commands = [];
  await withSigning((tool, args) => { commands.push([tool, ...args]); }, async (sign) => {
    await sign("client.app");
    await sign("uninstall.app");
  }, { MACOS_SIGNING_MODE: "adhoc" });
  assert.equal(commands.length, 4);
  assert.ok(commands.every(([tool]) => tool === "codesign"));
  for (const args of [commands[0], commands[2]]) {
    assert.ok(["-", "--timestamp=none", "runtime"].every((flag) => args.includes(flag)));
  }
  assert.throws(() => signingMode({ MACOS_SIGNING_MODE: "invalid" }), /MACOS_SIGNING_MODE/);
  assert.throws(() => signingMode({ CSC_LINK: "configured" }), /developer-id/);
});

test("CI may use ad hoc signing only when explicitly allowed and no secrets are present", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "community-macos-adhoc-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const environment = { GITHUB_ENV: path.join(root, "github-env") };
  const options = { environment, logger: { log() {} }, allowAdhoc: true };
  const result = await prepareMacosSigning(options);
  assert.equal(result.signingMode, "adhoc");
  assert.equal(await fs.readFile(environment.GITHUB_ENV, "utf8"),
    "MACOS_SIGNING_MODE=adhoc\nCSC_IDENTITY_AUTO_DISCOVERY=false\n");
  environment.APPLE_API_KEY_ID = "partial";
  await assert.rejects(prepareMacosSigning(options), /Missing required macOS signing secret/);
});

test("macOS CI signing credentials are decoded into temporary files", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "community-macos-signing-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const githubEnvironmentFile = path.join(root, "github-env");
  const environment = {
    RUNNER_TEMP: root,
    GITHUB_ENV: githubEnvironmentFile,
    MACOS_CERTIFICATE_P12_BASE64: fakeCertificate().toString("base64"),
    MACOS_CERTIFICATE_PASSWORD: "certificate-password",
    APPLE_API_KEY_P8_BASE64: fakeApiKey().toString("base64"),
    APPLE_API_KEY_ID: "ABC123DEFG",
    APPLE_API_ISSUER: "00000000-1111-2222-3333-444444444444",
  };

  const result = await prepareMacosSigning({
    environment,
    allowAdhoc: true,
    logger: { log() {} },
  });
  const writtenCertificate = await fs.readFile(result.certificatePath);
  const writtenApiKey = await fs.readFile(result.apiKeyPath);
  const githubEnvironment = await fs.readFile(githubEnvironmentFile, "utf8");

  assert.deepEqual(writtenCertificate, fakeCertificate());
  assert.deepEqual(writtenApiKey, fakeApiKey());
  assert.equal(result.signingMode, "developer-id");
  assert.match(githubEnvironment, /^MACOS_SIGNING_MODE=developer-id$/m);
  assert.match(githubEnvironment, /^CSC_LINK=.*DeveloperIDApplication\.p12$/m);
  assert.match(githubEnvironment, /^CSC_KEY_PASSWORD=certificate-password$/m);
  assert.match(githubEnvironment, /^APPLE_API_KEY=.*AuthKey_ABC123DEFG\.p8$/m);
  assert.match(githubEnvironment, /^APPLE_API_KEY_ID=ABC123DEFG$/m);
  assert.match(
    githubEnvironment,
    /^APPLE_API_ISSUER=00000000-1111-2222-3333-444444444444$/m,
  );
  assert.match(githubEnvironment, /^CSC_IDENTITY_AUTO_DISCOVERY=true$/m);
});

test("macOS signing setup rejects missing and malformed credentials", async () => {
  assert.throws(
    () => decodeBase64Secret("SECRET", "%%%not-base64%%%"),
    /not valid base64/,
  );
  await assert.rejects(
    prepareMacosSigning({
      environment: {},
      logger: { log() {} },
    }),
    /Missing required macOS signing secret/,
  );
});

test("release workflow signs, verifies, and cleans macOS credentials", async () => {
  const workflow = await fs.readFile(
    new URL("../.github/workflows/release.yml", import.meta.url),
    "utf8",
  );

  for (const secret of [
    "MACOS_CERTIFICATE_P12_BASE64",
    "MACOS_CERTIFICATE_PASSWORD",
    "APPLE_API_KEY_P8_BASE64",
    "APPLE_API_KEY_ID",
    "APPLE_API_ISSUER",
  ]) {
    assert.match(workflow, new RegExp(`secrets\\.${secret}`));
  }
  assert.match(workflow, /node scripts\/prepare-macos-signing\.mjs --allow-adhoc/);
  assert.match(workflow, /npm run verify:package -- --target=\$\{\{ matrix\.target \}\}/);
  const manifest = JSON.parse(await fs.readFile(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(manifest.scripts["verify:package"], "node _analysis/verify-packaged-app.cjs");
  assert.match(
    workflow,
    /node scripts\/verify-macos-release\.mjs --target=darwin-universal/,
  );
  assert.match(workflow, /Remove macOS signing material/);
  assert.ok(workflow.includes("/uninstaller/*.exe"));
  assert.ok(workflow.includes("/uninstaller/*.zip"));
  assert.doesNotMatch(
    workflow,
    /CSC_IDENTITY_AUTO_DISCOVERY:\s*["']?false/,
  );
});
