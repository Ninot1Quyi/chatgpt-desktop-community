// The provider context loads a single embedded bundle. No network
// response, plugin file or browser page is evaluated in this context.
let sequence = 0;
const allocate = () => ++sequence;
const empty = new Uint8Array();
function invoke(op, args, bytes = empty) {
  const result = JSON.parse(nativeCall(op, JSON.stringify(args), bytes));
  if (result.error) throw Object.assign(new Error(result.error), { code: result.code });
  return result.value;
}
const info = invoke("system", []);
const timers = new Set();
function later(fn, delay = 0, ...args) {
  const timer = {
    refresh() {
      this.due = Date.now() + Math.max(0, Number(delay) || 0);
      timers.add(this);
      return this;
    },
    unref() { return this; },
    run() { fn(...args); },
  };
  return timer.refresh();
}
function tick() {
  const now = Date.now();
  for (const timer of [...timers]) {
    if (timer.due <= now && timers.delete(timer)) timer.run();
  }
}
function next() {
  let min = 3600000;
  const now = Date.now();
  for (const timer of timers) min = Math.min(min, timer.due - now);
  return Math.max(0, Math.ceil(min));
}

class EventEmitter {
  #listeners = new Map();
  on(event, fn) {
    if (!this.#listeners.has(event)) this.#listeners.set(event, new Set());
    this.#listeners.get(event).add(fn);
    return this;
  }
  once(event, fn) {
    const wrap = (...args) => {
      this.removeListener(event, wrap);
      fn(...args);
    };
    wrap.listener = fn;
    return this.on(event, wrap);
  }
  removeListener(event, fn) {
    const entries = this.#listeners.get(event);
    if (entries) for (const f of entries) if (f === fn || f.listener === fn) entries.delete(f);
    return this;
  }
  emit(event, ...args) {
    const list = [...(this.#listeners.get(event) || [])];
    for (const fn of list) fn(...args);
    return list.length > 0;
  }
}

class Buffer extends Uint8Array {
  static from(data, encoding) {
    if (typeof data === "string") {
      invoke("decode", [data, encoding]);
      data = nativeTakeBytes();
    }
    if (ArrayBuffer.isView(data)) return new Buffer(data.buffer, data.byteOffset, data.byteLength);
    return new Buffer(data);
  }
  static byteLength(value) { return Buffer.from(value).byteLength; }
  static concat(parts, size = parts.reduce((n, p) => n + p.length, 0)) {
    const bytes = new Buffer(size);
    let at = 0;
    for (const part of parts) { bytes.set(part, at); at += part.byteLength; }
    return bytes;
  }
  toString(encoding) { return invoke("encode", [encoding], this); }
}

const os = {
  tmpdir: () => info.temp, homedir: () => info.home, type: () => info.type,
  hostname: () => info.hostname, release: () => info.release, arch: () => info.arch,
};
const crypto = {
  randomUUID: nativeUUID,
  randomBytes(size) {
    invoke("random", [size]);
    return Buffer.from(nativeTakeBytes());
  },
  createHash(algorithm) {
    // The shared downloader hashes the completed file. Pass its path back
    // to Rust once so even large CLI payloads stay out of the JS heap.
    let source;
    return {
      update(input) {
        if (!input?.digestFile || source) throw new Error("Expected one local download");
        source = input.digestFile;
        return this;
      },
      digest(format) {
        if (!source || format !== "hex") throw new Error("Expected a local release digest");
        return invoke("fs.digest", [source, algorithm]);
      },
    };
  },
};

Object.assign(globalThis, {
  process: { pid: info.pid, arch: info.arch, env: info.env, cwd: () => info.cwd },
  console: { log() {}, warn() {}, info() {}, error() {} },
  Buffer,
  setTimeout: later,
  clearTimeout: (id) => timers.delete(id),
  setImmediate: (fn, ...args) => later(fn, 0, ...args),
  queueMicrotask: (fn) => Promise.resolve().then(fn),
});

module.exports = { allocate, invoke, next, tick, info, EventEmitter, Buffer, os, crypto };
