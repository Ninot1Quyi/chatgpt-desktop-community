const { allocate, invoke, info, Buffer } = require("./core.cjs");
const path = { sep: info.sep };
for (const name of ["isAbsolute", "normalize", "dirname", "relative", "extname"]) {
  path[name] = (...args) => invoke("path." + name, args.slice(0, name === "relative" ? 2 : 1));
}
path.basename = (file, suffix) => {
  const name = invoke("path.basename", [file]);
  return suffix && name.endsWith(suffix) ? name.slice(0, -suffix.length) : name;
};
for (const name of ["join", "resolve"]) path[name] = (...args) => invoke("path." + name, args);
path.posix = path.win32 = path;

function attrs(data) {
  return Object.assign(data, {
    isDirectory: () => data.dir,
    isFile: () => data.file,
    isSymbolicLink: () => data.link,
  });
}
function stat(name, file, options) {
  try { return attrs(invoke("fs." + name, [file])); }
  catch (error) {
    if (options?.throwIfNoEntry === false && error.code === "ENOENT") return undefined;
    throw error;
  }
}
const watchers = new Map();
function watch(dir, callback) {
  const token = allocate();
  invoke("fs.watch", [dir, token]);
  watchers.set(token, callback);
  return { close() {
    watchers.delete(token);
    invoke("fs.close", [token]);
  } };
}
function notify({ watch, name }) { watchers.get(watch)?.("change", name); }

function open(file, flags, options) {
  const id = allocate();
  invoke("fs.open", [file, id, flags, options]);
  return {
    async stat() { return attrs(invoke("fs.fstat", [id])); },
    async readFile() { return invoke("fs.fread", [id]); },
    async writeFile(data) { invoke("fs.fwrite", [id], Buffer.from(data)); },
    async sync() { invoke("fs.fsync", [id]); },
    async close() { invoke("fs.close", [id]); },
  };
}
const operations = {
  stat: (file, options) => stat("stat", file, options),
  lstat: (file, options) => stat("lstat", file, options),
  readFile(file, encoding) {
    if (encoding) return invoke("fs.read", [file]);
    invoke("fs.readBinary", [file]);
    return Buffer.from(nativeTakeBytes());
  },
  writeFile(file, data, options) { invoke("fs.write", [file, options], Buffer.from(data)); },
  readdir(dir, options) {
    const entries = invoke("fs.readdir", [dir]);
    return options?.withFileTypes ? entries.map(attrs) : entries.map((e) => e.name);
  },
};
for (const name of ["access", "realpath", "mkdir", "mkdtemp", "chmod", "copyFile", "cp", "rename", "unlink", "rm", "rmdir"]) {
  operations[name] = (...args) => invoke("fs." + name, args);
}
const constants = { COPYFILE_EXCL: 1 };
const promises = { constants, open: async (...args) => open(...args) };
const fs = {
  promises, constants, watch,
  existsSync(path) { try { operations.access(path); return true; } catch { return false; } },
  rmdir(dir, callback) { promises.rmdir(dir).then(() => callback(null), callback); },
  createReadStream(file) {
    return {
      file,
      async *[Symbol.asyncIterator]() { yield { digestFile: file }; },
    };
  },
  createWriteStream(file, options) { return open(file, options?.flags || "w"); },
};
for (const [name, action] of Object.entries(operations)) {
  fs[name + "Sync"] = action;
  promises[name] = async (...args) => action(...args);
}

async function* lines(file) {
  const token = allocate();
  invoke("fs.lines", [file, token]);
  try {
    let start = Date.now();
    while (true) {
      const data = invoke("fs.next", [token]);
      if (!data.length) return;
      yield* data;
      // Give ACP and streaming responses time between history batches.
      if (Date.now() - start >= 12) {
        await new Promise((done) => setImmediate(done));
        start = Date.now();
      }
    }
  } finally { invoke("fs.close", [token]); }
}
async function pipeline(input, transform, dest, { signal }) {
  try {
    for await (const chunk of transform(input)) {
      if (signal.aborted) throw new Error("Aborted");
      await dest.writeFile(chunk);
    }
  } finally {
    await dest.close();
    await input.cancel();
  }
}
async function extractZip(file, options) { invoke("fs.unzip", [file, options.dir]); }
module.exports = { fs, path, lines, notify, pipeline, extractZip };
