import assert from "node:assert/strict";
import test from "node:test";
import { desktopVersion } from "../renderer/src/lib/desktopVersion.mjs";

test("desktop beta labels are readable without changing stable or unknown versions", () => {
  assert.equal(desktopVersion("0.3.3-beta.1"), "v0.3.3 Beta 1");
  assert.equal(desktopVersion("v1.0.0-beta.12"), "v1.0.0 Beta 12");
  assert.equal(desktopVersion("0.3.2"), "0.3.2");
  assert.equal(desktopVersion(undefined), undefined);
});
