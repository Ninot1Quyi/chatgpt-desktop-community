import { createReorderedIdsPatch } from "../renderer/state.js";
import { moveTarget, selectProjectCatalog } from "../renderer/sidebar-projects.mjs";
import { runtimeLabel, EXTERNAL_RUNTIME_IDS } from "@modules/agent-runtimes/state";
import { canSwitchAgent } from "@modules/conversations/state";
import { translate } from "@app/lib/i18n.mjs";

export async function workspaceGit(api, cwd, readBranch) {
  const field = async (...args) => {
    try {
      const result = await api.rpc("command/exec", { command: ["git", "rev-parse", ...args], cwd, timeoutMs: 8000 });
      if (result?.exitCode) return "";
      return String(result?.stdout ?? result?.output ?? "").split("\n")[0].trim();
    } catch {
      // Optional metadata. A blocked shell must not prevent opening a chat.
      return "";
    }
  };
  const inside = cwd && await field("--is-inside-work-tree") === "true";
  const name = inside && readBranch ? await field("--abbrev-ref", "HEAD") : "";
  return { cwd, inside: Boolean(inside), branch: name === "HEAD" ? "" : name };
}

export function moveChat(store, id, projectId) {
  const state = store.getState();
  const catalog = selectProjectCatalog(state);
  const project = projectId === "other" ? catalog.other : catalog.resolve(projectId);
  if (!project || project.hidden) return;
  const previous = state.sidebarEdits.moves[id];
  const target = moveTarget(project);
  const t = translate.bind(null, state.ui.language);
  state.setSidebarEdit("moves", id, target);
  state.toast(t("Moved to {project}", { project: project.kind === "virtual" ? t(project.name) : project.name }), "info", {
    label: "Undo",
    onClick() {
      if (store.getState().sidebarEdits.moves[id] === target) state.setSidebarEdit("moves", id, previous);
    },
  });
}

export function reorderSidebar(state, kind, source, target) {
  if (source === target || !source || !target) return;
  if (kind === "thread") {
    const patch = createReorderedIdsPatch(state, "pinnedThreadIds", source, target);
    if (patch) state.setPinOrder("pinnedThreadIds", patch.pinnedThreadIds);
    return;
  }
  const projects = selectProjectCatalog(state).visible;
  const from = projects.findIndex((p) => p.id === source);
  const to = projects.findIndex((p) => p.id === target);
  if (from < 0 || to < 0 || projects[from].kind === "virtual" || projects[to].kind === "virtual") return;
  if (projects[from].pinned !== projects[to].pinned || projects[from].favorite !== projects[to].favorite) return;
  const order = projects.map((p) => p.id);
  order.splice(to, 0, ...order.splice(from, 1));
  state.setProjectOrder(order);
}

export function asMarkdown(state) {
  const chat = state.activeConversation();
  const source = chat?.thread?.source;
  const agent = EXTERNAL_RUNTIME_IDS.includes(source) ? runtimeLabel(source) : "Assistant";
  const lines = [];
  for (const turn of chat?.turns || []) {
    for (const item of turn.items || []) {
      if (item.type === "userMessage") {
        const text = (item.content || []).filter((c) => c.type === "text").map((c) => c.text).join("\n");
        if (text) lines.push("## User\n", text);
      } else if (item.type === "agentMessage" && item.text) {
        lines.push("## " + agent + "\n", item.text);
      }
    }
  }
  if (!lines.length) throw new Error("Nothing to copy yet");
  return lines.join("\n");
}

export async function worktree(store, api, id, branch) {
  const state = store.getState();
  const t = translate.bind(null, state.ui.language);
  const chat = state.activeConversation();
  const last = chat?.turns.at(-1);
  const cwd = chat?.thread?.cwd;
  if (!cwd || !branch || !state.codexHome || state.activeThreadId !== id || !canSwitchAgent(state) || last?.status !== "completed") {
    throw new Error(t("Finish this turn before branching"));
  }
  if (/^[.-]|[\\~^:?*[\x00-\x20\x7f]|\.\.|@\{|\/\/|\/\.|[./]$|\.lock(?:\/|$)/.test(branch)) {
    throw new Error(state.ui.language === "zh-CN" ? "请输入有效的 Git 分支名。" : "Enter a valid Git branch name.");
  }
  const repo = cwd.replaceAll("\\", "/").replace(/\/+$/, "").split("/").pop() || "repo";
  const directory = state.codexHome + "/worktrees/" + repo + "-" + branch.replace(/[^\w\u4e00-\u9fff-]+/g, "-");
  const result = await api.rpc("command/exec", {
    command: ["git", "worktree", "add", directory, "-b", branch], cwd, timeoutMs: 60000,
  });
  if (result?.exitCode) throw new Error((result.stderr || result.stdout || "git worktree failed").slice(0, 300));
  const next = store.getState();
  const created = (state.ui.language === "zh-CN" ? "已创建工作树 " : "Worktree created at ") + directory;
  try {
    if (next.activeThreadId !== id || next.activeConversation()?.turns.at(-1) !== last) {
      throw new Error(state.ui.language === "zh-CN" ? "对话已变更。" : "The conversation changed.");
    }
    await next.forkConversation(last, directory);
  } catch (error) {
    throw new Error(created + "\n" + error.message);
  }
  state.toast(created);
  return directory;
}
