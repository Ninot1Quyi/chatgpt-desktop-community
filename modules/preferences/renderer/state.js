import * as api from "@app/api.js";

export const PREF_KEYS = Object.freeze({
  runtimeOrder: "community.runtimeOrder",
  favoriteRuntimeIds: "community.favoriteRuntimeIds",
  sidebarEdits: "community.sidebarEdits",
  pinnedThreadIds: "community.pinnedThreadIds",
  pinnedProjectIds: "community.pinnedProjectIds",
  pinnedProjectPaths: "community.pinnedProjectPaths",
});

// Read-only compatibility keys. New writes always use the product namespace.
export const LEGACY_PREF_KEYS = Object.freeze({
  runtimeOrder: "noma.runtimeOrder",
  pinnedThreadIds: "noma.pinnedThreadIds",
  pinnedProjectIds: "noma.pinnedProjectIds",
  pinnedProjectPaths: "noma.pinnedProjectPaths",
});

export function stored(key, fallback) {
  try {
    const value = localStorage.getItem(key);
    return value == null ? fallback : JSON.parse(value);
  } catch {
    return fallback;
  }
}

export function hasStored(key) {
  try {
    return localStorage.getItem(key) != null;
  } catch {
    return false;
  }
}

export function persist(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {}
  try {
    api.prefsWrite(key, value);
  } catch {}
}

function storedWithLegacy(name, fallback) {
  if (hasStored(PREF_KEYS[name])) return stored(PREF_KEYS[name], fallback);
  return stored(LEGACY_PREF_KEYS[name], fallback);
}

export function prefValue(prefs, name, fallback) {
  if (PREF_KEYS[name] in prefs) return prefs[PREF_KEYS[name]];
  if (name in LEGACY_PREF_KEYS && LEGACY_PREF_KEYS[name] in prefs) return prefs[LEGACY_PREF_KEYS[name]];
  return fallback;
}

export function normalizeRuntimeIds(value, runtimeIds) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((id) => runtimeIds.includes(id)))];
}

export function normalizeRuntimeOrder(order, runtimeIds) {
  return [...new Set([...normalizeRuntimeIds(order, runtimeIds), ...runtimeIds])];
}

export function normalizeSidebarEdits(value) {
  const edits = {};
  for (const key of ["projectNames", "threadNames", "hiddenProjects", "moves"]) {
    const map = value?.[key];
    edits[key] = map && typeof map === "object" && !Array.isArray(map) ? map : {};
  }
  return edits;
}

export function createPreferencesSlice(set, get, {
  externalProjectId,
  isProjectPathInside,
  normalizeProjectPath,
  runtimeForThread,
  runtimeIds,
  samePath,
}) {
  return {
    runtimeOrder: normalizeRuntimeOrder(storedWithLegacy("runtimeOrder", runtimeIds), runtimeIds),
    favoriteRuntimeIds: normalizeRuntimeIds(stored(PREF_KEYS.favoriteRuntimeIds, []), runtimeIds),
    sidebarEdits: normalizeSidebarEdits(stored(PREF_KEYS.sidebarEdits, null)),
    pinnedThreadIds: storedWithLegacy("pinnedThreadIds", []),
    pinnedProjectIds: storedWithLegacy("pinnedProjectIds", []),
    pinnedProjectPaths: storedWithLegacy("pinnedProjectPaths", []),
    _pinsInitialized: hasStored(PREF_KEYS.pinnedThreadIds)
      || hasStored(PREF_KEYS.pinnedProjectIds)
      || hasStored(PREF_KEYS.pinnedProjectPaths)
      || hasStored(LEGACY_PREF_KEYS.pinnedThreadIds)
      || hasStored(LEGACY_PREF_KEYS.pinnedProjectIds)
      || hasStored(LEGACY_PREF_KEYS.pinnedProjectPaths),

    setSidebarEdit(key, id, value) {
      const edits = get().sidebarEdits;
      if (!id || !Object.hasOwn(edits, key)) return;
      const entries = { ...edits[key] };
      if (value == null) delete entries[id];
      else entries[id] = value;
      const sidebarEdits = { ...edits, [key]: entries };
      set({ sidebarEdits });
      persist(PREF_KEYS.sidebarEdits, sidebarEdits);
    },

    setPinOrder(key, ids) {
      if (key !== "pinnedThreadIds" && key !== "pinnedProjectIds") return;
      set({ [key]: ids });
      persist(PREF_KEYS[key], ids);
    },

    togglePinnedProject(cwd, requestedRuntime = null) {
      if (!cwd) return;
      const globalState = get().gs || {};
      const localProjects = globalState["local-projects"] || {};
      let hit = null;
      let hitRootLength = -1;
      for (const entry of Object.entries(localProjects)) {
        for (const rootPath of entry[1].rootPaths || []) {
          if (
            isProjectPathInside(cwd, rootPath) &&
            normalizeProjectPath(rootPath).length > hitRootLength
          ) {
            hit = entry;
            hitRootLength = normalizeProjectPath(rootPath).length;
          }
        }
      }
      const activeThreadId = get().activeThreadId;
      const runtime = requestedRuntime
        || (activeThreadId
          ? runtimeForThread(get().activeConversation?.()?.thread, activeThreadId)
          : get().runtime);
      if (runtime === "claude" || runtime === "kimi") {
        return get().togglePinnedProjectId(
          externalProjectId(runtime, cwd, hit?.[0] || null),
        );
      }
      if (hit) return get().togglePinnedProjectId(hit[0]);
      const current = get().pinnedProjectPaths;
      const next = current.some((candidate) => samePath(candidate, cwd))
        ? current.filter((candidate) => !samePath(candidate, cwd))
        : [...current, cwd];
      set({ pinnedProjectPaths: next });
      persist(PREF_KEYS.pinnedProjectPaths, next);
    },

    togglePinnedProjectId(projectId) {
      if (!projectId) return;
      const current = get().pinnedProjectIds;
      const next = current.includes(projectId)
        ? current.filter((id) => id !== projectId)
        : [...current, projectId];
      get().setPinOrder("pinnedProjectIds", next);
    },

    togglePinnedThread(threadId) {
      if (!threadId) return;
      const current = get().pinnedThreadIds;
      const next = current.includes(threadId)
        ? current.filter((id) => id !== threadId)
        : [...current, threadId];
      get().setPinOrder("pinnedThreadIds", next);
    },

    toggleFavoriteRuntime(id) {
      if (!runtimeIds.includes(id)) return;
      const current = get().favoriteRuntimeIds;
      const next = current.includes(id) ? current.filter((item) => item !== id) : [...current, id];
      set({ favoriteRuntimeIds: next });
      persist(PREF_KEYS.favoriteRuntimeIds, next);
    },

    setRuntimeOrder(order) {
      const next = normalizeRuntimeOrder(order, runtimeIds);
      set({ runtimeOrder: next });
      persist(PREF_KEYS.runtimeOrder, next);
    },
  };
}
