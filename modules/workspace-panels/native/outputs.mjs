import { pollWhileVisible } from "@app/lib/visibility.mjs";
import { activeCodexId } from "@modules/conversations/state";
import { agents } from "@modules/workspace-panels/native-review";

function collect(chat, cwd) {
  const outputs = new Map(), sources = new Map();
  function file(list, path, kind) {
    if (typeof path !== "string" || !path || path.includes("\0")) return;
    const full = /^(?:\/|[A-Za-z]:[\\/]|\\\\)/.test(path) ? path : cwd && cwd.replace(/[\\/]+$/, "") + "/" + path;
    if (full) list.set(full, { path: full, name: full.split(/[\\/]/).pop(), kind });
  }
  function url(value) {
    if (/^https?:\/\/[^\s"']+$/i.test(value)) {
      sources.set(value, { path: value, name: value.replace(/^https?:\/\//i, "").slice(0, 60), kind: "url" });
    }
  }
  for (const turn of chat?.turns || []) {
    for (const item of turn.items || []) {
      if (item.type === "fileChange") {
        for (const c of item.changes || item.files || []) file(outputs, c.path || c.file || c.filename, "edited");
      }
      if (item.type === "imageGeneration") file(outputs, item.savedPath, "image");
      if (item.type === "userMessage") {
        for (const part of item.content || []) {
          if (part.type === "localImage") file(sources, part.path, "image");
          if (part.type === "mention" || part.type === "skill") file(sources, part.path, part.type);
        }
      }
      if (item.type === "webSearch") url(item.action?.url);
      const line = item.command || item.input?.command;
      if (typeof line === "string") for (const link of line.matchAll(/https?:\/\/[^\s"']+/g)) url(link[0]);
    }
  }
  return { outputs: [...outputs.values()], sources: [...sources.values()] };
}

export function createOutputs(rpc, post) {
  let current = null, stop = null, lastChat = null;
  return (state, patch) => {
    const visible = !state.ui.settingsOpen && state.ui.navView === "chats";
    const popup = visible && state.ui.outputsOpen;
    const context = visible && state.ui.rightOpen && ["output", "context"].includes(state.ui.rightTab);
    const chat = state.activeConversation();
    const cwd = chat?.thread?.cwd || state.cwd;
    const threadId = activeCodexId(state);
    const key = popup || context ? JSON.stringify([cwd, threadId, popup, context]) : null;
    const changed = current !== key;
    if (key && (changed || lastChat !== chat)) {
      patch.files = { ...collect(chat, cwd), agents: agents(state) };
    } else if (!key && changed) patch.files = null;
    lastChat = key ? chat : null;
    if (!changed) return;
    current = key;
    stop?.();
    stop = null;
    patch.outputGit = null;
    patch.backgroundProcesses = [];
    if (!popup) return;
    let alive = true;
    const exec = async (...args) => {
      const r = await rpc("command/exec", { cwd, command: ["git", ...args], timeoutMs: 10000 }).catch(() => null);
      return String(r?.stdout ?? r?.output ?? "").trim();
    };
    const stopGit = cwd && pollWhileVisible(async () => {
      const [inside, branch, stat] = await Promise.all([
        exec("rev-parse", "--is-inside-work-tree"), exec("rev-parse", "--abbrev-ref", "HEAD"),
        exec("diff", "HEAD", "--shortstat", "--no-ext-diff", "--no-textconv"),
      ]);
      if (alive) post({ patch: { outputGit: {
        valid: inside === "true", branch: branch || chat?.thread?.gitInfo?.branch,
        added: Number(stat.match(/(\d+) insertion/)?.[1] || 0), deleted: Number(stat.match(/(\d+) deletion/)?.[1] || 0),
      } } });
    }, 15000);
    const stopTasks = threadId && pollWhileVisible(async () => {
      const result = await rpc("thread/backgroundTerminals/list", { threadId }).catch(() => null);
      const list = result?.terminals || result?.data || result || [];
      const rows = (Array.isArray(list) ? list : []).map((t) => t.command || t.cmd || t.title)
        .filter(Boolean).map((v) => Array.isArray(v) ? v.join(" ") : String(v)).slice(0, 6);
      if (alive) post({ patch: { backgroundProcesses: rows } });
    }, 10000);
    stop = () => {
      alive = false;
      if (stopGit) stopGit();
      if (stopTasks) stopTasks();
    };
  };
}
