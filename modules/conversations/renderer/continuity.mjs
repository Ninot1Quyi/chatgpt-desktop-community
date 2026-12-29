// The index belongs to a loaded timeline. Only positions survive a scan, never
// another copy of the messages. Child branches always get a fresh index.
const indexes = new WeakMap();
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
      if (restrict.test(text)) index.readOnly = true;
      else if (release.test(text)) index.readOnly = false;
    }
  }
  index.last = end ? new WeakRef(turns[end - 1]) : null;
  return index;
}

function emptyIndex() {
  return { length: 0, readOnly: false };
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

export function isReadOnly(index, request = "") {
  return restrict.test(request) || (index.readOnly && !release.test(request));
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
