const { allocate, invoke, EventEmitter, Buffer } = require("./core.cjs");

class URL {
  constructor(value, base) { Object.assign(this, invoke("url", [String(value), base && String(base)])); }
  toString() { return this.href; }
}
function encode(input) {
  return encodeURIComponent(String(input)).replace(/%20/g, "+")
    .replace(/[!'()~]/g, (s) => "%" + s.charCodeAt(0).toString(16).toUpperCase());
}
class URLSearchParams {
  constructor(data) {
    this.value = Object.entries(data).map(([key, value]) => encode(key) + "=" + encode(value)).join("&");
  }
  toString() { return this.value; }
}
class AbortSignal extends EventEmitter {
  aborted = false;
  static timeout(ms) {
    const controller = new AbortController();
    controller.signal.timer = setTimeout(() => controller.abort(), ms);
    return controller.signal;
  }
}
class AbortController {
  signal = new AbortSignal();
  abort() {
    if (this.signal.aborted) return;
    this.signal.aborted = true;
    this.signal.emit("abort");
  }
}

const pending = new Map();
function receive({ task, transfer, data, error }) {
  const id = task || transfer;
  const bytes = transfer && nativeTakeBytes();
  const job = pending.get(id);
  if (job) {
    pending.delete(id);
    if (error) job.reject(new Error(error));
    else job.resolve(transfer ? bytes : data);
  }
}
async function fetch(url, options = {}) {
  const token = allocate();
  const signal = options.signal;
  let active = token;
  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    clearTimeout(signal?.timer);
    signal?.removeListener("abort", abort);
    invoke("http.close", [token]);
  }
  function abort() {
    receive({ task: active, error: "Request aborted" });
    close();
  }
  function task(id, op, args) {
    if (signal?.aborted || closed) throw new Error("Request aborted");
    active = id;
    invoke(op, args);
    return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
  }
  signal?.once("abort", abort);
  const method = (options.method || "GET").toUpperCase();
  let metadata;
  try {
    metadata = await task(token, "http.open", [token, {
      url: String(url), method, redirect: options.redirect, headers: options.headers,
      body: options.body == null ? null : String(options.body),
    }]);
  } catch (error) { close(); throw error; }

  const body = {
    async read() {
      if (closed) return { done: true };
      try {
        const id = allocate();
        const value = await task(id, "http.read", [token, id]);
        if (value.byteLength) return { done: false, value };
        close();
        return { done: true };
      } catch (error) { close(); throw error; }
    },
    async cancel() { close(); },
    getReader() { return this; },
    async *[Symbol.asyncIterator]() {
      try {
        while (true) {
          const { done, value } = await this.read();
          if (done) break;
          yield value;
        }
      } finally { close(); }
    },
  };
  async function collect(limit) {
    const chunks = [];
    let length = 0;
    for await (const part of body) {
      length += part.byteLength;
      if (length > limit) throw new Error("Response is too large");
      chunks.push(part);
    }
    return Buffer.concat(chunks, length);
  }
  if (method === "HEAD") close();
  return {
    body,
    status: metadata.status,
    statusText: metadata.statusText,
    ok: metadata.status >= 200 && metadata.status < 300,
    headers: { get: (key) => metadata.headers[key.toLowerCase()] ?? null },
    async text() { return (await collect(16 * 1024 * 1024)).toString(); },
    async json() { return JSON.parse(await this.text()); },
    async arrayBuffer() { return (await collect(64 * 1024 * 1024)).buffer; },
  };
}
Object.assign(globalThis, { fetch, AbortSignal, AbortController, URL, URLSearchParams });
module.exports = { receive };
