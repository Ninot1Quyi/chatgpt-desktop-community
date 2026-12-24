export const WORK_ITEM_TYPES = new Set([
  "commandExecution", "mcpToolCall", "dynamicToolCall",
  "webSearch", "sleep", "hookPrompt",
  "fileChange", "collabAgentToolCall", "subAgentActivity",
]);

// Keep the original stream intact for history reconciliation. Only the most
// recent thought in this turn is visible and searchable.
export function latestThought(items, streaming = false) {
  return items.findLast((item, index) => item.type === "reasoning" && (
    (streaming && index === items.length - 1)
    || item.summary?.some(Boolean) || item.content?.some(Boolean)
  ));
}

export function groupTurnActivity(items, { showReasoning, streaming }) {
  const segments = [];
  const thought = showReasoning && latestThought(items, streaming);
  let thoughtRow;
  let work;
  for (const [index, item] of items.entries()) {
    if (item.type === "reasoning") {
      // Replace the first thought in place without splitting the command list,
      // even if the first tool was already running when the thought arrived.
      if (thought && !thoughtRow) {
        thoughtRow = { kind: "item", item: thought, index };
        segments.push(thoughtRow);
      }
      continue;
    }
    if (item.type === "agentMessage" && !item.text) continue;
    if (!WORK_ITEM_TYPES.has(item.type)) {
      if (work) segments.push(work);
      work = null;
      segments.push({ kind: "item", item, index });
      continue;
    }

    const subAgentKind = item.type === "subAgentActivity" ? item.kind || "interacted" : null;
    if (!work || work.subAgentKind !== subAgentKind) {
      if (work) segments.push(work);
      work = { kind: "work", items: [], index, subAgentKind };
    }
    work.items.push(item);
  }
  if (work) segments.push(work);
  const active = streaming ? (thoughtRow && thought === items.at(-1) ? thoughtRow : segments.at(-1)) : null;
  return { segments, active };
}
