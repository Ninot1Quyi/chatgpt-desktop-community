export {
  HANDOFF_KEY,
  activeCodexId,
  canSwitchAgent,
  createHandoffSlice,
  displayItem,
  readHandoffs,
} from "./handoff.mjs";
export { turnStamp } from "./pull.mjs";
export { requestInThread, reserve } from "./local-sync.mjs";
export { fingerprint, nativeDigest } from "./continuity.mjs";
export { watchHistoryCache } from "./history-cache.mjs";
export { createSteeringSlice, externalPrompt, messageInput, validateSteeredTurns } from "./steering.mjs";

export function createConversationState(readPreference) {
  return {
    activeThreadId: null,
    conversations: {},
    pendingNewThread: false,
    cwd: readPreference("composer.cwd", null),
    draftProjectId: readPreference("composer.projectId", null),
    runtime: readPreference("composer.runtime", "codex"),
    modelSelections: readPreference("composer.models", {
      codex: readPreference("composer.model", null),
    }),
    model: readPreference("composer.model", null),
    effort: readPreference("composer.effort", null),
    serviceTier: readPreference("composer.serviceTier", null),
    permission: readPreference("composer.permission", "ask"),
    mode: readPreference("composer.mode", "codex"),
    planMode: readPreference("composer.planMode", false),
    externalRunContexts: {},
    queue: [],
    approvals: [],
  };
}

export function enqueueConversationMessage(queue, message, id) {
  return [
    ...(Array.isArray(queue) ? queue : []),
    {
      id,
      ...message,
    },
  ];
}

export function removeConversationQueueItem(queue, threadId, id) {
  return (Array.isArray(queue) ? queue : []).filter(
    (item) => item.threadId !== threadId || item.id !== id,
  );
}

export function allocateExternalTextSegment(context, kind) {
  if (!context?.runId) throw new Error("External run context requires a runId");
  if (kind !== "message" && kind !== "reasoning") {
    throw new Error(`Unsupported external stream segment: ${kind}`);
  }
  if (context.activeTextKind === kind && context.activeTextItemId) {
    return { context, itemId: context.activeTextItemId };
  }

  const streamSegmentIndex = Number(context.streamSegmentIndex || 0) + 1;
  const itemId = `${kind === "message" ? "external-message" : "external-reasoning"}:${context.runId}:${streamSegmentIndex}`;
  return {
    context: {
      ...context,
      streamSegmentIndex,
      activeTextKind: kind,
      activeTextItemId: itemId,
    },
    itemId,
  };
}

export function markExternalToolSegment(context, toolCallId) {
  if (!context || !toolCallId) return context;
  const seenToolCallIds = Array.isArray(context.seenToolCallIds)
    ? context.seenToolCallIds
    : [];
  if (seenToolCallIds.includes(toolCallId)) return context;
  return {
    ...context,
    activeTextKind: null,
    activeTextItemId: null,
    seenToolCallIds: [...seenToolCallIds, toolCallId],
  };
}

export function reconcileExternalTurns(parsedTurns, localTurns, localTurnId) {
  const local = Array.isArray(localTurns) ? localTurns : [];
  const streamedTurn = local.find((turn) => turn.id === localTurnId);
  const completedLocal = local.map((turn) =>
    turn.id === localTurnId ? { ...turn, status: "completed" } : turn
  );

  if (!Array.isArray(parsedTurns) || parsedTurns.length === 0) {
    return completedLocal;
  }
  if (!streamedTurn) return parsedTurns;

  const streamedOutput = (streamedTurn.items || []).filter((item) => item.type !== "userMessage");
  const result = [...parsedTurns];
  const currentIndex = result.length - 1;
  const current = result[currentIndex];
  const parsedItems = Array.isArray(current.items) ? current.items : [];
  const parsedOutput = parsedItems.filter((item) => item.type !== "userMessage");
  const parsedUserItems = parsedItems.filter((item) => item.type === "userMessage");
  const streamedUserItems = (streamedTurn.items || []).filter((item) => item.type === "userMessage");
  if (streamedUserItems.length > 1) {
    // A single run can span multiple persisted user turns. Keep their order
    // and replace only the first prompt (it can contain private pull data).
    const start = Math.min(local.indexOf(streamedTurn), currentIndex);
    const first = result[start];
    const items = [...first.items];
    const index = items.findIndex((item) => item.type === "userMessage");
    if (index !== -1) items[index] = streamedUserItems[0];
    result[start] = { ...first, id: streamedTurn.id, items };
    if (start === currentIndex && parsedUserItems.length <= 1) {
      const live = streamedTurn.items.map(({ steerPrompt, ...item }) => item);
      const final = parsedOutput.at(-1);
      if (final?.type === "agentMessage" && live.at(-1)?.text !== final.text) live.push(final);
      result[start].items = live;
    }
    return result;
  }
  const compatibleParsedOutput = parsedOutput.length === streamedOutput.length
    && parsedOutput.every((item, index) => item.type === streamedOutput[index]?.type);
  // A tool-only preview or a different grouping of ACP chunks must not
  // displace the final message returned by the runtime.
  const authoritative = (parsedOutput.length > 0 && streamedTurn.runtime === "claude")
    || (streamedTurn.runtime === "antigravity" && !compatibleParsedOutput
      && parsedOutput.findLast((item) => item.type !== "reasoning")?.type === "agentMessage");
  const reconciledOutput = streamedOutput.length === 0 || authoritative
    ? parsedOutput
    : compatibleParsedOutput
    ? parsedOutput.map((item, index) => ({
        ...item,
        id: streamedOutput[index].id,
      }))
    : streamedOutput;
  result[currentIndex] = {
    ...current,
    id: streamedTurn.id,
    status: current.status === "failed" || current.status === "interrupted" ? current.status : "completed",
    items: [
      ...(streamedUserItems.length ? streamedUserItems : parsedUserItems),
      ...reconciledOutput,
    ],
  };
  return result;
}
