export function messageInput(text, images, mentions) {
  const input = [];
  if (text) input.push({ type: "text", text, text_elements: [] });
  for (const m of mentions) input.push({ type: "mention", name: m.name, path: m.path });
  for (const path of images) input.push({ type: "localImage", path });
  return input;
}

export function externalPrompt(text, images, mentions, context) {
  const parts = [text];
  if (mentions.length) parts.push("Referenced paths:\n" + mentions.map((m) => m.path || m.name).filter(Boolean).join("\n"));
  if (images.length) parts.push("Attached local images:\n" + images.join("\n"));
  if (context) parts.push(context);
  return parts.filter(Boolean).join("\n\n");
}

// A CLI can persist several corrections as a single user message. Never
// claim an independently appended native turn as part of a linked chat.
export function validateSteeredTurns(turns, local) {
  const parts = local.items.filter((item) => item.steerPrompt).map((item) => item.steerPrompt);
  if (!parts.length) return false;
  const actual = turns.flatMap((turn) => turn.items.filter((item) => item.type === "userMessage")
    .map((item) => item.content.filter((part) => part.type === "text").map((part) => part.text).join("")));
  const normalize = (text) => text.replace(/\r\n/g, "\n").trim();
  return normalize(actual.join("\n")) === normalize(parts.join("\n"));
}

export function createSteeringSlice(set, get, { api, runtimeForThread, enqueue }) {
  function defer(message) {
    set((state) => ({ queue: enqueue(state.queue, message, message.id) }));
  }

  async function route(message) {
    const { id, threadId, runtime, text, images, mentions, steerTurnId } = message;
    const state = get();
    const conv = state.conversations[threadId];
    const link = state.handoffs[threadId];
    const turnId = conv?.activeTurnId;
    const running = conv?.runRuntime || link?.hops.at(-1)?.runtime || runtimeForThread(conv?.thread, threadId);
    if (!steerTurnId || steerTurnId !== turnId || running !== runtime || state.providers[runtime] !== "enabled"
      || state.isChatHidden(threadId)) return defer(message);

    const codex = runtime === "codex";
    const context = !codex && Object.values(state.externalRunContexts).find((run) =>
      run.threadId === threadId && run.turnId === turnId && run.runtime === runtime);
    if (codex ? turnId.startsWith("local-turn:") : !context?.steering) return defer(message);

    const input = messageInput(text, images, mentions);
    const itemId = "steer:" + id;
    const prompt = codex ? null : externalPrompt(text, images, mentions);
    // Codex can acknowledge a steer well before it emits the user item.
    // Correlate that later echo by client ID, even for identical messages.
    state._upsertItem(threadId, turnId, {
      id: itemId, type: "userMessage", content: input,
      ...(codex ? { clientId: id } : { steerPrompt: prompt }),
    }, true);
    let failure;
    try {
      if (codex) {
        await api.rpc("turn/steer", {
          threadId: link?.sessions.codex || threadId, expectedTurnId: turnId, input, clientUserMessageId: id,
        });
        return;
      }
      const { runId } = context;
      set({ externalRunContexts: {
        ...state.externalRunContexts,
        [runId]: { ...context, activeTextKind: null, activeTextItemId: null },
      } });
      if (await api.agentRuntimeSteer({ runId, runtime, prompt })) return;
    } catch (error) {
      failure = error;
    }

    // Only replay a definite rejection. A lost acknowledgement can mean the
    // agent already acted on the instruction.
    const current = get();
    const target = current.conversations[threadId] ? threadId
      : conv.renderKey && Object.keys(current.conversations).find((key) => current.conversations[key].renderKey === conv.renderKey);
    if (current.conversations[target]?.activeTurnId === turnId) {
      current._mutateConv(target, (chat) => ({
        ...chat,
        turns: chat.turns.map((turn) => turn.id !== turnId ? turn
          : { ...turn, items: turn.items.filter((item) => item.id !== itemId) }),
      }));
    }
    if (failure && !(codex && /no active turn|not (?:active|running)|turn (?:id )?mismatch|method not found|unsupported method/i.test(failure.message))) {
      current.toast("Could not confirm delivery: " + failure.message, "error");
      return;
    }
    if (!target || current.isChatHidden(target)) return;
    defer({ ...message, threadId: target, steerTurnId: null });
    if (!current.isTurnActive(target)) current.flushQueue(target);
  }

  return {
    sendDuringTurn: route,
    // Handle input sent during thread creation, a pull or ACP initialization.
    // Bind it to the original run even if the user has navigated away.
    drainSteering(threadId, localTurnId) {
      if (!localTurnId?.startsWith("local-turn:")) return;
      const pending = get().queue.filter((item) => item.threadId === threadId && item.steerTurnId === localTurnId);
      if (!pending.length) return;
      set((state) => ({ queue: state.queue.filter((item) => !pending.includes(item)) }));
      const steerTurnId = get().conversations[threadId]?.activeTurnId;
      for (const item of pending) void route({ ...item, steerTurnId });
    },
  };
}
