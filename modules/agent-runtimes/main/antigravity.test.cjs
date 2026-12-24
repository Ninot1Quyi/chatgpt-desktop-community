const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");
const { parseModels, parseUsage, listAntigravitySessions, readAntigravitySession, runAntigravity } = require("./antigravity.cjs");
const { validateRun, getExternalAuthStatus, startExternalLogin } = require("./index.cjs");

const sessionId = "12345678-1234-1234-1234-123456789abc";
const row = { sessionId, title: "Example", cwd: "/project", updatedAt: "2026-09-01T02:00:00Z" };
const modelId = "claude-sonnet-5-5-medium";
const selected = { variants: { medium: modelId } };

function fixture({ toolOnly = false, replayPrompt = "previous", stopReason = "end_turn", args: expected = ["acp"] } = {}) {
  const calls = [];
  function spawnImpl(binary, args) {
    assert.equal(binary, "agy");
    assert.deepEqual(args, expected);
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
      exitCode: null, signalCode: null,
    });
    child.stdin.on("finish", () => {
      child.exitCode = 0;
      child.emit("exit", 0);
    });
    const send = (data) => child.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...data }) + "\n");
    const chunk = (sessionUpdate, text) => send({
      method: "session/update", params: { sessionId, update: { sessionUpdate, content: { type: "text", text } } },
    });
    child.stdin.on("data", (data) => {
      const { method, params, id } = JSON.parse(data);
      calls.push({ method, params });
      let result = {};
      if (method === "session/list") result = params.cursor ? { sessions: [row] } : { sessions: [], nextCursor: "next" };
      if (method === "session/load") {
        for (const text of [replayPrompt].flat()) {
          chunk("user_message_chunk", text);
          chunk("agent_message_chunk", "answer");
        }
      }
      if (["session/load", "session/resume", "session/new"].includes(method)) {
        result = { sessionId, models: { currentModelId: modelId, availableModels: [{ modelId }] } };
      }
      if (method === "session/prompt") {
        chunk("user_message_chunk", params.prompt[0].text);
        if (toolOnly) {
          send({ method: "session/update", params: { sessionId, update: {
            sessionUpdate: "tool_call", toolCallId: "read", kind: "read", status: "completed",
          } } });
        } else {
          chunk("agent_message_chunk", "hello");
          chunk("agent_message_chunk", " world");
        }
        result = { stopReason };
      }
      send({ id, result });
    });
    return child;
  }
  return { binary: "agy", cwd: row.cwd, selected, calls, spawnImpl };
}

test("Antigravity verifies imported history before sending just the current question", async () => {
  const request = {
    sessionId, effort: "medium", prompt: "next", latestOnly: true, handoff: true,
    nativeHistory: [{ user: "previous", reply: "answer" }],
  };
  const client = fixture();
  const events = [];
  const result = await runAntigravity(request, { ...client, onUpdate: (event) => events.push(event) });
  assert.deepEqual(events[0], { handoffReady: true });
  assert.deepEqual(client.calls.find((call) => call.method === "session/prompt").params.prompt,
    [{ type: "text", text: "next" }]);
  assert.equal(result.turnCount, 2);
  assert.equal(result.turns.length, 1);
  const mismatch = fixture({ replayPrompt: "a different question" });
  await assert.rejects(runAntigravity(request, { ...mismatch, onUpdate: (e) => events.push(e) }), /verification failed/);
  assert.equal(events.filter((event) => event.handoffReady).length, 1);
  assert.equal(mismatch.calls.some((call) => call.method === "session/prompt"), false);
});

test("Antigravity groups only explicit effort variants and never infers the provider from Claude", () => {
  const models = parseModels([
    "Fetching available models...",
    "gemini-neon-xhigh\tGemini Neon (XHigh)",
    "gemini-neon-low\tGemini Neon (Low)",
    "orchestrator-neon\tOrchestrator (Neon)",
    "claude-sonnet-5-5-medium\tClaude Sonnet 5.5 (Medium)",
    "claude-sonnet-5-5-high\tClaude Sonnet 5.5 (High)",
  ].join("\r\n"));
  assert.deepEqual(models.map((m) => m.displayName), ["Gemini Neon", "Orchestrator (Neon)", "Claude Sonnet 5.5"]);
  assert.deepEqual(models[0].efforts, ["low", "xhigh"]);
  assert.equal(models[1].variants[""], "orchestrator-neon");
  assert.equal(models[2].variants.medium, modelId);
  const catalog = {
    antigravity: { available: true, label: "Antigravity", models },
    claude: { available: true, label: "Claude Code", models: [{ model: "sonnet" }] },
  };
  assert.throws(() => validateRun({ runtime: "claude", model: models[2].model }, catalog), /does not belong/);
  assert.throws(() => validateRun({ runtime: "antigravity", model: models[2].model, sessionId: "claude:" + sessionId }, catalog), /Invalid/);
});

