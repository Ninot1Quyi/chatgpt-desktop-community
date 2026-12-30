// Optional CLI integrations run on a separate Rust worker. Only bundled
// provider code can call this context's host functions.
const { listen, write, unpackZstd } = require("@modules/agent-runtimes/native-io");
const os = require("node:os");
const { EventEmitter } = require("node:events");
const { registerAgentRuntimeHandlers, createManagedCodex } = require("@modules/agent-runtimes");
const host = require("@modules/agent-runtime-host");
const { normalizeKimiWebProfile, fetchAvatarDataUrl } = require("@modules/agent-runtimes/web-profile");

const senders = new Map();
const handlers = new Map();

const broadcast = (channel, data) => write({ channel, data });
let settings, initialized = false, busy = false;
const disconnected = () => ({ status: "not_connected", profile: null });
async function login(raw) {
  const normalized = normalizeKimiWebProfile(raw);
  if (!normalized) return disconnected();
  const avatar = await fetchAvatarDataUrl(normalized.avatarUrl, {
    fetch: (url, options) => fetch(url, { ...options, redirect: "error", signal: AbortSignal.timeout(8000) }),
  });
  if (avatar) Object.assign(normalized.profile, { avatar, avatarSource: "service" });
  return { status: "connected", profile: normalized.profile, error: null };
}
function senderFor(owner) {
  if (senders.has(owner)) return senders.get(owner);
  const sender = new EventEmitter();
  sender.id = owner;
  sender.runs = new Set();
  sender.isDestroyed = () => senders.get(owner) !== sender;
  sender.send = (channel, data) => {
    if (!sender.isDestroyed()) write({ owner, channel, data });
  };
  senders.set(owner, sender);
  return sender;
}

async function disconnect(owner) {
  const sender = senders.get(owner);
  if (!sender) return;
  senders.delete(owner);
  sender.emit("destroyed");
  await Promise.allSettled([...sender.runs].map((runId) =>
    handlers.get("agent-runtime:cancel")({ sender }, { runId })));
}
console.log = console.info = console.warn = () => {};

function init({ directory, binary }) {
  const home = os.homedir();
  const managed = createManagedCodex({
    directory, host, fetchImpl: fetch, pinned: !!process.env.CODEX_CLI_PATH,
  });
  managed.choose(binary);
  const runtimes = registerAgentRuntimeHandlers({
    homePath: home, directory, host, downloadFetch: fetch, unpackZstd,
    handle: (name, fn) => handlers.set(name, fn),
    providerSettings: () => settings,
    prepareCodex: () => managed.ensure(binary),
    webProfile: { disconnected, login },
    updates: {
      supports: (agent) => agent !== "codex",
      managed, fetchImpl: fetch, codexBusy: () => busy,
      codexBinary: () => managed.selected || binary,
      publish: (data) => broadcast("provider:changed", data),
      cliProgress: (runtime, detail) => broadcast("agent-runtime:cli-progress", { runtime, detail }),
    },
  });
  handlers.set("provider:check-due", runtimes.checkDue);
  initialized = true;
}

async function onMessage({ id, channel, args, config, owner }) {
  try {
    if (!Number.isSafeInteger(owner) || owner < 1) throw new Error("Invalid window");
    if (channel === "disconnect") return await disconnect(owner);
    busy = config.busy;
    settings = config.settings?.["community.providers"];
    if (!initialized) init(config);
    const handler = handlers.get(channel);
    if (!handler || !/^(agent-runtime:|provider:|(?:claude|kimi|antigravity)-history:)/.test(channel)) {
      throw new Error("Unknown provider operation");
    }
    if (channel === "provider:upgrade") {
      // The helper can have gone idle while the user read the version list.
      const active = handlers.get("provider:status")();
      if (!active[args[0]]) await handlers.get("provider:check")();
    }
    const sender = senderFor(owner);
    const run = channel === "agent-runtime:send" && args[0]?.runId;
    if (run) sender.runs.add(run);
    try {
      const data = await handler({ sender, roots: config.roots, profile: config.webProfile, login: config.login }, ...args);
      write({ id, data });
    } finally {
      if (run) sender.runs.delete(run);
    }
  } catch (error) {
    write({ id, error: String(error.message || error) });
  }
}

listen(onMessage, async () => {
  await Promise.allSettled([...senders.keys()].map(disconnect));
});
