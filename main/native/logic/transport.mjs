// Only bundled application code runs in this context. Browser tabs have no
// references to the store, dispatcher, or host functions.
const listeners = new Map();
const pending = new Map();
const timers = new Map();
let sequence = 0;

export function post(event) {
  nativeSend(JSON.stringify(event));
}

export const host = {
  on(channel, fn) {
    if (!listeners.has(channel)) listeners.set(channel, new Set());
    listeners.get(channel).add(fn);
  },
  removeListener(channel, fn) {
    listeners.get(channel)?.delete(fn);
  },
  send(channel, ...args) {
    post({ channel, args });
  },
  invoke(channel, ...args) {
    return new Promise((resolve, reject) => {
      const id = ++sequence;
      pending.set(id, { resolve, reject });
      post({ channel, args, id });
    });
  },
};

export function receive(message) {
  if (message.channel) {
    for (const fn of listeners.get(message.channel) || []) fn(message.data);
  } else {
    const item = pending.get(message.id);
    if (!item) return;
    pending.delete(message.id);
    if (message.error) item.reject(new Error(message.error));
    else item.resolve(message.data);
  }
}

export function tick() {
  const now = Date.now();
  for (const [id, timer] of timers) {
    if (now < timer.at) continue;
    timers.delete(id);
    timer.callback(...timer.args);
  }
}

export function nextTimer() {
  let time = Infinity;
  for (const timer of timers.values()) time = Math.min(time, timer.at);
  return Number.isFinite(time) ? Math.max(0, time - Date.now()) : -1;
}

const storage = new Map();
const styles = {};
const classes = new Set();
export const appearance = { styles, classes };
const document = {
  documentElement: {
    classList: {
      toggle(name, value) { if (value) classes.add(name); else classes.delete(name); },
    },
    style: {
      setProperty: (key, value) => { styles[key] = value; },
      removeProperty: (key) => { delete styles[key]; },
    },
  },
  addEventListener(name, fn) { host.on("document:" + name, fn); },
  removeEventListener(name, fn) { host.removeListener("document:" + name, fn); },
};

Object.assign(globalThis, {
  window: globalThis,
  document,
  addEventListener(name, fn) { host.on("window:" + name, fn); },
  removeEventListener(name, fn) { host.removeListener("window:" + name, fn); },
  crypto: {
    randomUUID: nativeUUID,
    subtle: {
      async digest(algorithm, bytes) {
        if (algorithm !== "SHA-256") throw new Error("Unsupported digest");
        return Uint8Array.from(nativeDigest(Array.from(new Uint8Array(bytes)))).buffer;
      },
    },
  },
  confirm: nativeConfirm,
  TextEncoder: class {
    encode(text) {
      const bytes = unescape(encodeURIComponent(text));
      return Uint8Array.from(bytes, (ch) => ch.charCodeAt(0));
    }
  },
  localStorage: {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, String(value)),
    removeItem: (key) => storage.delete(key),
  },
  setTimeout(callback, delay, ...args) {
    const id = ++sequence;
    timers.set(id, { callback, at: Date.now() + (Number(delay) || 0), args });
    return id;
  },
  clearTimeout(id) { timers.delete(id); },
  queueMicrotask(fn) { Promise.resolve().then(fn); },
  console: Object.fromEntries(["info", "log", "warn", "error", "debug"].map((level) =>
    [level, () => post({ channel: "diagnostics:renderer-log", args: [{ level, event: "logic_" + level }] })])),
});
for (const [key, value] of Object.entries(JSON.parse(nativePrefs()))) {
  storage.set(key, JSON.stringify(value));
}
