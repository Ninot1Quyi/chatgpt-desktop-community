import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  decodeBase64Secret,
  prepareMacosSigning,
} from "../scripts/prepare-macos-signing.mjs";
import { createDistribution } from
  "../modules/distribution/implementations/dmg-zip/index.mjs";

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

test("macOS distribution requires Developer ID signing and notarization", () => {
  const distribution = createDistribution({
    target: { id: "darwin-universal" },
    signingMode: "developer-id",
  });

  assert.equal(distribution.config.forceCodeSigning, true);
  assert.equal(distribution.config.mac.type, "distribution");
  assert.equal(distribution.config.mac.hardenedRuntime, true);
  assert.equal(distribution.config.mac.notarize, true);
  assert.equal(distribution.config.mac.strictVerify, true);
  assert.equal(typeof distribution.config.afterSign, "function");
  assert.ok(distribution.config.dmg.contents.some((item) =>
    item.type === "file" && item.path?.endsWith("Uninstall ChatGPT Desktop Community.app")));
  assert.equal(distribution.config.mac.binaries, undefined);
  assert.equal(distribution.config.mac.x64ArchFiles, undefined);
});

test("community builds keep strict ad hoc signatures on the app and uninstaller", () => {
  const target = { id: "darwin-universal" };
  const { config } = createDistribution({ target, signingMode: "adhoc" });
  assert.equal(config.forceCodeSigning, true);
  assert.equal(config.mac.identity, "-");
  assert.equal(config.mac.timestamp, "none");
  assert.equal(config.mac.hardenedRuntime, true);
  assert.equal(config.mac.strictVerify, true);
  assert.equal(config.mac.notarize, false);
  assert.equal(config.mac.preAutoEntitlements, false);
  assert.equal(typeof config.afterSign, "function");
  assert.throws(() => createDistribution({ target, signingMode: "invalid" }), /MACOS_SIGNING_MODE/);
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
  assert.match(workflow, /_analysis\/verify-packaged-app\.cjs/);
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
