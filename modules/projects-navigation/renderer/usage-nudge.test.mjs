import assert from "node:assert/strict";
import test from "node:test";
import { codexUsageReminderKey, nextUsageReminder } from "./usage-nudge.mjs";

const now = 1_800_000_000_000;
const reset = now / 1000 + 3600;

test("each Codex quota threshold is shown once, including after a reload", () => {
  let last = null;
  const alerts = [];
  for (const remaining of [25, 21, 20, 19, 20, 15, 14, 16, 15, 10, 8, 5, 4, 0]) {
    const next = nextUsageReminder(remaining, reset, last, now);
    if (!next) continue;
    alerts.push(remaining);
    last = JSON.parse(JSON.stringify(next));
  }
  assert.deepEqual(alerts, [20, 15, 10, 5]);
  assert.equal(last.until, reset * 1000);
});

test("a jump to 13% consumes both the 20% and 15% thresholds without replay", () => {
  const last = nextUsageReminder(13, reset, null, now);
  assert.equal(last.threshold, 15);
  for (const value of [18, 15, 13, 11]) {
    assert.equal(nextUsageReminder(value, reset, last, now), null);
  }
  assert.equal(nextUsageReminder(9, reset, last, now).threshold, 10);
});

test("ignore expired snapshots and rearm after reset", () => {
  const last = nextUsageReminder(5, reset, null, now);
  const after = reset * 1000;
  assert.equal(nextUsageReminder(5, reset, null, after), null);
  assert.equal(nextUsageReminder(20, reset + 3600, last, after).threshold, 20);
  assert.equal(nextUsageReminder(NaN, reset, null, now), null);
});

test("missing reset times use one fixed fallback day, without extending it at each threshold", () => {
  const first = nextUsageReminder(20, null, null, now);
  const second = nextUsageReminder(15, undefined, first, now + 5000);
  assert.equal(second.until, now + 86_400_000);
  assert.equal(nextUsageReminder(14, null, second, second.until - 1), null);
  assert.equal(nextUsageReminder(14, null, second, second.until).threshold, 15);
});

test("reminders are scoped to an account without persisting its email", async () => {
  const key = await codexUsageReminderKey("A@example.org");
  assert.equal(key, await codexUsageReminderKey("a@example.org"));
  assert.notEqual(key, await codexUsageReminderKey("b@example.org"));
  assert.doesNotMatch(key, /@|example/);
});
