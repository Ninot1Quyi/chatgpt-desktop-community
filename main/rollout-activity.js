const fs = require("node:fs");
const path = require("node:path");

function extractCommand(value) {
  if (!value) return "";
  try {
    const parsed = JSON.parse(value);
    if (parsed?.cmd) return parsed.cmd;
  } catch {}
  const match = String(value).match(/(?:["']cmd["']|cmd)\s*:\s*(["'`])((?:\\.|(?!\1)[\s\S])*)\1/);
  if (!match) return "";
  if (match[1] !== "\"") {
    return match[2].replace(new RegExp(`\\\\${match[1]}`, "g"), match[1]).replace(/\\\\/g, "\\");
  }
  try {
    return JSON.parse(`"${match[2]}"`);
  } catch {
    return "";
  }
}

function parseRolloutActivity(text) {
  const pending = new Map();
  for (const line of text.split("\n")) {
    if (!line) continue;
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    if (event.type !== "response_item") continue;
    const item = event.payload || {};
    if (item.type === "custom_tool_call" || item.type === "function_call") {
      pending.set(item.call_id, item);
    } else if (item.type === "custom_tool_call_output" || item.type === "function_call_output") {
      pending.delete(item.call_id);
    }
  }

  const item = [...pending.values()].at(-1);
  if (!item) return null;
  const command = extractCommand(item.input || item.arguments);
  if (command) {
    return {
      id: `rollout-${item.call_id}`,
      type: "commandExecution",
      command,
      status: "inProgress",
    };
  }
  return {
    id: `rollout-${item.call_id}`,
    type: "dynamicToolCall",
    tool: item.name || "tool",
    status: "inProgress",
  };
}

function resolveRollout(file, sessionsRoot) {
  if (typeof file !== "string" || file.includes("\0")) return null;
  const root = path.resolve(sessionsRoot);
  const resolved = path.resolve(file);
  if (!resolved.startsWith(`${root}${path.sep}`) || path.extname(resolved) !== ".jsonl") {
    return null;
  }
  return resolved;
}

async function readActivity(resolved) {
  const fd = await fs.promises.open(resolved, "r");
  try {
    const stat = await fd.stat();
    const size = Math.min(stat.size, 1024 * 1024);
    const start = stat.size - size;
    const buffer = Buffer.alloc(size);
    const { bytesRead } = await fd.read(buffer, 0, size, start);
    let text = buffer.toString("utf8", 0, bytesRead);
    if (start > 0) text = text.slice(text.indexOf("\n") + 1);
    return parseRolloutActivity(text);
  } finally {
    await fd.close();
  }
}

// A session can also be updated by another client while this window is idle.
// Collapse bursts of writes and never overlap reads of the same subscription.
function watchRolloutActivity(file, sessionsRoot, publish) {
  const resolved = resolveRollout(file, sessionsRoot);
  if (!resolved) return () => {};

  let stopped = false;
  let reading = false;
  let dirty = false;
  let timer;
  let last = null;
  async function refresh() {
    timer = null;
    dirty = false;
    reading = true;
    const item = await readActivity(resolved).catch(() => null);
    reading = false;
    if (stopped) return;
    if (JSON.stringify(item) !== JSON.stringify(last)) {
      last = item;
      publish(item);
    }
    if (dirty) schedule();
  }
  function schedule() {
    if (stopped) return;
    dirty = true;
    if (!reading && !timer) timer = setTimeout(refresh, 400);
  }

  let watcher;
  function watchStats() {
    fs.watchFile(resolved, { persistent: false, interval: 1000 }, schedule);
  }
  function fallback() {
    if (stopped || !watcher) return;
    watcher.close();
    watcher = null;
    // A rename can leave a native watch attached to the old inode.
    watchStats();
    schedule();
  }
  try {
    watcher = fs.watch(resolved, { persistent: false }, (event) => {
      if (event === "rename") fallback();
      else schedule();
    });
    watcher.on("error", fallback);
  } catch {
    // The server can announce a path before creating the session file.
    watchStats();
  }
  refresh();
  return () => {
    stopped = true;
    clearTimeout(timer);
    if (watcher) watcher.close();
    else fs.unwatchFile(resolved, schedule);
  };
}

function registerRolloutActivity(ipcMain, sessionsRoot) {
  const subscriptions = new WeakMap();
  ipcMain.on("rollout:watch", ({ sender }, { file, id }) => {
    const current = subscriptions.get(sender);
    if (!file && id !== current?.id) return;
    current?.close();
    if (!file) return;
    const stop = watchRolloutActivity(file, sessionsRoot, (item) => {
      if (!sender.isDestroyed()) sender.send("rollout:activity", { id, item });
    });
    function close() {
      stop();
      subscriptions.delete(sender);
      sender.removeListener("destroyed", close);
      sender.removeListener("did-navigate", close);
      sender.removeListener("render-process-gone", close);
    }
    subscriptions.set(sender, { id, close });
    sender.once("destroyed", close);
    sender.once("did-navigate", close);
    sender.once("render-process-gone", close);
  });
}

module.exports = { extractCommand, parseRolloutActivity, registerRolloutActivity };
