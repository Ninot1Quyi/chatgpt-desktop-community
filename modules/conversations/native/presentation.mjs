// Limit the native view to content the conversation renderer would display.
// The untouched turns in the store are authoritative for forks and handoffs.
import { commandActivity, commandBatch, displayCommand, shellCommand } from "@app/lib/commandActivity.mjs";
import { countDiff, diffFileName, parseUnifiedDiff } from "@app/lib/diff.js";
import { translate } from "@app/lib/i18n.mjs";
import { basename, formatDuration } from "@app/lib/time.js";
import { groupTurnActivity, WORK_ITEM_TYPES } from "../renderer/turn-activity.mjs";
export { historyStatus } from "../renderer/sync-status.mjs";

export function conversationProgress(chat) {
  const steps = chat?.plan?.steps || [];
  const active = steps.findIndex((step) => step.status === "inProgress");
  const next = steps.findIndex((step) => step.status !== "completed");
  const current = active >= 0 ? active : next >= 0 ? next : steps.length - 1;
  const changes = steps.length && chat.diff ? parseUnifiedDiff(chat.diff) : [];
  const time = chat?.goal?.timeUsedSeconds;
  return {
    current,
    count: changes.length,
    added: changes.reduce((n, file) => n + file.added, 0),
    deleted: changes.reduce((n, file) => n + file.deleted, 0),
    elapsed: time == null ? "" : formatDuration(time * 1000),
  };
}

const showsThought = (runtime) => runtime === "kimi" || runtime === "antigravity";
const glyphs = {
  "read-files": "IconBookOpen", "code-searching": "IconCodeSearching",
  "list-files": "IconListFiles", "edit-files": "IconEditFiles", "run-command": "IconRunCommand",
};
const detail = (value) => typeof value === "string" ? value : value == null ? "" : JSON.stringify(value, null, 2);
const read = (item) => ["mcpToolCall", "dynamicToolCall"].includes(item.type)
  && (item.kind === "read" || /^read/i.test(item.tool || item.name || ""));

