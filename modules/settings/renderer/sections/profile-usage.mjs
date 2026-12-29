function daysBefore(date, days) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() - days);
}

function dateKey(date) {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("-");
}

function toDateOnly(value) {
  if (typeof value === "string") {
    const match = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (match) {
      const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
      return dateKey(date) === value ? date : null;
    }
  }
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

export function normalizeUsageBuckets(usage) {
  const buckets = Array.isArray(usage?.dailyUsageBuckets) ? usage.dailyUsageBuckets : [];
  return buckets
    .map((bucket) => {
      const date = toDateOnly(bucket.startDate || bucket.date || bucket.day);
      const tokens = Number(bucket.tokens ?? bucket.totalTokens ?? 0);
      return date && Number.isFinite(tokens)
        ? {
            key: dateKey(date),
            date,
            tokens,
          }
        : null;
    })
    .filter(Boolean)
    .sort((a, b) => a.date - b.date);
}

// QuickJS doesn't ship the optional Intl extension. Keep the same date
// boundaries and compact labels in the two supported locales.
const shortMonths = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
function dayLabel(date, year = false) {
  if (globalThis.Intl?.DateTimeFormat) {
    return date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: year ? "numeric" : undefined });
  }
  return shortMonths[date.getMonth()] + " " + date.getDate() + (year ? ", " + date.getFullYear() : "");
}

function monthlySeries(buckets, today, language) {
  const totals = new Map();
  const first = new Date(today.getFullYear(), today.getMonth() - 11, 1);
  for (const bucket of buckets) {
    if (bucket.date < first || bucket.date > today) continue;
    const key = bucket.key.slice(0, 7);
    totals.set(key, (totals.get(key) || 0) + bucket.tokens);
  }
  const intl = globalThis.Intl?.DateTimeFormat;
  const month = intl && new intl(language, { month: "short" });
  const monthYear = intl && new intl(language, { month: "short", year: "numeric" });
  return Array.from({ length: 12 }, (_, i) => {
    const date = new Date(first.getFullYear(), first.getMonth() + i, 1);
    const key = dateKey(date).slice(0, 7);
    // A missing month is different from a reported zero.
    const tokens = totals.get(key) ?? null;
    const zh = language.startsWith("zh");
    const label = month?.format(date) ?? (zh ? date.getMonth() + 1 + "月" : shortMonths[date.getMonth()]);
    const fullLabel = monthYear?.format(date) ?? (zh ? date.getFullYear() + "年" + label : label + " " + date.getFullYear());
    return { key, label, fullLabel, tokens, value: tokens ?? 0 };
  });
}

export function buildTokenSeries(usage, mode, now = new Date(), language = "en-US") {
  const normalized = normalizeUsageBuckets(usage);
  const today = toDateOnly(now) || toDateOnly(new Date());
  if (mode === "monthly") return monthlySeries(normalized, today, language);

  if (mode === "weekly") {
    const weeks = [];
    for (let i = 11; i >= 0; i -= 1) {
      const end = daysBefore(today, i * 7);
      const start = daysBefore(today, i * 7 + 6);
      let tokens = 0;
      for (const bucket of normalized) {
        if (bucket.date >= start && bucket.date <= end) tokens += bucket.tokens;
      }
      weeks.push({
        key: `${dateKey(start)}:${dateKey(end)}`,
        label: dayLabel(end),
        tokens,
        value: tokens,
      });
    }
    return weeks;
  }

  const byDay = new Map(normalized.map((bucket) => [bucket.key, bucket.tokens]));
  let cumulative = 0;
  return Array.from({ length: 14 }, (_, i) => {
    const date = daysBefore(today, 13 - i);
    const key = dateKey(date);
    const tokens = byDay.get(key) || 0;
    cumulative += tokens;
    return {
      key,
      label: dayLabel(date),
      tokens,
      value: mode === "cumulative" ? cumulative : tokens,
    };
  });
}

export function recentUsageRows(usage, limit = 6) {
  return normalizeUsageBuckets(usage)
    .filter((bucket) => bucket.tokens > 0)
    .slice(-limit)
    .reverse()
    .map((bucket) => ({
      key: bucket.key,
      label: dayLabel(bucket.date, true),
      tokens: bucket.tokens,
    }));
}
