// The index belongs to a loaded timeline. Only positions survive a scan, never
// another copy of the messages. Child branches always get a fresh index.
const indexes = new WeakMap();
const rule = /(?:不得|不许|禁止|不要|不能|不[能可再]?[改动写删]|不允许|先别|暂[不时]|只[读看查做能]|仅[限做]|必须|务必|保留|兼容|遵守|约束|限制|要求|撤销|取消|改为|改成|放弃|确认|保持|原样|决定|等我|同意|允许|批准|记住|别再|停止|不对|纠正|更正|应该|需要|采用|方案定|就按|按原|表头|read[ -]?only|do not|don['’]t|never|must|keep|preserve|avoid|instead|cancel|stop|wait for|without|revert|no[_ -]|approved?|require|constraint|correction|agreed)/i;
const restrict = /只读|先别(?:改|动|写)|先不(?:改|动|写)|仅分析|不要(?:动手|修改代码)|read[ -]?only|do not (?:edit|write|modify)/i;
const release = /(?:现在|可以|允许|开始|确认)(?:可以)?(?:动手|改代码|修改|写入|实施)|取消只读|解除只读|(?:go ahead and|you (?:may|can)) (?:edit|write|implement)/i;

export function userParts(turn) {
  return (turn?.items || []).filter((item) => item.type === "userMessage")
    .flatMap((item) => (item.content || []).filter((p) => p.type === "text" && typeof p.text === "string")
      .map((p) => p.text.split(/(?:^|\r?\n\r?\n)(?:Referenced paths|Attached local images):\r?\n/)[0].trim()))
    .filter(Boolean);
}

export function finalText(turn) {
  return turn?.items?.findLast((i) => i.type === "agentMessage" && i.phase !== "commentary")?.text || "";
}

// Keep corrections separate even when several user items share a native turn.
function scan(index, turns, end) {
  for (; index.length < end; index.length++) {
    const pos = index.length;
    const parts = userParts(turns[pos]);
    for (let i = 0; i < parts.length; i++) {
      const text = parts[i].replace(/^>.*$/gm, "").trim();
      if (!text) continue;
      if (i || rule.test(text)) index.rules.push([pos, i]);
      if (restrict.test(text)) index.readOnly = true;
      else if (release.test(text)) index.readOnly = false;
    }
  }
  index.last = end ? new WeakRef(turns[end - 1]) : null;
  return index;
}

function emptyIndex() {
  return { length: 0, rules: [], readOnly: false };
}

export async function indexTimeline(turns, key) {
  const prior = key && indexes.get(key);
  const index = prior && prior.length <= turns.length && turns[prior.length - 1] === prior.last?.deref()
    ? prior : emptyIndex();
  while (index.length < turns.length) {
    scan(index, turns, Math.min(turns.length, index.length + 384));
    if (index.length < turns.length) await new Promise((resolve) => setTimeout(resolve, 0));
  }
  if (key) indexes.set(key, index);
  return index;
}

export function referencedTurn(turns, request) {
  const direct = /第\s*(\d+)\s*轮|\bturn\s*#?\s*(\d+)\b/i.exec(request);
  if (!direct) return;
  const number = Number(direct[1] || direct[2]);
  if (!turns[number - 1]) throw new Error("The requested turn is outside this branch.");
  return number;
}

function supportingText(turns, request) {
  const number = referencedTurn(turns, request);
  if (number) {
    const turn = turns[number - 1];
    return { turn: number, user: userParts(turn).join("\n"), reply: finalText(turn) };
  }
  // An ordinal without its list is ambiguous. Use the nearest intact list.
  const match = /第\s*([一二三四五六七八九\d]+)\s*(?:个|条|种|项|套|点|步)|(?:option|suggestion|proposal)\s*#?(\d+)|\b(first|second|third) (?:option|suggestion|proposal)\b/i.exec(request);
  if (!match) return;
  const n = Number(match[1] || match[2]) || (match[3]
    ? ["first", "second", "third"].indexOf(match[3].toLowerCase()) + 1
    : "一二三四五六七八九".indexOf(match[1]) + 1);
  for (let i = turns.length - 1; i >= 0; i--) {
    const text = finalText(turns[i]);
    if (!text || text.length > 100000) continue;
    const markers = text.match(/^\s*(?:[-*+]\s+|\d+[.、)]\s*|(?:方案|建议)[一二三四五六七八九\d]+)/gm);
    if (n && markers?.length >= n) return { turn: i + 1, reply: text };
  }
  if (/^(?:请|就)?(?:按|用|选|采用|照|执行|继续|改成|use |go with |choose )?(?:第|option |the (?:first|second|third))/i.test(request.trim())) {
    throw new Error("Which option should I continue with? Include the numbered list or quote the option.");
  }
}

// Summarize observable outcomes, not commands, logs, reasoning or file bodies.
function outcomes(turns) {
  const results = [];
  for (let i = turns.length - 1; i >= Math.max(0, turns.length - 24) && results.length < 4; i--) {
    const turn = turns[i];
    const items = turn.items || [];
    const failures = items.filter((item) => item.type === "commandExecution" &&
      (item.status === "failed" || Number.isInteger(item.exitCode) && item.exitCode !== 0)).length;
    const edits = items.filter((item) => item.type === "fileChange" && item.status === "completed").length;
    if (failures || edits || ["failed", "interrupted"].includes(turn.status)) {
      results.unshift({ turn: i + 1, status: turn.status, failedCommands: failures, fileChanges: edits });
    }
  }
  return results;
}

export function isReadOnly(index, request = "") {
  return restrict.test(request) || (index.readOnly && !release.test(request));
}

export function taskState(turns, request = "", index = scan(emptyIndex(), turns, turns.length)) {
  const unique = new Map();
  let size = 0;
  for (const [pos, i] of index.rules) {
    const text = userParts(turns[pos])[i]?.replace(/^>.*$/gm, "").trim();
    if (!text) continue;
    if (!unique.delete(text)) size += text.length;
    if (size > 9000) throw new Error("Required user instructions are too long to hand off safely. Narrow the context first.");
    unique.set(text, { turn: pos + 1, item: i + 1, text });
  }
  const rules = [...unique.values()];
  const reference = supportingText(turns, request);
  const evidence = outcomes(turns);
  return {
    ...(rules.length && { userDecisionsAndCorrections: rules }),
    ...(reference && { referencedAnswer: reference }),
    ...(evidence.length && { observedOutcomes: evidence }),
    ...(isReadOnly(index, request) && { readOnly: true }),
  };
}

// Content fingerprint for detecting accidental edits to saved ranges. Native
// IDs may change on replay. Hash the visible user and answer content instead.
export function fingerprint(values, seed = 2166136261) {
  let hash = seed;
  for (const value of values) {
    hash = Math.imul(hash ^ value.length, 16777619);
    for (let i = 0; i < value.length; i++) hash = Math.imul(hash ^ value.charCodeAt(i), 16777619);
  }
  return hash >>> 0;
}

export function digestRange(turns, offset, count, seed) {
  let hash = seed;
  for (let i = offset; i < offset + count; i++) {
    const turn = turns[i];
    if (!turn) throw new Error("Missing history at the selected boundary");
    const stamp = nativeDigest(turn);
    hash = Math.imul((hash ?? 2166136261) ^ stamp, 16777619) >>> 0;
  }
  return hash;
}

export function nativeDigest(turn) {
  return turn.nativeDigest ?? fingerprint([...userParts(turn), finalText(turn)]);
}

// Yield on long imported histories so selection, paint and cancel events get a turn.
export async function verifyRange(turns, offset, count) {
  let hash;
  let start = Date.now();
  for (let i = 0; i < count; i += 64) {
    hash = digestRange(turns, offset + i, Math.min(64, count - i), hash);
    if (Date.now() - start >= 5 && i + 64 < count) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      start = Date.now();
    }
  }
  return hash;
}