function cleanUserText(parts) {
  return parts.filter((part) => part.type === "text").map((part) => part.text).join("\n")
    .replace(/<in-app-browser-context[\s\S]*?<\/in-app-browser-context>/g, "")
    .replace(/\n?# Files mentioned by the user:\n(?:\n## [^\n]+\n?)*/g, "")
    .replace(/## My request for Codex:\s*\n?/, "").trim();
}

function editedFiles(changes, diff) {
  if (!changes.length) return [];
  const files = diff && parseUnifiedDiff(diff);
  if (files?.length) return files.map((file) => ({
    path: diffFileName(file), added: file.added, deleted: file.deleted,
  }));
  const rows = new Map();
  for (const change of changes) {
    if (!change?.path) continue;
    const { path, diff } = change;
    const row = rows.get(path) || { path, added: 0, deleted: 0 };
    const count = Number.isFinite(change.added) || Number.isFinite(change.deleted)
      ? { add: Number(change.added) || 0, del: Number(change.deleted) || 0 } : countDiff(diff);
    row.added += count.add;
    row.deleted += count.del;
    rows.set(path, row);
  }
  return [...rows.values()];
}

function workLabel(items, t) {
  let edits = 0, reads = 0, commands = 0, web = 0;
  for (const item of items) {
    if (item.type === "fileChange") edits += Math.max(1, item.changes?.length || 0);
    else if (item.type === "webSearch") web++;
    else if (read(item) || (item.type === "commandExecution" && commandActivity(item).category === "exploration")) reads++;
    else if (shellCommand(item)) commands++;
  }
  const parts = [];
  if (edits) parts.push(t(edits === 1 ? "Edited a file" : "Edited files"));
  if (reads) parts.push(t("Read files"));
  if (commands) parts.push(t(commands === 1 ? "Ran command" : "Ran {count} commands", { count: commands }));
  if (web) parts.push(t("Searched the web"));
  if (!parts.length) {
    const sources = new Set(items.map((item) => item.server || item.tool).filter(Boolean));
    if (sources.size !== 1) return t("Used tools");
    const tool = [...sources][0].split(/[-_]/).filter(Boolean).map((s) => s[0].toUpperCase() + s.slice(1)).join(" ");
    return t("Used {tool}", { tool });
  }
  return parts.map((p, i) => i ? p.charAt(0).toLowerCase() + p.slice(1) : p).join(t(", "));
}

const collaboration = {
  spawnAgent: ["Creating an agent", "Created an agent", "正在创建智能体", "已创建智能体"],
  sendInput: ["Messaging an agent", "Messaged an agent", "正在向智能体发送消息", "已向智能体发送消息"],
  wait: ["Waiting for agents", "Waited for agents", "正在等待智能体", "已等待智能体"],
  resumeAgent: ["Resuming an agent", "Resumed an agent", "正在恢复智能体", "已恢复智能体"],
  closeAgent: ["Closing an agent", "Closed an agent", "正在关闭智能体", "已关闭智能体"],
};

function workEntry(item, running, t, language) {
  const batch = commandBatch([item], running, t);
  if (batch) {
    const { command, aggregatedOutput } = batch.item;
    return { label: batch.label, icon: glyphs[batch.kind], running, failed: batch.failed,
      command: displayCommand(command), output: detail(aggregatedOutput).slice(-4000) || t(running ? "Running…" : "No output") };
  }
  const row = { running, failed: item.status === "failed" || item.status === "declined" || item.success === false };
  const zh = language === "zh-CN";
  if (read(item) && !row.failed && !item.contentItems?.length) {
    const args = item.arguments || item.input || {};
    const target = basename(item.path || args.path || args.file_path || args.filePath || args.AbsolutePath || args.target || "") || item.title || t("file");
    return { ...row, icon: "IconBookOpen", label: t(running ? "Reading {target}" : "Read {target}", { target }) };
  }
  switch (item.type) {
    case "fileChange": {
      const changes = editedFiles(item.changes || []);
      const target = basename(changes[0]?.path || "");
      const label = running ? target ? t("Editing {target}", { target }) : t("Editing files")
        : t(changes.length === 1 ? "Edited a file" : "Edited files");
      return { ...row, icon: "IconEditFiles", label, changes,
        output: (item.changes || []).map((file) => file.diff).filter(Boolean).join("\n").slice(0, 16000) };
    }
    case "webSearch":
      return { ...row, icon: "IconWebSearch", label: t(running ? "Searching the web" : "Searched the web") + " " + (item.query || "") };
    case "collabAgentToolCall": {
      const labels = collaboration[item.tool] || ["Working with agents", "Worked with agents", "正在与智能体协作", "已与智能体协作"];
      return { ...row, icon: "IconSparkle", label: labels[(zh ? 2 : 0) + (running ? 0 : 1)] };
    }
    case "sleep":
      return { ...row, icon: "Clock", label: (zh ? "等待中…" : "Waiting… ") + formatDuration(item.durationMs) };
    default: {
      const content = Array.isArray(item.contentItems)
        ? item.contentItems.map((part) => ["text", "inputText"].includes(part?.type) ? part.text : detail(part)).join("\n")
        : item.contentItems;
      const tool = [item.server || item.namespace, item.tool || item.title].filter(Boolean).join(" · ");
      const label = running ? item.progressMessage || t("Using {tool}", { tool }) : t("Used {tool}", { tool });
      return { ...row, label, icon: "IconMcpSource",
        command: detail(item.arguments ?? item.input).slice(0, 4000),
        output: detail(item.error?.message || item.result?.content || content || item.result || item.output).slice(0, 12000) };
    }
  }
}

function work(items, live, t, language) {
  if (items.every((item) => item.type === "subAgentActivity")) {
    const seen = new Set();
    const agents = [];
    for (const item of items) {
      const key = item.agentThreadId || item.agentPath || item.id;
      if (seen.has(key)) continue;
      seen.add(key);
      const path = item.agentPath || item.agentNickname || item.agentThreadId || "Subagent";
      const name = basename(path).replace(/[_-]+/g, " ").trim();
      agents.push({ name: name.charAt(0).toUpperCase() + name.slice(1), id: item.agentThreadId });
    }
    return { type: "agents", kind: items.at(-1)?.kind, agents };
  }
  const current = live && items.findLast((i) => i.status === "inProgress");
  const entries = items.map((item) => workEntry(item, current === item, t, language));
  if (items.length === 1) return { type: "work", ...entries[0] };
  const batch = commandBatch(items, live, t);
  const last = entries.findLast((row) => row.running) || entries.at(-1);
  return { type: "work", entries, label: batch?.label || (current ? last.label : workLabel(items, t)),
    icon: last.icon, running: !!current, failed: batch?.failed };
}

function viewItem(item, live) {
  const type = item.type;
  switch (type) {
    case "hookPrompt": {
      const fragments = Array.isArray(item.fragments) ? item.fragments : [];
      const text = fragments.map((f) => typeof f === "string" ? f : f?.text).filter(Boolean).join("\n");
      return { type, text: text || item.text || item.prompt || "" };
    }
    case "userMessage": {
      const parts = item.content || [];
      const content = parts.filter((part) => ["image", "localImage", "mention", "skill"].includes(part.type));
      return { type, text: cleanUserText(parts), content };
    }
    case "plan":
    case "agentMessage":
      return { type, text: item.text || "", phase: item.phase };
    case "reasoning":
      return { type, text: (item.summary?.length ? item.summary : item.content || []).join("\n\n"), live };
    case "imageView":
    case "imageGeneration":
      return { type, path: item.savedPath || item.path, live: item.status === "inProgress" };
    case "enteredReviewMode":
    case "exitedReviewMode":
    case "contextCompaction":
      return { type, live: live && item.status === "inProgress" };
    default: return null;
  }
}

export function visibleTurn(state, chat, turn, index) {
  const language = state.ui.language;
  const t = translate.bind(null, language);
  const streaming = turn.id === chat.activeTurnId;
  const latest = index === chat.turns.length - 1;
  const items = turn.items || [];
  const answers = items.filter((item) => item.type === "agentMessage" && item.text);
  const compact = !streaming && !latest && turn.status === "completed";
  const visible = compact ? items.filter((item) => !WORK_ITEM_TYPES.has(item.type) &&
    (item.type !== "agentMessage" || item === answers.at(-1))) : items;
  const showReasoning = showsThought(turn.runtime || chat.thread?.source);
  const { segments, active } = groupTurnActivity(visible, { streaming, showReasoning });
  const changes = !streaming && items.filter((item) => item.type === "fileChange" && item.status !== "inProgress")
    .flatMap((item) => item.changes || []);
  const response = !streaming && turn.status === "completed" && answers.length > 0;
  const parent = state.handoffs[state.activeThreadId]?.parent;
  const url = !streaming && answers.map((item) => item.text).join("\n")
    .match(/https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?(?=\/|[\s)\]>"']|$)(?:\/[^\s)\]>"']*)?/)?.[0];
  return {
    id: turn.id, index, status: turn.status, streaming, response,
    timestamp: turn.completedAt || turn.startedAt, duration: turn.durationMs ? formatDuration(turn.durationMs) : "",
    error: turn.error?.message || (typeof turn.error === "string" ? turn.error : undefined),
    canPull: !!parent && state.sessionOwners[turn.threadId] === state.activeThreadId,
    citations: answers.findLast((item) => item.memoryCitation?.entries?.length)?.memoryCitation.entries,
    url: url || undefined, changes: changes ? editedFiles(changes, latest && chat.diff) : [],
    items: segments.map((s) => s.kind === "work" ? work(s.items, s === active, t, language) : viewItem(s.item, s === active)).filter(Boolean),
  };
}

export function waitingState(chat, external, language) {
  if (!chat) return null;
  const id = chat.activeTurnId;
  const items = id && chat.turns?.findLast((turn) => turn.id === id)?.items || [];
  if (!chat.handoffPhase && external && !items.some((item) => item.status === "inProgress" ||
      (item.type === "commandExecution" && displayCommand(item.command) === displayCommand(external.command)))) {
    return work([external], true, translate.bind(null, language), language);
  }
  const last = items.at(-1);
  if (!id || items.some((item) => WORK_ITEM_TYPES.has(item.type) && item.status === "inProgress")) return null;
  if (!last || last.type === "userMessage" || (last.type === "agentMessage" && !last.text)
    || (last.type === "reasoning" && !showsThought(chat.runRuntime || chat.thread?.source))) {
    return { type: "waiting", phase: chat.handoffPhase, runtime: chat.runRuntime };
  }
  return null;
}

export async function replyAction(state, api, action, root, index, id) {
  const turn = state.activeThreadId === root && state.activeConversation()?.turns[index];
  if (!turn || turn.id !== id) throw new Error("The conversation changed. Reopen the selected reply.");
  if (action === "copy") return turn.items.filter((i) => i.type === "agentMessage" && i.text).map((i) => i.text).join("\n\n");
  if (state.activeConversation().readOnly) return;
  if (action === "branch") return state.forkConversation(turn);
  if (action === "pull") return state.pullReplyToParent(turn);
  if (action === "thumbs_up" || action === "thumbs_down") {
    await api.rpc("feedback/upload", { threadId: turn.threadId || root, classification: action });
    state.toast("Thanks for the feedback");
  }
}
