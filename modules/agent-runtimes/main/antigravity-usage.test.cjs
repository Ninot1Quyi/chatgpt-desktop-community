const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { createAntigravityUsage, parseQuota } = require("./antigravity-usage.cjs");

function report(value) {
  return [
    "### Session", "- Context: 55 / 100 tokens (55%)", "", "### Quota",
    "- **Gemini Models**", "  - Weekly Limit Remaining: " + value + "% (resets 2027-01-30 16:04 CST)",
    "  - Five Hour Limit Remaining: 0% (resets 2027-01-05 04:30 UTC)",
    "- **Claude and GPT models**", "  - Weekly Limit Remaining: 100%",
  ].join("\r\n");
}

test("ACP quota excludes context usage and preserves model groups, zero and local reset times", () => {
  const actual = parseQuota(report(78));
  assert.deepEqual(actual, { groups: [
    { name: "Gemini Models", buckets: [
      { name: "Weekly Limit Remaining", remaining: 78, reset: new Date(2027, 0, 30, 16, 4).toISOString() },
      { name: "Five Hour Limit Remaining", remaining: 0, reset: "2027-01-05T04:30:00.000Z" },
    ] },
    { name: "Claude and GPT models", buckets: [{ name: "Weekly Limit Remaining", remaining: 100 }] },
  ] });
  const offset = parseQuota(report(5).replace("CST", "+05:30"));
  assert.equal(offset.groups[0].buckets[0].reset, "2027-01-30T10:34:00.000Z");
  for (const text of [
    "### Session\n- Context: 1 / 1 (100%)", "### Quota\n- **Empty**", report(101), report(-3),
    report(5).replace("01-30", "02-31"), report(5).replace("0% (resets", "N/A (resets"),
    report(5) + "\n  - Daily: 4 calls", report(5).replace("CST", "unknown zone"),
  ]) assert.equal(parseQuota(text), null);
});

async function fixture(t, options = {}) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "community-usage-test-"));
  const calls = { clients: [], json: 0, reads: 0, closed: 0, allowed: true };
  class Client {
    constructor({ onUpdate, acpArgs, cwd }) {
      assert.equal(cwd, path.join(directory, "agent-runtimes", "quota"));
      assert.ok(acpArgs.includes("--include-default-customizations=false"));
      this.update = (update, sessionId = this.sessionId) => onUpdate({ sessionId, update });
      calls.clients.push(this);
    }
    start() { this.child = {}; }
    async initialize() { return { agentCapabilities: { _meta: { antigravity: { tier: true } } } }; }
    advertise(allowed) {
      this.update({
        sessionUpdate: "available_commands_update",
        availableCommands: [{ name: "usage", description: allowed ? "Show account quota" : "Other command" }],
      });
    }
    async createSession() {
      this.sessionId = "isolated";
      this.advertise(calls.allowed);
      return { sessionId: this.sessionId };
    }
    async prompt(sessionId, command) {
      assert.equal(sessionId, "isolated");
      assert.equal(command, "/usage");
      calls.reads++;
      calls.started?.resolve();
      await calls.gate?.promise;
      const text = calls.text ?? report(83 - calls.reads);
      for (const [chunk, id] of [["private", "another"], [text.slice(0, 8)], [text.slice(8)]]) {
        this.update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: chunk } }, id);
      }
      return { stopReason: "end_turn" };
    }
    async close() { calls.closed++; }
  }
  const service = createAntigravityUsage({
    directory, resolveBinary: () => "agy", Client,
    readJson: async () => ({ groups: [], fallback: ++calls.json }), ...options,
  });
  t.after(async () => {
    await service.reset();
    await fs.rm(directory, { recursive: true, force: true });
  });
  return { service, calls };
}

test("quota prewarm never reads usage, only overlapping calls share a reading", async (t) => {
  const { service, calls } = await fixture(t);
  await Promise.all([service.prepare(), service.prepare()]);
  assert.equal(calls.reads, 0);
  const first = service.read();
  assert.equal(first, service.read());
  assert.equal((await first).groups[0].buckets[0].remaining, 82);
  assert.equal((await service.read()).groups[0].buckets[0].remaining, 81);
  assert.equal(calls.clients.length, 1);
  assert.equal(calls.json, 0);
  calls.clients[0].advertise(false);
  assert.equal((await service.read()).fallback, 1);
  assert.equal(calls.reads, 2);
});

test("unsupported commands and partial replies use the JSON CLI without caching its answer", async (t) => {
  const { service, calls } = await fixture(t);
  calls.allowed = false;
  assert.equal(await service.prepare(), false);
  assert.equal((await service.read()).fallback, 1);
  assert.equal((await service.read()).fallback, 2);
  assert.equal(calls.reads, 0);
  assert.equal(calls.clients.length, 1);
  await service.reset();
  calls.allowed = true;
  calls.text = report(72) + "\n  - Failed: ?";
  assert.equal((await service.read()).fallback, 3);
  assert.equal(calls.reads, 1);
  assert.equal(calls.closed, 2);
});

test("changing accounts discards an in-flight usage reply and starts a fresh connection", async (t) => {
  const { service, calls } = await fixture(t);
  service.login("first");
  calls.gate = Promise.withResolvers();
  calls.started = Promise.withResolvers();
  const pending = service.read();
  await calls.started.promise;
  service.login("first");
  assert.equal(calls.closed, 0);
  service.login("second");
  calls.gate.resolve();
  await assert.rejects(pending, /account changed/);
  assert.equal(calls.closed, 1);
  assert.equal((await service.read()).groups[0].buckets[0].remaining, 81);
  assert.equal(calls.clients.length, 2);
  assert.equal(calls.json, 0);
});

test("slow ACP reads fall back, idle clients exit and launched queries outlive the idle timer", async (t) => {
  const { service, calls } = await fixture(t, { idleMs: 15, queryMs: 50 });
  await service.prepare();
  await new Promise((resolve) => setTimeout(resolve, 35));
  assert.equal(calls.closed, 1);
  calls.gate = Promise.withResolvers();
  const reading = await service.read();
  assert.equal(reading.fallback, 1);
  assert.equal(calls.reads, 1);
  assert.equal(calls.closed, 2);
  calls.gate.resolve();
});
