import assert from "node:assert/strict";
import test from "node:test";
import { kimiDetails } from "./kimi-usage.mjs";

test("Kimi panel shows account metadata with canonical labels", () => {
  const panel = kimiDetails({
    profile: { username: "Kimi test account", usernameSource: "service", membershipLevel: "LEVEL_PRO" },
    usage: {
      metadata: { authenticationMethod: "METHOD_OAUTH", authenticationScope: "SCOPE_CODING",
        domain: "DOMAIN_CODING", subType: "TYPE_PERSONAL" },
    },
  });
  assert.equal(panel.line, "Pro");
  assert.equal(panel.meta, "Personal · Coding · OAuth");
  assert.deepEqual(panel.windows, []);
});

test("Kimi drops missing windows, preserving actual zero and full quotas", () => {
  assert.equal(kimiDetails(null), null);
  const panel = kimiDetails({ usage: { limits: [
    { label: "unavailable" }, { label: "empty", remaining: 0, limit: 10 }, { label: "full", remaining: 10, limit: 10 },
  ] } });
  assert.deepEqual(panel.windows.map((row) => row.remaining), [0, 100]);
});
