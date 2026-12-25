const fs = require("node:fs/promises");
const path = require("node:path");

// One writer across renderer windows. The old preferences stay intact. Keep
// each branch independent so sending does not rewrite every conversation.
const { createHash } = require("node:crypto");
const fileName = (root) => createHash("sha256").update(root).digest("hex") + ".json";

function createJournal(userDataPath) {
  const dir = path.join(userDataPath, "conversation-links-v2");
  const active = new Map();
  const records = new Map();
  let ready = false;
  async function load() {
    if (ready) return;
    await fs.mkdir(dir, { recursive: true });
    for (const name of await fs.readdir(dir)) {
      if (!/^[0-9a-f]{64}\.json$/.test(name)) continue;
      const record = JSON.parse(await fs.readFile(path.join(dir, name), "utf8"));
      if (fileName(record.root) !== name) throw new Error("Invalid conversation index");
      records.set(record.root, record);
    }
    ready = true;
  }

  async function run(owner, { action, root, revision, operation, link, pending }) {
    await load();
    if (action === "read") {
      return Object.fromEntries([...records].filter(([, r]) => r.link).map(([id, r]) => [id, r.link]));
    }
    if (typeof root !== "string" || !root || root.length > 1024 || Object.hasOwn(Object.prototype, root)
      || typeof operation !== "string" || !operation) throw new Error("Invalid conversation update");
    const current = records.get(root) || { root };
    const next = { ...current };
    if (action === "begin" || action === "branch") {
      if ((current.link?.revision || null) !== (revision || null)) throw new Error("Conversation changed in another window. Reload before sending.");
      if (current.pending) {
        if (active.has(root)) throw new Error("A send is already in progress in another window");
        return { unresolved: current.pending.operation };
      }
      if (action === "begin") {
        next.pending = { operation, runtime: pending.runtime, target: pending.target,
          boundary: pending.boundary, inputDigest: pending.inputDigest };
      } else {
        if (current.link || !link?.parent) throw new Error("Invalid conversation branch");
        next.link = link;
      }
    } else {
      if (current.pending?.operation !== operation || active.has(root) && active.get(root) !== owner) {
        throw new Error("Outdated conversation receipt");
      }
      if (action === "unknown") {
        active.delete(root);
        return;
      }
      if (action === "accept" || action === "commit") {
        if (!link?.revision) throw new Error("Missing conversation revision");
        next.link = link;
      } else if (action !== "release" || active.has(root)) throw new Error("Invalid conversation action");
      if (action !== "accept") delete next.pending;
    }
    const dest = path.join(dir, fileName(root));
    const temp = dest + ".tmp";
    await fs.writeFile(temp, JSON.stringify(next), { mode: 0o600, flush: true });
    await fs.rename(temp, dest);
    records.set(root, next);
    if (next.pending) active.set(root, owner);
    else active.delete(root);
    return { saved: true };
  }

  let queue = Promise.resolve();
  return {
    apply(owner, request) {
      const result = queue.then(() => run(owner, request));
      queue = result.catch(() => {});
      return result;
    },
    disconnect(owner) {
      queue = queue.then(() => {
        for (const [root, id] of active) if (id === owner) active.delete(root);
      });
    },
  };
}

function registerContinuity({ ipcMain, userDataPath, additionalDirectories }) {
  const journal = createJournal(userDataPath);
  const observed = new WeakSet();
  ipcMain.handle("conversations:journal", (event, request) => {
    if (request.action === "workspace") {
      return additionalDirectories(request.cwd, request.communityProjectId).then((roots) =>
        createHash("sha256").update(JSON.stringify(roots.sort())).digest("hex"));
    }
    const sender = event.sender;
    const owner = sender.id;
    if (!observed.has(sender)) {
      observed.add(sender);
      const detach = () => journal.disconnect(owner);
      sender.once("destroyed", detach);
      sender.on("render-process-gone", detach);
      sender.on("did-start-navigation", (_event, _url, inPlace, mainFrame) => {
        if (!inPlace && mainFrame) detach();
      });
    }
    return journal.apply(owner, request);
  });
}

module.exports = { createJournal, registerContinuity };