test("Antigravity is opt-in, missing CLI is not a login and only agy handles authentication", async () => {
  assert.ok(!require("../providers.json").antigravity.enabledByDefault);
  const host = {
    resolveKimiBinary: () => assert.fail(), resolveClaudeBinary: () => assert.fail(),
    resolveAntigravityBinary: () => null, startLogin: (input) => input,
  };
  const auth = await getExternalAuthStatus({ host, providers: ["antigravity"] });
  assert.deepEqual(auth.antigravity, { loggedIn: false, missing: true });
  host.resolveAntigravityBinary = () => "agy";
  assert.deepEqual(startExternalLogin("antigravity", { host }), { runtime: "antigravity", binary: "agy", args: ["login"] });
});

test("Antigravity keeps Gemini and third party quota buckets separate", () => {
  const groups = ["Gemini Models", "Claude and GPT models"].map((name, i) => ({
    name, buckets: [{ id: name, remaining_fraction: i * 0.5 }, { id: "unknown" }],
  }));
  const usage = parseUsage({ command: { data: { groups } } });
  assert.deepEqual(usage.map((g) => [g.name, g.buckets[0].remaining]), [["Gemini Models", 0], ["Claude and GPT models", 50]]);
  assert.ok(usage.every((g) => g.buckets.length === 1));
});

test("Antigravity pages native history, replays once, and skips unchanged versions", async () => {
  const id = "antigravity:" + sessionId;
  const { sessions } = await listAntigravitySessions(fixture());
  assert.equal(sessions[0].id, id);
  assert.equal(sessions[0].cwd, row.cwd);
  const replay = await readAntigravitySession(fixture(), id);
  assert.equal(replay.turns[0].items[1].text, "answer");
  const options = fixture();
  const check = await readAntigravitySession(options, id, replay.version);
  assert.ok(check.unchanged);
  assert.ok(!options.calls.some((c) => c.method === "session/load"));
  assert.throws(() => readAntigravitySession(fixture(), "claude:" + sessionId), /Invalid/);
});

test("a changed Antigravity timestamp permits verification of the whole imported prefix before resuming", async () => {
  const id = "antigravity:" + sessionId;
  const options = fixture({ replayPrompt: ["first", "correction", "continue"] });
  const replay = await readAntigravitySession(options, id, sessionId + ":older");
  assert.equal(replay.turnCount, 3);
  assert.deepEqual(replay.turns.map((t) => t.items[0].content[0].text), ["first", "correction", "continue"]);
  assert.equal(options.calls.filter((call) => call.method === "session/load").length, 1);
});

test("Antigravity selects exact ACP model, preserves turn identity on resume, never streams replay", async () => {
  for (const resume of [false, true]) {
    const options = fixture();
    const events = [];
    const result = await runAntigravity({
      sessionId, prompt: "continue", effort: "medium", permission: "ask", nativeCount: 1,
      nativeVersion: resume ? sessionId + ":" + row.updatedAt : "stale",
    }, { ...options, onUpdate: (event) => events.push(event) });
    assert.equal(result.thread.id, "antigravity:" + sessionId);
    assert.equal(result.turnCount, 2);
    assert.equal(result.turns.length, resume ? 1 : 2);
    assert.equal(result.turns.at(-1).id, "antigravity-turn:1");
    assert.equal(result.turns.at(-1).items[0].content[0].text, "continue");
    assert.equal(result.turns.at(-1).items[1].text, "hello world");
    assert.equal(events.length, 2);
    assert.equal(options.calls.find((c) => c.method === "session/set_model").params.modelId, modelId);
    assert.equal(options.calls.find((c) => c.method === "session/set_mode").params.modeId, "default");
    assert.equal(options.calls.some((c) => c.method === "session/resume"), resume);
  }
});

