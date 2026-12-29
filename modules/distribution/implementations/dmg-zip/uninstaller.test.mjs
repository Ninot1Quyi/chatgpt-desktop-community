import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { macUninstaller } from "./uninstaller.mjs";

test("Mac uninstaller uses the selected output and release architecture", () => {
  const id = "darwin-universal";
  const output = path.resolve("release", id);
  const helper = macUninstaller(output, "chatgpt-desktop-community", id);
  assert.equal(path.dirname(helper.app), path.join(output, "uninstaller"));
  assert.equal(path.basename(helper.archive), "ChatGPT-Desktop-Community-Uninstall-darwin-universal.zip");
});

test("Mac uninstaller recognizes the community bundle and rejects links and unrelated apps", {
  skip: process.platform !== "darwin",
}, async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "community-bundle-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const checker = path.join(root, "Check.m");
  const probe = path.join(root, "Check");
  await fs.writeFile(checker, `
    #define main uninstallerMain
    #include "Uninstall.m"
    #undef main
    int main(int argc, const char **argv) {
      @autoreleasepool {
        for (int i = 1; i < argc; ++i) {
          NSURL *url = [NSURL fileURLWithPath:[NSString stringWithUTF8String:argv[i]]];
          putchar(isCommunity(url) ? 'Y' : 'N');
        }
      }
      return 0;
    }
  `);
  const packageName = "chatgpt-desktop-community";
  execFileSync("xcrun", [
    "clang", "-fobjc-arc", "-framework", "AppKit", "-I", fileURLToPath(new URL(".", import.meta.url)),
    "-DCOMMUNITY_NATIVE=" + JSON.stringify(packageName), checker, "-o", probe,
  ]);
  const app = path.join(root, "ChatGPT Desktop Community.app");
  const link = path.join(root, "Link.app");
  const contents = path.join(app, "Contents");
  await fs.mkdir(path.join(contents, "MacOS"), { recursive: true });
  await fs.mkdir(path.join(contents, "Resources"));
  await fs.copyFile(probe, path.join(contents, "MacOS", "ChatGPT Desktop Community"));
  await fs.symlink(app, link);
  const plist = path.join(contents, "Info.plist");
  function writeId(id, extra = {}) {
    execFileSync("plutil", ["-convert", "xml1", "-o", plist, "--", "-"], {
      input: JSON.stringify({ CFBundleIdentifier: id, CFBundleExecutable: "ChatGPT Desktop Community", ...extra }),
    });
  }
  const inspect = (program = probe) => execFileSync(program, [app, link], { encoding: "utf8" });
  writeId("com.ninot1quyi.chatgpt-desktop-community");
  assert.equal(inspect(), "NN");
  const id = "com.ninot1quyi.chatgpt-desktop-community";
  await fs.copyFile(probe, path.join(contents, "MacOS", packageName));
  writeId(id, { CFBundleExecutable: packageName });
  assert.equal(inspect(probe), "NN");
  writeId(id, { CFBundleExecutable: packageName, CommunityNativeHost: true });
  assert.equal(inspect(probe), "YN");
  writeId("com.example.other", { CFBundleExecutable: packageName, CommunityNativeHost: true });
  assert.equal(inspect(probe), "NN");
});
