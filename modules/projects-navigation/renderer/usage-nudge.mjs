const DAY_MS = 24 * 60 * 60 * 1000;
const THRESHOLDS = [5, 10, 15, 20];

// Keep email addresses out of the preference keys and their on-disk mirror.
export async function codexUsageReminderKey(owner) {
  const bytes = new TextEncoder().encode(String(owner).trim().toLowerCase());
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const id = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `community.codexUsageReminder.${id}`;
}

// A jump over several thresholds produces one notice at the lowest one crossed.
// Record it on display so remounting the sidebar cannot replay the same notice.
export function nextUsageReminder(remaining, resetsAt, previous, now = Date.now()) {
  const threshold = THRESHOLDS.find((level) => remaining <= level);
  if (!threshold || !Number.isFinite(remaining)) return null;
  const reset = Number(resetsAt) * 1000;
  const hasReset = reset > 0 && Number.isFinite(new Date(reset).getTime());
  if (hasReset && reset <= now) return null;
  const active = previous?.until > now && THRESHOLDS.includes(previous.threshold);
  if (active && previous.threshold <= threshold) return null;
  return { threshold, until: hasReset ? reset : active ? previous.until : now + DAY_MS };
}