test("Antigravity sends repeated prompts to the same session and recovers the steered tail", async () => {
  const messages = ["review", "first correction", "second correction"];
  const options = fixture({ replayPrompt: ["previous", ...messages] });
  let requests;
  let steering;
  const result = await runAntigravity({
    sessionId, prompt: messages[0], effort: "medium", nativeCount: 1, latestOnly: true,
    nativeVersion: sessionId + ":" + row.updatedAt,
  }, {
    ...options,
    onSteering(fn) {
      steering = fn;
      if (fn) requests = messages.slice(1).map(fn);
    },
  });
  assert.equal(steering, null);
  assert.deepEqual(await Promise.all(requests), [true, true]);
  assert.equal(result.steerCount, 2);
  assert.equal(result.turnCount, 4);
  assert.deepEqual(result.turns.map((t) => t.items[0].content[0].text), messages);
  const calls = options.calls.filter((c) => c.method === "session/prompt");
  assert.deepEqual(calls.map((c) => c.params.prompt[0].text), messages);
  assert.ok(calls.every((c) => c.params.sessionId === sessionId));
  assert.equal(options.calls.filter((c) => c.method === "initialize").length, 1);
});

test("Antigravity launches with the project's extra roots on new, load and fast resume", async () => {
  for (const method of ["session/new", "session/load", "session/resume"]) {
    const options = fixture({ args: ["acp", "--add-dir", "/back end", "--add-dir", "/shared"] });
    await runAntigravity({
      sessionId: method === "session/new" ? undefined : sessionId,
      prompt: "continue", effort: "medium", nativeCount: 1,
      nativeVersion: method === "session/resume" ? sessionId + ":" + row.updatedAt : "stale",
      additionalDirectories: ["/unrelated"],
    }, { ...options, additionalDirectories: ["/back end", "/shared"] });
    assert.equal(options.calls.find((c) => c.method === method).params.cwd, row.cwd);
    assert.deepEqual(options.calls.find((c) => c.method === "session/prompt").params.prompt,
      [{ type: "text", text: "continue" }]);
  }
});

test("Antigravity recovers one missing reply on the original connection without resending", async () => {
  const options = fixture({ toolOnly: true, replayPrompt: "review" });
  const events = [];
  const result = await runAntigravity({ prompt: "review", effort: "medium", latestOnly: true },
    { ...options, onUpdate: (event) => events.push(event) });
  assert.equal(events[0].createdSessionId, sessionId);
  assert.equal(events.length, 2);
  assert.equal(result.turns.length, 1);
  assert.deepEqual(result.turns[0].items.map((item) => item.type), ["userMessage", "dynamicToolCall", "agentMessage"]);
  assert.equal(result.turns[0].items.at(-1).text, "answer");
  assert.equal(options.calls.filter((call) => call.method === "session/prompt").length, 1);
  assert.equal(options.calls.filter((call) => call.method === "session/load").length, 1);
});

test("Antigravity does not attach a different reply or replay cancelled or complete turns", async () => {
  for (const [mode, status] of [["unrelated", "failed"], ["cancelled", "interrupted"], ["normal", "completed"]]) {
    const options = fixture({ toolOnly: mode !== "normal", stopReason: mode === "cancelled" ? mode : "end_turn" });
    const result = await runAntigravity({ prompt: "review", effort: "medium" }, options);
    const latest = result.turns.at(-1);
    assert.equal(latest.status, status);
    assert.equal(latest.items.some((item) => item.text === "answer"), false);
    assert.equal(options.calls.filter((call) => call.method === "session/load").length, mode === "unrelated" ? 1 : 0);
    assert.equal(options.calls.filter((call) => call.method === "session/prompt").length, 1);
  }
});

test("Antigravity fails before sending if the requested model disappeared from ACP", async () => {
  const options = fixture();
  options.selected = { variants: { medium: "missing" } };
  await assert.rejects(runAntigravity({ prompt: "do not send", effort: "medium" }, options), /Model unavailable/);
  assert.ok(!options.calls.some((c) => c.method === "session/prompt"));
});
