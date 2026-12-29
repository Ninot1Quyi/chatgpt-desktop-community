import { digestRange, finalText, fingerprint, userParts, verifyRange } from "./continuity.mjs";

// Local cursors reference native turns. Never store prompts, replies, tools or
// attachment data in preferences.
export const marker = /(?:^|\n)\[Community handoff ([0-9a-f-]{36})\]\r?\nPrior conversation excerpts/;

function userText(turn) {
  const user = turn?.items?.find((item) => item.type === "userMessage");
  return user?.content?.find((part) => part.type === "text")?.text || "";
}

export function boundary(turn) {
  return marker.exec(userText(turn))?.[1];
}

const answer = finalText;

// Codex turn IDs survive streaming and replay. External parsers can instead
// number turns by position, so also compare the text at the saved boundary.
export function turnStamp(runtime, turn) {
  if (!turn?.id) return null;
  if (runtime === "codex") return turn.id;
  if (turn.nativeStamp) return turn.nativeStamp;
  return `${turn.id}:${fingerprint([userText(turn), answer(turn)])}`;
}

function excerpt(value, limit) {
  return (value.length > limit ? `${value.slice(0, limit - 1)}…` : value).trim();
}

function question(turn) {
  return excerpt(userParts(turn).join("\n"), 440);
}

