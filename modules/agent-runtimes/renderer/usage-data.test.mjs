import assert from "node:assert/strict";
import test from "node:test";
import { codexBillingDetails, codexRateLimitWindows, codexRemainingPercent } from "./codexUsage.js";
import { formatMoney, formatQuotaNumber, remainingPercent } from "./kimi-usage.mjs";
import { parseKimiUsagePayload } from "../main/kimi-usage.cjs";
import { parseUsage } from "../main/antigravity.cjs";

test("Codex omits unreported usage without losing either percentage endpoint", () => {
  for (const usedPercent of [undefined, null, "", " ", false, "unknown", Infinity]) {
    assert.equal(codexRemainingPercent({ usedPercent }), null);
    assert.deepEqual(codexRateLimitWindows({ primary: { usedPercent } }), []);
  }
  const rows = codexRateLimitWindows({ primary: { usedPercent: 0 }, secondary: { usedPercent: 100 } });
  assert.deepEqual(rows.map(({ window }) => codexRemainingPercent(window)), [100, 0]);
});

test("A partial Codex billing response never implies zero monthly allowance or resets", () => {
  const details = (value) => codexBillingDetails({
    rateLimits: { individualLimit: { used: 0, remainingPercent: value } },
    rateLimitResetCredits: { availableCount: value, credits: [null, {}, { id: "one" }] },
  });
  for (const missing of [null, undefined, " ", false, "unknown"]) {
    assert.equal(details(missing).limit.remainingPercent, null);
    assert.equal(details(missing).resets.count, null);
  }
  assert.equal(details(0).limit.remainingPercent, 0);
  assert.equal(details("0").resets.count, 0);
  assert.equal(details(100).limit.remainingPercent, 100);
  assert.equal(details(1).limit.used, 0);
  assert.deepEqual(details(1).resets.credits, [{ id: "one" }]);
});

test("Kimi distinguishes an unknown quota from no remaining allowance", () => {
  const pct = (usage) => remainingPercent(parseKimiUsagePayload({ usage }).summary);
  for (const raw of [{}, { limit: 50 }, { used: 10 }, { remaining: 1 }, { limit: 0, used: 0 }]) {
    assert.equal(pct(raw), null);
  }
  assert.equal(pct({ limit: 50, remaining: 0 }), 0);
  assert.equal(pct({ limit: 50, used: 0 }), 100);
  assert.equal(pct({ limit: "50", used: "20" }), 60);
  for (const value of [null, false, "", []]) {
    assert.equal(pct({ limit: 50, remaining: value }), null);
    assert.equal(formatQuotaNumber(value), "—");
    assert.equal(formatMoney({ cents: value }), "—");
  }
  assert.equal(formatQuotaNumber(0), "0");
});

test("Antigravity only reports numeric usage buckets returned by the CLI", () => {
  const usage = (value) => parseUsage({ command: { data: { groups: [
    { name: "Models", buckets: [{ name: "Gemini", remaining_fraction: value }] },
  ] } } });
  assert.deepEqual(usage(undefined), []);
  assert.deepEqual(usage(null), []);
  assert.equal(usage(0)[0].buckets[0].remaining, 0);
  assert.equal(usage(0.31)[0].buckets[0].remaining, 31);
  assert.equal(usage(1)[0].buckets[0].remaining, 100);
});
