import { parseUnifiedDiff, diffFileName } from "@app/lib/diff.js";
import { summarizeAgentsFromConversation, agentStatusLabel } from "@modules/workspace-panels/agents";

const read = async (rpc, cwd, ...args) => rpc("command/exec", {
  command: ["git", "-c", "core.quotepath=false", ...args], cwd, timeoutMs: 20000,
});
const out = (data) => String(data?.stdout ?? data?.output ?? "");

function files(diff) {
  return parseUnifiedDiff(diff).map((file) => ({ ...file, path: diffFileName(file) }));
}

export async function review(state, rpc) {
  const chat = state.activeConversation();
  const cwd = chat?.thread?.cwd || state.cwd;
  const last = files(chat?.diff);
  const items = new Map();
  for (const turn of chat?.turns || []) {
    for (const item of turn.items || []) {
      if (item.type !== "fileChange") continue;
      for (const change of item.changes || []) if (change.path) items.set(change.path, change);
    }
  }
  const scratch = () => [...items.values()].map((change) => {
    const diff = String(change.diff || "");
    const header = "--- a/" + change.path + "\n+++ b/" + change.path + "\n";
    const file = files(/^diff --|^--- /m.test(diff) ? diff : header + diff)[0];
    return { ...file, path: change.path };
  });
  if (!cwd) return { status: "empty", last, chat: scratch() };
  const status = await read(rpc, cwd, "status", "--porcelain").catch((error) => ({ exitCode: -1, stderr: error.message }));
  if (status?.exitCode) {
    const missing = status.exitCode === 128 && /not a git repository|不是.*git 仓库/i.test(status.stderr || "");
    return { status: missing ? "nogit" : "error", cwd, last, chat: scratch(),
      error: status.stderr || status.stdout || "Git status failed" };
  }
  const [unstagedDiff, stagedDiff, branch] = await Promise.all([
    read(rpc, cwd, "diff", "--no-ext-diff", "--no-textconv"),
    read(rpc, cwd, "diff", "--cached", "--no-ext-diff", "--no-textconv"),
    read(rpc, cwd, "rev-parse", "--abbrev-ref", "HEAD").catch(() => null),
  ]);
  for (const result of [stagedDiff, unstagedDiff]) {
    if (result?.exitCode) throw new Error(result.stderr || "git diff failed");
  }
  const staged = files(out(stagedDiff));
  const unstaged = files(out(unstagedDiff));
  const untracked = out(status).split(/\r?\n/).filter((s) => s.startsWith("?? ")).map((s) => {
    const path = s.slice(3);
    try { return { path: path.startsWith('"') ? JSON.parse(path) : path }; }
    catch { return { path }; }
  });
  return {
    status: "ready", cwd, branch: chat?.thread?.gitInfo?.branch || (branch?.exitCode ? "" : out(branch).trim()),
    last, staged, unstaged, untracked,
    chat: last.length || staged.length || unstaged.length || untracked.length ? [] : scratch(),
  };
}

export function agents(state) {
  return summarizeAgentsFromConversation(state.activeConversation()).list.map((agent) => ({
    ...agent, label: agentStatusLabel(agent.status),
  }));
}
