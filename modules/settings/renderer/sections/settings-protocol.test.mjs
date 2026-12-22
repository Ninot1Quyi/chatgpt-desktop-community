import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import {
  buildTokenSeries,
  normalizeUsageBuckets,
  recentUsageRows,
} from "./profile-usage.mjs";
import {
  clientIdOf,
  environmentIdOf,
  formatClientDescription,
  formatClientTitle,
  isRemoteControlEnabled,
  listOfClients,
} from "./connections-protocol.mjs";

const personalizationSource = fs.readFileSync(new URL("./PersonalizationSection.jsx", import.meta.url), "utf8");

test("token activity keeps Daily, Weekly, and Cumulative semantics distinct", () => {
  const usage = {
    dailyUsageBuckets: [
      { startDate: "2026-07-17", tokens: 10 },
      { startDate: "2026-07-29", tokens: 20 },
      { startDate: "2026-07-30", tokens: 30 },
    ],
  };
  const now = new Date("2026-07-30T12:00:00Z");

  const daily = buildTokenSeries(usage, "daily", now);
  assert.equal(daily.length, 14);
  assert.equal(daily.at(-1).tokens, 30);
  assert.equal(daily.at(-1).value, 30);

  const weekly = buildTokenSeries(usage, "weekly", now);
  assert.equal(weekly.length, 12);
  assert.equal(weekly.at(-1).value, 50);

  const cumulative = buildTokenSeries(usage, "cumulative", now);
  assert.equal(cumulative.at(-1).value, 60);
});

test("monthly activity sums the last twelve calendar months through today, including leap day", () => {
  const usage = {
    dailyUsageBuckets: [
      { startDate: "2023-03-31", tokens: 999 },
      { startDate: "2023-04-01", tokens: 1 },
      { startDate: "2023-12-31", tokens: 5 },
      { startDate: "2024-01-01", tokens: 0 },
      { startDate: "2024-02-29", tokens: 14 },
      { startDate: "2024-02-01", tokens: 9 },
      { startDate: "2024-02-30", tokens: 999 },
      { startDate: "2024-03-01", tokens: 3 },
      { startDate: "2024-03-13", tokens: 4 },
      { startDate: "2024-03-14", tokens: 999 },
    ],
  };
  const now = new Date(2024, 2, 13, 11);
  const months = buildTokenSeries(usage, "monthly", now);
  assert.equal(months.length, 12);
  assert.deepEqual(months.filter((m) => m.tokens != null).map((m) => [m.key, m.value]), [
    ["2023-04", 1], ["2023-12", 5], ["2024-01", 0], ["2024-02", 23], ["2024-03", 7],
  ]);
  assert.equal(months.at(-1).fullLabel, "Mar 2024");
  assert.equal(buildTokenSeries(usage, "monthly", now, "zh-CN").at(-1).fullLabel, "2024年3月");
  assert.ok(buildTokenSeries({}, "monthly", now).every((m) => m.tokens === null));
});

test("monthly activity uses the local month at year boundaries and never rolls over from the 31st", () => {
  const previousTz = process.env.TZ;
  process.env.TZ = "America/Los_Angeles";
  try {
    const dailyUsageBuckets = [
      { startDate: "2026-01-01T06:30:00Z", tokens: 5 },
      { startDate: "2026-01-01", tokens: 2 },
      { startDate: "2026-01-31", tokens: 9 },
    ];
    const months = buildTokenSeries({ dailyUsageBuckets }, "monthly", new Date(2026, 0, 31));
    assert.deepEqual(months.slice(-2).map((m) => [m.key, m.tokens]), [["2025-12", 5], ["2026-01", 11]]);
  } finally {
    if (previousTz === undefined) delete process.env.TZ;
    else process.env.TZ = previousTz;
  }
});

