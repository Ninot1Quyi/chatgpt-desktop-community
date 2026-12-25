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
  let index;
  preferences?.watch("community.projectLayout", (value) => {
    layout = value;
    index = null;
  });
  const read = () => {
    let state;
    try {
      state = JSON.parse(fs.readFileSync(globalStatePath, "utf8"));
    } catch {
      state = {};
    }
    projects = state?.["local-projects"] || {};
    index = null;
    return state;
  };

  // Compute grants from the project's configured folders, never from text,
  // inferred history, a sidebar move or an arbitrary list supplied over IPC.
  async function additionalDirectories(cwd, projectId) {
    if (projectId === null || (typeof projectId === "string" && projectId.startsWith("single:"))) return [];
    if (!isLocalDirectoryPath(cwd)) {
      if (projectId !== undefined) throw new Error("The project directory is no longer available");
      return [];
    }
    if (!projects) read();
    index ??= createProjectIndex({ "local-projects": projects }, layout);
    const key = rootKey(cwd);
    const project = projectId === undefined ? closest(index.roots, key) : index.workspace(projectId);
    if (projectId !== undefined && !project?.rootPaths.some((dir) =>
      key === rootKey(dir) || key.startsWith(rootKey(dir) + "/"))) {
      throw new Error("The selected workspace has changed. Select the project again.");
    }
    if (!project || project.rootPaths.length < 2) return [];
    const candidates = project.rootPaths.filter((dir) => rootKey(dir) !== key);
    const existing = await Promise.all(candidates.map(async (dir) => {
      if (!isLocalDirectoryPath(dir)) return null;
      const stat = await fs.promises.stat(dir).catch(() => null);
      return stat?.isDirectory() ? dir : null;
    }));
    if (projectId !== undefined && existing.includes(null)) {
      throw new Error("A repository in this workspace is unavailable. Check the project folders before sending.");
    }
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
      index = null;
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
