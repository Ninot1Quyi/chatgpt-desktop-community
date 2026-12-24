const path = require("node:path");
const { closest, createProjectIndex, rootKey } = require("../shared/project-roots.mjs");

function registerGlobalStateHandlers({
  broadcast,
  fs,
  homePath,
  ipcMain,
  logger = console,
  preferences,
}) {
  const globalStatePath = path.join(
    homePath,
    ".codex",
    ".codex-global-state.json",
  );
  let projects;
  let layout;
  let roots;
  preferences?.watch("community.projectLayout", (value) => {
    layout = value;
    roots = null;
  });
  const read = () => {
    let state;
    try {
      state = JSON.parse(fs.readFileSync(globalStatePath, "utf8"));
    } catch {
      state = {};
    }
    projects = state?.["local-projects"] || {};
    roots = null;
    return state;
  };

  // Compute grants from the project's configured folders, never from text,
  // inferred history, a sidebar move or an arbitrary list supplied over IPC.
  async function additionalDirectories(cwd) {
    if (!isLocalDirectoryPath(cwd)) return [];
    if (!projects) read();
    roots ??= createProjectIndex({ "local-projects": projects }, layout).roots;
    const key = rootKey(cwd);
    const project = closest(roots, key);
    if (!project || project.rootPaths.length < 2) return [];
    const candidates = project.rootPaths.filter((dir) => isLocalDirectoryPath(dir) && rootKey(dir) !== key);
    const existing = await Promise.all(candidates.map(async (dir) => {
      const stat = await fs.promises.stat(dir).catch(() => null);
      return stat?.isDirectory() ? dir : null;
    }));
    return existing.filter(Boolean);
  }

  ipcMain.handle("gs:read", read);
  ipcMain.handle("gs:patch", (_event, patch) => {
    try {
      const next = { ...read(), ...(patch || {}) };
      const temporary = `${globalStatePath}.tmp-${process.pid}`;
      fs.writeFileSync(temporary, JSON.stringify(next));
      fs.renameSync(temporary, globalStatePath);
      return true;
    } catch (error) {
      logger.error?.(`[gs] patch failed: ${error.message}`);
      return false;
    }
  });

  let timer = null;
  let watcher;
  try {
    watcher = fs.watch(path.dirname(globalStatePath), (_event, name) => {
      if (name !== path.basename(globalStatePath)) return;
      projects = null;
      roots = null;
      clearTimeout(timer);
      timer = setTimeout(() => broadcast("gs:changed", {}), 150);
    });
  } catch (error) {
    logger.error?.(`[gs] watch failed: ${error.message}`);
  }
  return {
    additionalDirectories,
    dispose() {
      clearTimeout(timer);
      watcher?.close();
    },
  };
}

function isLocalDirectoryPath(dir) {
  return typeof dir === "string" && path.isAbsolute(dir)
    && !dir.includes("\0") && !dir.split(/[\\/]/).includes("..");
}

module.exports = { registerGlobalStateHandlers, ...require("./chat-history.cjs") };
