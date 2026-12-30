// Provider-only imports. Bundling fails if a new host dependency has not
// been bound explicitly. There is no runtime require or script loader.
const core = require("./core.cjs");
const { allocate, invoke } = core;
const files = require("./files.cjs");
const child = require("./child.cjs");
const http = require("./http.cjs");

class DatabaseSync {
  constructor(file) {
    this.id = allocate();
    invoke("sql.open", [this.id, file]);
  }
  prepare(sql) {
    return {
      all: () => invoke("sql.all", [this.id, sql]),
      get: () => invoke("sql.get", [this.id, sql]),
      run: (index, type, metadata, payload) => invoke("sql.run", [
        this.id, sql, index, type, metadata.toString("base64"), payload.toString("base64"),
      ]),
    };
  }
  exec(sql) { invoke("sql.exec", [this.id, sql]); }
  close() { invoke("sql.close", [this.id]); }
}

function listen(handle, shutdown) {
  globalThis.nativeDispatch = (message, finished) => {
    const event = JSON.parse(message);
    if (event?.request) handle(event.request);
    else if (event?.shutdown) shutdown();
    else if (event?.child) child.receive(event);
    else if (event?.watch) files.notify(event);
    else if (event) http.receive(event);
    for (const exit of JSON.parse(finished)) child.receive(exit);
    core.tick();
  };
  globalThis.nativeNext = core.next;
}

const modules = {
  "node:child_process": child,
  "node:crypto": core.crypto,
  "node:events": { EventEmitter: core.EventEmitter },
  "node:fs": files.fs,
  "node:fs/promises": files.fs.promises,
  "node:os": core.os,
  "node:path": files.path,
  "node:readline": { createInterface: child.createInterface },
  "node:sqlite": { DatabaseSync },
  "node:stream/promises": { pipeline: files.pipeline },
  "node:util": { promisify: child.promisify },
  "extract-zip": files.extractZip,
};
module.exports = {
  listen, modules,
  unpackZstd: (source, destination) => invoke("fs.zstd", [source, destination]),
  write: (data) => nativePost(JSON.stringify(data)),
};