test("token activity uses local calendar days across daylight saving changes", () => {
  const previousTz = process.env.TZ;
  process.env.TZ = "America/New_York";
  try {
    for (const [now, dates, firstDay, weekKey] of [
      [
        new Date(2026, 2, 9, 12),
        ["2026-03-07", "2026-03-08", "2026-03-09"],
        "2026-02-24",
        "2026-03-03:2026-03-09",
      ],
      [
        new Date(2026, 10, 2, 12),
        ["2026-10-31", "2026-11-01", "2026-11-02"],
        "2026-10-20",
        "2026-10-27:2026-11-02",
      ],
    ]) {
      const [boundary] = weekKey.split(":");
      const usage = {
        dailyUsageBuckets: [
          { startDate: boundary, tokens: 5 },
          ...dates.map((startDate, index) => ({ startDate, tokens: (index + 1) * 10 })),
        ],
      };

      const daily = buildTokenSeries(usage, "daily", now);
      assert.deepEqual(daily.slice(-3).map(({ key, tokens }) => [key, tokens]), [
        [dates[0], 10], [dates[1], 20], [dates[2], 30],
      ]);
      assert.equal(daily[0].key, firstDay);
      assert.equal(buildTokenSeries(usage, "cumulative", now).at(-1).value, 65);
      const weekly = buildTokenSeries(usage, "weekly", now);
      assert.equal(weekly.at(-1).key, weekKey);
      assert.equal(weekly.at(-1).value, 65);
      assert.equal(weekly.at(-2).value, 0);
    }
  } finally {
    if (previousTz === undefined) delete process.env.TZ;
    else process.env.TZ = previousTz;
  }
});

test("weekly token activity includes the first day when midnight is skipped", () => {
  const previousTz = process.env.TZ;
  process.env.TZ = "Africa/Cairo";
  try {
    const usage = { dailyUsageBuckets: [{ startDate: "2026-04-18", tokens: 100 }] };
    const week = buildTokenSeries(usage, "weekly", new Date(2026, 3, 24, 12)).at(-1);
    assert.equal(week.key, "2026-04-18:2026-04-24");
    assert.equal(week.value, 100);
  } finally {
    if (previousTz === undefined) delete process.env.TZ;
    else process.env.TZ = previousTz;
  }
});

test("usage rows expose actual daily records instead of invented monthly totals", () => {
  const usage = {
    dailyUsageBuckets: [
      { startDate: "bad", tokens: 10 },
      { startDate: "2026-07-28", tokens: 0 },
      { startDate: "2026-07-29", tokens: 20 },
      { startDate: "2026-07-30", tokens: 30 },
    ],
  };

  assert.deepEqual(normalizeUsageBuckets(usage).map((b) => [b.key, b.tokens]), [
    ["2026-07-28", 0],
    ["2026-07-29", 20],
    ["2026-07-30", 30],
  ]);
  assert.deepEqual(recentUsageRows(usage).map((row) => [row.key, row.tokens]), [
    ["2026-07-30", 30],
    ["2026-07-29", 20],
  ]);
});

test("remote-control helpers use server environment and protocol client fields", () => {
  const status = { environmentId: "env-real", status: "connected" };
  const client = {
    clientId: "client-1",
    displayName: "Work iPhone",
    deviceModel: "iPhone 15",
    deviceType: "phone",
    osVersion: "iOS 18",
    platform: "darwin",
  };

  assert.equal(environmentIdOf(status, { environmentId: "pair-env" }), "env-real");
  assert.equal(isRemoteControlEnabled(status), true);
  assert.deepEqual(listOfClients({ data: [client] }), [client]);
  assert.equal(clientIdOf(client), "client-1");
  assert.equal(formatClientTitle(client), "Work iPhone");
  assert.equal(formatClientDescription(client), "phone · iPhone 15 · iOS 18");
});

test("custom instructions use the config/value/write keyPath protocol", () => {
  assert.match(
    personalizationSource,
    /api\.rpc\("config\/value\/write", \{ keyPath: "instructions", value: instructions, mergeStrategy: "replace" \}\)/,
  );
  assert.doesNotMatch(personalizationSource, /\{ key: "instructions"/);
});
