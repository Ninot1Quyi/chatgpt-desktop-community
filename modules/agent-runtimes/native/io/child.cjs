const { EventEmitter, invoke, allocate, Buffer } = require("./core.cjs");
const { lines } = require("./files.cjs");
const children = new Map();

function pipe() {
  return Object.assign(new EventEmitter(), { setEncoding() { return this; } });
}

function spawn(binary, args, options = {}) {
  const id = allocate();
  const input = Object.assign(pipe(), {
    writable: true,
    write(chunk) {
      try {
        if (this.writable && invoke("child.write", [id, String(chunk)])) return true;
        throw new Error("Input pipe is closed");
      } catch (error) {
        queueMicrotask(() => this.emit("error", error));
        return false;
      }
    },
    end(chunk) {
      if (chunk != null) this.write(chunk);
      this.writable = false;
      invoke("child.end", [id]);
    },
  });
  const child = Object.assign(new EventEmitter(), {
    exitCode: null, signalCode: null, killed: false, stdin: input, stdout: pipe(), stderr: pipe(),
    kill() {
      this.killed = invoke("child.kill", [id]);
      return this.killed;
    },
    unref() { invoke("child.unref", [id]); },
  });
  try {
    const env = options.env && Object.fromEntries(Object.entries(options.env)
      .filter(([,v]) => v !== undefined).map(([k,v]) => [k, String(v)]));
    child.pid = invoke("child.spawn", [id, binary, args, { ...options, env }]);
    children.set(id, child);
    queueMicrotask(() => child.emit("spawn"));
  } catch (e) {
    input.writable = false;
    queueMicrotask(() => {
      child.emit("error", e);
      child.emit("close", -1, null);
    });
  }
  return child;
}

function receive(event) {
  const child = children.get(event.child);
  if (!child) return;
  if (event.stream) {
    const pipe = child[event.stream];
    if (event.error) pipe.emit("error", new Error(event.error));
    else pipe.emit("data", event.data);
    return;
  }
  children.delete(event.child);
  child.stdin.writable = false;
  child.stdout.emit("end");
  child.stderr.emit("end");
  child.signalCode = child.killed ? "SIGTERM" : null;
  child.exitCode = child.killed ? null : event.code;
  child.emit("exit", child.exitCode, child.signalCode);
  child.emit("close", child.exitCode, child.signalCode);
}

function execFile(binary, args, options, callback) {
  if (typeof options === "function") { callback = options; options = {}; }
  const child = spawn(binary, args, options);
  let error;
  let stdout = "", stderr = "";
  const timer = options.timeout && setTimeout(() => {
    error = new Error("Command timed out");
    child.kill();
  }, options.timeout);
  for (const key of ["stdout", "stderr"]) {
    let bytes = 0;
    child[key].on("data", (data) => {
      bytes += Buffer.byteLength(data);
      if (error) return;
      if (bytes > (options.maxBuffer || 1024 * 1024)) {
        error = new Error("Command output is too large");
        child.kill();
      } else if (key === "stdout") stdout += data;
      else stderr += data;
    });
  }
  child.once("error", (e) => { error = e; });
  child.once("close", (code, signal) => {
    clearTimeout(timer);
    if (code !== 0) error ||= Object.assign(new Error("Command failed"), { code, signal });
    if (error) Object.assign(error, { stderr, stdout });
    callback(error || null, stdout, stderr);
  });
  child.stdin.end();
  return child;
}
function promisify(fn) {
  return (...args) => new Promise((resolve, reject) => {
    fn(...args, (error, stdout, stderr) => error ? reject(error) : resolve({ stdout, stderr }));
  });
}
function createInterface({ input }) {
  if (input.file) return lines(input.file);
  const reader = new EventEmitter();
  let rest = "";
  input.on("data", (chunk) => {
    const parts = (rest + chunk).split(/\r?\n/);
    rest = parts.pop();
    for (const line of parts) reader.emit("line", line);
  });
  input.on("end", () => {
    if (rest) reader.emit("line", rest);
    reader.emit("close");
  });
  return reader;
}
module.exports = { spawn, execFile, receive, promisify, createInterface };
