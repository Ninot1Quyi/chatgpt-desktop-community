const fs = require("node:fs");
const path = require("node:path");

// Store only provider-qualified IDs and visibility, never a second transcript.
// Serialize each change in the main process so two windows cannot overwrite
// one another's changes with stale renderer snapshots.
function registerChatHistory({ ipcMain, userDataPath, broadcast }) {
  const file = path.join(userDataPath, "chat-visibility.json");
  let snapshot;
  function read() {
    if (snapshot) return snapshot;
    let entries = {};
    try {
      entries = JSON.parse(fs.readFileSync(file, "utf8"));
      if (!entries || Array.isArray(entries) || typeof entries !== "object") {
        throw new Error("Invalid chat visibility data");
      }
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    snapshot = { revision: 0, entries };
    return snapshot;
  }
  ipcMain.handle("chat-history:read", read);
  ipcMain.handle("chat-history:set", (_event, { threadId, status }) => {
    if (typeof threadId !== "string" || !threadId || threadId.startsWith("local-thread:")
      || !["archived", "removed", "visible"].includes(status)) {
      throw new Error("Invalid chat visibility change");
    }
    const current = read();
    const entries = { ...current.entries, [threadId]: status };
    if (status === "visible") delete entries[threadId];
    const temp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(entries), { mode: 0o600 });
    fs.renameSync(temp, file);
    snapshot = { revision: current.revision + 1, entries };
    broadcast("chat-history:changed", snapshot);
    return snapshot;
  });
}

// The Codex DB may outlive a deleted or relocated rollout. Only verify paths
// supplied by the server inside its own local session roots. Remote sessions,
// transient permission errors and threads without a file remain visible.
async function filterCodexPage(page, codexHome, archived) {
  if (!Array.isArray(page?.data) || !codexHome) return page;
  const root = path.resolve(codexHome, "sessions");
  const archive = path.resolve(codexHome, "archived_sessions");
  const keep = await Promise.all(page.data.map(async (thread) => {
    if (!thread?.id || thread.deleted || thread.deletedAt || thread.status?.type === "deleted") return false;
    if (!archived && (thread.archived || thread.archivedAt || thread.status?.type === "archived")) return false;
    if (!thread.path || !path.isAbsolute(thread.path)) return true;
    const file = path.resolve(thread.path);
    const inRoot = (dir) => {
      // State DB paths may use the extended namespace even when the
      // app-server home uses the ordinary spelling of the same directory.
      const relative = path.relative(path.toNamespacedPath(dir), path.toNamespacedPath(file));
      return relative && !relative.startsWith("..") && !path.isAbsolute(relative);
    };
    if (!archived && inRoot(archive)) return false;
    if (!inRoot(root) && !inRoot(archive)) return true;
    try {
      return (await fs.promises.stat(file)).isFile();
    } catch (error) {
      return error.code !== "ENOENT" && error.code !== "ENOTDIR";
    }
  }));
  return { ...page, data: page.data.filter((_, index) => keep[index]) };
}

module.exports = { registerChatHistory, filterCodexPage };
