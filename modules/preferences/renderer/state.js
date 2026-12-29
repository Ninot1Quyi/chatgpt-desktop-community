import * as api from "@app/api.js";

export const PREF_KEYS = Object.freeze({
  runtimeOrder: "community.runtimeOrder",
  providers: "community.providers",
  projectLayout: "community.projectLayout",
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
  for (const key of ["projectNames", "threadNames", "hiddenProjects", "moves", "workspaces"]) {
    const map = value?.[key];
    edits[key] = map && typeof map === "object" && !Array.isArray(map) ? map : {};
  }
  return edits;
}

export function normalizeProjectLayout(value) {
  const strings = (list) => Array.isArray(list)
    ? [...new Set(list.filter((id) => typeof id === "string" && id))] : [];
  return {
    order: strings(value?.order),
    favorites: strings(value?.favorites),
    folders: strings(value?.folders),
    standalone: strings(value?.standalone),
    links: Array.isArray(value?.links) ? value.links.filter((link) =>
      typeof link?.from === "string" && typeof link.to === "string" && link.from && link.to) : [],
  };
}

export function createPreferencesSlice(set, get, { runtimeIds }) {
  let avatarStarted = false;
  return {
    localAvatar: null,
    initAvatar() {
      if (avatarStarted) return;
      avatarStarted = true;
      // Later window notifications supersede a still-pending startup read.
      let changed = false;
      api.onAvatarChanged((photo) => {
        changed = true;
        set({ localAvatar: photo });
      });
      void Promise.resolve().then(api.avatarRead).then((photo) => {
        if (!changed && photo) set({ localAvatar: photo });
      }).catch(() => {});
    },
    async setLocalAvatar(photo) {
      try {
        await api.avatarWrite(photo);
      } catch {
        get().toast("Could not save avatar", "error");
      }
    },

    runtimeOrder: normalizeRuntimeOrder(storedWithLegacy("runtimeOrder", runtimeIds), runtimeIds),
    projectLayout: normalizeProjectLayout(stored(PREF_KEYS.projectLayout, null)),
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
      if (!["pinnedThreadIds", "pinnedProjectIds", "pinnedProjectPaths"].includes(key)) return;
      set({ [key]: ids });
      persist(PREF_KEYS[key], ids);
    },

    updateProjectLayout(patch) {
      const projectLayout = normalizeProjectLayout({ ...get().projectLayout, ...patch });
      set({ projectLayout });
      persist(PREF_KEYS.projectLayout, projectLayout);
    },

    togglePinnedThread(threadId) {
      if (!threadId) return;
      const current = get().pinnedThreadIds;
      const next = current.includes(threadId)
        ? current.filter((id) => id !== threadId)
        : [...current, threadId];
      get().setPinOrder("pinnedThreadIds", next);
    },
  };
}
