import { activeCodexId, canSwitchAgent } from "@modules/conversations/state";
import { loadInstalled } from "@modules/projects-navigation/plugin-rpc";
import { pluginEntry } from "@modules/projects-navigation/native-catalog";
import {
  composerDraftKey, composerDraftStorageKey, isComposerDraftEmpty, normalizeComposerDraft,
  readComposerDraft, writeComposerDraft,
} from "@modules/conversations/composer-drafts";

export function draftKey(s) {
  return composerDraftKey(s.activeThreadId, s.draftAt, s.activeConversation()?.thread?.cwd || s.cwd, s.draftProjectId);
}

const basename = (path) => (path || "").split(/[\\/]/).pop();

export function sendInputs(value) {
  const { text, images, mentions, files } = normalizeComposerDraft(value);
  let out = text;
  for (const m of mentions) {
    if (m.kind !== "skill" && m.kind !== "site") out = out.split(m.name).join("@" + m.name);
  }
  for (const m of mentions) {
    if (m.kind !== "skill") continue;
    const tag = "$" + m.name;
    if (!out.includes(tag)) out = out.trimEnd() + (out.trim() ? " " : "") + tag + " ";
  }
  return [out, images, [
    ...mentions.filter((m) => m.kind !== "site"),
    ...files.map((path) => ({ name: basename(path), path, kind: "file" })),
  ]];
}

export function createComposer(store, api, ipc, post) {
  let current;
  let skills;
  let directory;
  const read = (key) => readComposerDraft(localStorage, key);
  function save(key, value) {
    if (!key) return;
    const next = writeComposerDraft(localStorage, key, value);
    ipc.invoke("prefs:write", { key: composerDraftStorageKey(key), value: isComposerDraftEmpty(next) ? null : next })
      .catch((error) => store.getState().toast(error.message, "error"));
  }

  async function complete(kind, query) {
    const state = store.getState();
    const cwd = state.activeConversation()?.thread?.cwd || state.cwd;
    const q = query.toLowerCase();
    if (kind === "file") {
      if (!query || !cwd) return [];
      const result = await api.rpc("fuzzyFileSearch", { query, roots: [cwd] });
      return (result?.files || []).slice(0, 24).map((file) => ({
        kind: "file", name: file.name || basename(file.path), description: file.path,
        path: /^(?:[a-z]:[\\/]|\/)/i.test(file.path) ? file.path : cwd + "/" + file.path,
      }));
    }
    if (kind === "prompt") {
      const prompts = await ipc.invoke("native:prompts");
      return prompts.filter((p) => p.name.toLowerCase().includes(q));
    }
    if (!cwd) return [];
    if (!skills || directory !== cwd) {
      directory = cwd;
      skills = api.rpc("skills/list", { cwds: [cwd] }).then((r) => {
        const byName = new Map();
        const score = (s) => (s.interface ? 2 : 0) + (s.shortDescription ? 1 : 0);
        for (const group of r?.data || r?.skills || []) {
          for (const s of group.skills || []) {
            if (!s.name || s.name.includes(":") || !s.path) continue;
            const previous = byName.get(s.name);
            if (!previous || score(s) >= score(previous)) byName.set(s.name, s);
          }
        }
        return [...byName.values()].map((s) => ({
          kind: "skill", name: s.name, path: s.path, icon: s.interface?.iconSmall,
          displayName: s.interface?.displayName || s.name,
          description: s.interface?.shortDescription || s.shortDescription || s.description || "",
          scope: s.scope === "user" ? "Personal" : s.scope === "system" ? "System" : basename(cwd),
        }));
      }).catch((error) => { skills = undefined; throw error; });
    }
    return (await skills).filter((s) => [s.name, s.displayName, s.description].some((field) => field.toLowerCase().includes(q)))
      .sort((a, b) => a.displayName.localeCompare(b.displayName)).slice(0, 20);
  }

  return {
    snapshot(s, patch) {
      const key = draftKey(s);
      if (current !== key) {
        current = key;
        patch.composerKey = key;
        patch.draft = read(key);
      }
      if (patch.chat !== undefined || patch.queue !== undefined || patch.runtime !== undefined || patch.activeThreadId !== undefined) {
        patch.codexThread = activeCodexId(s);
        patch.canSwitchAgent = canSwitchAgent(s);
      }
    },
    save, complete,
    async additions() {
      const chats = [...store.getState().threads].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
        .slice(0, 5).map(({ name }) => ({ name: name || "Untitled chat", prompt: "Chat: " + (name || "Untitled chat") + " " }));
      const [installed, agents] = await Promise.all([
        loadInstalled(api.rpc).catch(() => ({ plugins: [] })),
        ipc.invoke("native:agents").catch(() => []),
      ]);
      return {
        chats,
        plugins: installed.plugins.filter((item) => item.enabled).map((item) => ({
          ...pluginEntry(item), prompt: item.interface?.defaultPrompt?.[0],
        })),
        agents: agents.map(({ name, desc }) => ({
          name: name.split(/[-_\s]+/).filter(Boolean).map((word) => word[0].toUpperCase() + word.slice(1)).join(" "),
          desc, prompt: "@" + name + " ",
        })),
      };
    },
    invalidate() { skills = undefined; },
    async submit(key, draft, options) {
      const s = store.getState();
      const send = draftKey(s) === key || !key;
      if (key) save(key, null);
      let result = false;
      try {
        if (send) result = await s.sendMessage(...sendInputs(draft), options);
        return result;
      } finally {
        if (result === false && (!key || isComposerDraftEmpty(read(key)))) {
          if (key) save(key, draft);
          post({ restoreDraft: { key, draft } });
        }
      }
    },
    async goal(patch, expectedThread) {
      const s = store.getState();
      const threadId = activeCodexId(s);
      if (!threadId || (expectedThread && expectedThread !== threadId)) throw new Error("Open a chat first");
      const response = await api.rpc(patch ? "thread/goal/set" : "thread/goal/clear", { threadId, ...patch });
      store.getState()._mutateConv(s.activeThreadId, (chat) => ({
        ...chat, goal: !patch ? null : response?.goal || { status: "active", ...chat.goal, ...patch },
      }));
    },
  };
}