// Older links have no saved end positions. When the next handoff quotes a
// unique preceding turn, exclude any native-only suffix after that turn.
export function legacyEnd(turns, part, next) {
  const text = userText(next);
  const end = part.offset + part.count;
  const start = text.lastIndexOf("\n{");
  let last;
  const quoted = Array.from(text.matchAll(/^User #(\d+) · ([^\n]*)\n(\w+) #\1 · ([^\n]*)/gm)).at(-1);
  if (quoted && text.includes("[End community handoff ")) {
    last = { user: quoted[2], agent: quoted[3], reply: quoted[4] };
  } else {
    if (start < 0 || text.length - start > 9200) return end;
    try {
      last = JSON.parse(text.slice(start + 1)).messages?.at(-1);
    } catch {
      return end;
    }
  }
  if (last?.agent !== part.runtime || !last.user) return end;
  let match;
  for (let i = end - 1; i >= part.offset; i--) {
    const turn = turns[i];
    const user = question(turn).split(marker)[0].trimEnd();
    if (user !== last.user || excerpt(answer(turn), 850) !== last.reply) continue;
    if (match || i === end - 1) return end;
    match = i + 1;
  }
  return match ?? end;
}

// A cursor distinguishes the end of the shared timeline (through) from the
// number of user turns physically present in the receiver's native history.
// Codex stores injected role items without adding user turns to thread/read.
export function receiver(link, runtime) {
  if (!link?.base) return null;
  if (link.cursors?.[runtime]) return link.cursors[runtime];
  // Only the original chat can write back to its source. A manual branch
  // borrows a prefix, never the parent's writable sessions.
  const part = !link.parent && runtime === link.origin ? link.base
    : link.hops.slice(link.shared || 0).findLast((hop) => hop.runtime === runtime);
  if (!part) return null;
  return {
    sessionId: part.sessionId, through: part.at + part.count, count: part.offset + part.count,
    version: part.version, account: part.account,
    ...(part === link.base ? { digest: part.digest, scope: part.scope } : { legacy: true }),
  };
}

function changed() {
  throw new Error("The receiving history changed outside this chat. Sync stopped to protect both histories.");
}

async function verifyReceiver(api, runtime, cursor, link, switching) {
  const { sessionId, count, version } = cursor;
  const codex = runtime === "codex";
  const read = () => api[runtime + "HistoryRead"](sessionId);
  // On ordinary follow-ups a conditional stat is sufficient. Before appending
  // history, always verify the entire destination, including imported ranges.
  let result = codex ? await api.rpc("thread/read", { threadId: sessionId, includeTurns: true })
    : await api[runtime + "HistoryRead"](sessionId, switching ? undefined : version);
  if (version && !switching && result?.unchanged) return cursor;
  if (!codex && result?.turnCount > result?.turns?.length) result = await read();
  const turns = result?.thread?.turns || result?.turns;
  if (result?.thread?.id !== sessionId || result.thread.archived || result.thread.deleted
    || !Array.isArray(turns) || turns.length !== count || (result.turnCount ?? turns.length) !== count
    || turns.at(-1)?.status === "inProgress" || result.thread.status?.type === "active") changed();
  const digest = await verifyRange(turns, 0, count);
  if (cursor.legacy || (count && cursor.digest == null)) {
    for (const part of [link.base, ...link.hops]) {
      if (part.sessionId !== sessionId) continue;
      if (part.seedDigest != null && await verifyRange(turns, 0, part.offset) !== part.seedDigest) changed();
      if ((part.count && turnStamp(runtime, turns[part.offset + part.count - 1]) !== part.tail)
        || (part.digest != null && await verifyRange(turns, part.offset, part.count) !== part.digest)) changed();
    }
  } else if (digest !== cursor.digest) changed();
  return { ...cursor, version: result.version, digest };
}

// Project only completed exchanges from this branch. Tool calls, logs,
// attachments and reasoning are never replayed as user instructions.
export async function nativeSnapshot(turns, from = 0, origin = "codex") {
  const history = [];
  const encoder = new TextEncoder();
  let bytes = 0;
  let start = Date.now();
  for (let i = from; i < turns.length; i++) {
    const turn = turns[i];
    const user = userParts(turn).join("\n");
    const reply = finalText(turn);
    if (!user || !reply.trim() || turn.status !== "completed") {
      throw new Error("Only complete questions and replies can be synced. No message was sent.");
    }
    bytes += encoder.encode(user).length + encoder.encode(reply).length;
    if (bytes > 8 * 1024 * 1024) throw new Error("Native history exceeds 8 MiB. Choose an earlier branch point.");
    history.push({ user, reply, agent: turn.runtime || origin });
    if (Date.now() - start >= 5) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      start = Date.now();
    }
  }
  return history;
}

export function codexItems(history) {
  return history.flatMap(({ user, reply }) => [
    { type: "message", role: "user", content: [{ type: "input_text", text: user }] },
    { type: "message", role: "assistant", phase: "final_answer", content: [{ type: "output_text", text: reply }] },
  ]);
}

export async function preparePull(api, current, root, origin, runtime, link, options) {
  const { turns } = current;
  if (!current.loaded || !turns.length || turns.at(-1).status === "inProgress") {
    throw new Error("Reopen the chat to verify its history before sending");
  }
  const base = link?.base || {
    runtime: origin, sessionId: root, at: 0, offset: 0, count: turns.length,
    tail: turnStamp(origin, turns.at(-1)), version: current.nativeVersion,
    digest: await verifyRange(turns, 0, turns.length), ...options.source,
  };
  const last = link?.hops.at(-1) || base;
  if (link && (!link.base || last.at + last.count !== turns.length)) changed();
  const previous = receiver(link, runtime);
  if (previous?.scope != null && previous.scope !== options.scope) {
    throw new Error("The workspace changed. Restore it or explicitly branch this chat before syncing.");
  }
  if (previous?.account != null && previous.account !== options.account
    && !(previous.legacy && previous.account === options.legacyAccount)) {
    throw new Error("The agent profile changed. Restore the original profile before syncing.");
  }
  const from = previous?.through ?? 0;
  const cursor = previous ? await verifyReceiver(api, runtime, previous, link, from < turns.length) : null;
  const history = await nativeSnapshot(turns, from, origin);
  const offset = (cursor?.count || 0) + (runtime === "codex" ? 0 : history.length);
  let digest = cursor?.digest;
  if (runtime !== "codex") {
    for (const { user, reply } of history) {
      digest = digestRange([{ nativeDigest: fingerprint([user, reply]) }], 0, 1, digest);
    }
  }
  const segment = last !== base && last.nativeSync && last.sessionId === cursor?.sessionId
    && last.runtime === runtime && !history.length ? last : {
      id: crypto.randomUUID(), runtime, at: turns.length, offset, count: 0, nativeSync: true,
      ...(runtime === "codex" && { codexContext: true }),
    };
  return {
    base, segment, sessionId: cursor?.sessionId, history,
    cursor: { through: turns.length, count: offset, digest, version: cursor?.version,
      account: options.account, scope: options.scope },
    kind: cursor ? "pull" : "fork",
  };
}
