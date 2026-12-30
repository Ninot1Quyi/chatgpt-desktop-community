const fs = require("node:fs/promises");
const path = require("node:path");
const { AcpClient } = require("./kimi-acp.cjs");

// ACP reports reset times in the CLI's local zone, at the same minute
// precision as the dialog. Do not let Date.parse guess what "CST" means.
function resetTime(value) {
  const match = /^(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d) ([A-Z]{2,6}|[+-]\d\d:?\d\d)$/.exec(value);
  if (!match) return null;
  const [, year, month, day, hour, minute, zone] = match;
  const local = new Date(+year, month - 1, +day, +hour, +minute);
  if (local.getFullYear() !== +year || local.getMonth() !== month - 1 || local.getDate() !== +day
    || local.getHours() !== +hour || local.getMinutes() !== +minute) return null;
  if (zone === "UTC" || zone === "GMT" || /^[+-]/.test(zone)) {
    const offset = /^[+-]/.test(zone) ? zone : "Z";
    const date = new Date(value.slice(0, 16).replace(" ", "T") + ":00" + offset);
    return Number.isFinite(date.getTime()) ? date.toISOString() : null;
  }
  return local.toISOString();
}

// Only accept the complete account section of the built-in /usage command.
// The preceding session context percentage is unrelated to account quota.
function parseQuota(text) {
  const lines = text.trim().split(/\r?\n/);
  const start = lines.indexOf("### Quota");
  if (start < 0) return null;
  const groups = [];
  for (const line of lines.slice(start + 1)) {
    if (!line.trim()) continue;
    const heading = /^- \*\*([^*]+)\*\*$/.exec(line);
    if (heading) {
      groups.push({ name: heading[1], buckets: [] });
      continue;
    }
    const row = /^  - (.+?): (\d{1,3}(?:\.\d+)?)%(?: \(resets (.+)\))?$/.exec(line);
    if (!row || !groups.length || +row[2] > 100) return null;
    const bucket = { name: row[1], remaining: Math.round(+row[2]) };
    if (row[3]) {
      bucket.reset = resetTime(row[3]);
      if (!bucket.reset) return null;
    }
    groups.at(-1).buckets.push(bucket);
  }
  return groups.length && groups.every((group) => group.buckets.length) ? { groups } : null;
}

async function timed(promise, ms) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("Antigravity usage timed out")), ms);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

// One private, short-lived ACP connection per provider worker. Keep no
// completed readings here. The renderer owns the last displayed reading.
function createAntigravityUsage({
  directory, resolveBinary, readJson, Client = AcpClient, idleMs = 10000,
  startupMs = 6500, queryMs = 3500,
}) {
  const cwd = path.join(directory, "agent-runtimes", "quota");
  let current, unsupported, pending, identity, revision = 0;

  async function close(entry) {
    if (!entry || current !== entry) return;
    current = null;
    clearTimeout(entry.timer);
    entry.advertise(null);
    if (entry.client.child) await entry.client.close().catch(() => {});
  }

  function reset() {
    revision++;
    unsupported = pending = identity = null;
    return close(current);
  }

  // The signed-in label stays in this worker. A different account must
  // never inherit the previous account's authenticated connection.
  function login(label) {
    if (identity && identity !== label) reset();
    identity = label;
  }

  function touch(entry) {
    clearTimeout(entry.timer);
    if (current === entry && !entry.reading) {
      entry.timer = setTimeout(() => close(entry), idleMs);
      entry.timer.unref?.();
    }
  }

  async function open(entry) {
    await fs.mkdir(cwd, { recursive: true, mode: 0o700 });
    if (current !== entry) return false;
    const { client } = entry;
    client.start();
    const init = await client.initialize();
    if (!init?.agentCapabilities?._meta?.antigravity || current !== entry) return false;
    const { sessionId } = await client.createSession({ cwd });
    const event = await timed(entry.commands, 1000);
    // Never send an ordinary model prompt if the CLI lacks the built-in.
    return !!sessionId && event?.sessionId === sessionId && entry.supported;
  }

  function connect(binary) {
    if (current?.binary === binary && !current.client.exitError) return current;
    close(current);
    const entry = current = { binary };
    entry.commands = new Promise((resolve) => { entry.advertise = resolve; });
    entry.client = new Client({
      binary, cwd, label: "Antigravity",
      acpArgs: ["--disable-telemetry", "--include-default-customizations=false"],
      onUpdate(event) {
        const { sessionId, update } = event;
        if (update?.sessionUpdate === "available_commands_update") {
          entry.supported = Array.isArray(update.availableCommands) && update.availableCommands.some(
            (cmd) => cmd?.name === "usage" && /\bquota\b/i.test(cmd.description),
          );
          entry.advertise(event);
        }
        if (!entry.reading || sessionId !== entry.client.sessionId) return;
        if (update?.sessionUpdate === "agent_message_chunk" && update.content?.type === "text") {
          entry.text += update.content.text;
        }
      },
    });
    entry.ready = timed(open(entry), startupMs).catch(() => false).then((ok) => {
      if (current !== entry) return false;
      if (ok) touch(entry);
      else {
        // Stop probing an incompatible binary on each visibility tick.
        unsupported = binary;
        close(entry);
      }
      return ok;
    });
    return entry;
  }

  async function prepare() {
    const binary = resolveBinary();
    if (!binary || unsupported === binary) return false;
    const entry = connect(binary);
    touch(entry);
    return entry.ready;
  }

  async function query(binary, version) {
    if (binary && unsupported !== binary) {
      const entry = connect(binary);
      if (await entry.ready && current === entry && entry.supported) {
        const { client } = entry;
        clearTimeout(entry.timer);
        entry.reading = true;
        entry.text = "";
        try {
          const result = await timed(client.prompt(client.sessionId, "/usage"), queryMs);
          const data = result.stopReason === "end_turn" && parseQuota(entry.text);
          if (data && current === entry) return data;
          if (current === entry) unsupported = binary;
        } catch {
          // The process may have exited or the account may not expose quotas.
        } finally {
          entry.reading = false;
          entry.text = "";
          touch(entry);
        }
        close(entry);
      }
    }
    if (version !== revision) throw new Error("Antigravity account changed");
    return readJson();
  }

  function read() {
    const binary = resolveBinary();
    if (pending && pending.binary === binary) return pending.promise;
    if (pending) reset();
    const request = pending = { binary };
    const version = revision;
    request.promise = query(binary, version).then((result) => {
      if (version !== revision) throw new Error("Antigravity account changed");
      return result;
    }).finally(() => {
      if (pending === request) pending = null;
    });
    return request.promise;
  }

  return { prepare, read, login, reset };
}

module.exports = { createAntigravityUsage, parseQuota };
