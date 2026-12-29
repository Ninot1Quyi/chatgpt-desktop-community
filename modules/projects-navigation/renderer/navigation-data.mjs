export function flattenPluginList(result) {
  const flat = [];
  for (const marketplace of result?.marketplaces || []) {
    for (const plugin of marketplace.plugins || []) {
      flat.push({ ...plugin, _marketplace: marketplace.name, _marketplacePath: marketplace.path });
    }
  }
  return flat;
}

// Normalize github.search_prs results into inbox rows.
export function parsePrSearch(r) {
  let data = r?.structuredContent ?? null;
  if (!data) {
    const text = r?.content?.[0]?.text;
    if (typeof text === "string" && (text.startsWith("{") || text.startsWith("["))) {
      try { data = JSON.parse(text); } catch { data = null; }
    }
  }
  const list = data?.pullRequests || data?.prs || data?.items || data?.results || (Array.isArray(data) ? data : []);
  return (list || []).map((p) => ({
    number: p.number,
    title: p.title,
    url: p.url || p.html_url,
    state: p.merged || p.state === "merged" ? "MERGED" : (p.state || "open").toUpperCase(),
    headRefName: p.headRefName || p.head?.ref || p.headBranch,
    updatedAt: p.updatedAt || p.updated_at,
    isDraft: !!(p.isDraft ?? p.draft),
    author: { login: p.author?.login || p.user?.login, avatarUrl: p.author?.avatarUrl || p.author?.avatar_url || p.user?.avatar_url },
    repo: p.repository?.full_name || p.repositoryFullName || p.repo,
    additions: p.additions,
    deletions: p.deletions,
    reviewRequests: p.reviewRequests || [],
  })).filter((p) => p.url);
}

// Tiny field extractor for automation.toml (no full TOML parser needed).
export function parseAutomationToml(text) {
  const str = (key) => {
    const m = text.match(new RegExp(`^${key}\\s*=\\s*"([^"]*)"`, "m"));
    return m ? m[1] : null;
  };
  const cwds = text.match(/^cwds\s*=\s*\[\s*"([^"]*)"/m);
  const rrule = str("rrule");
  return {
    id: str("id"),
    name: str("name"),
    status: (str("status") || "PAUSED").toUpperCase(),
    model: str("model"),
    effort: str("reasoning_effort"),
    cwd: cwds ? cwds[1] : null,
    schedule: humanizeRRule(rrule),
    rrule,
  };
}

// RRULE → short English label, e.g. "Every 5 minutes" / "Daily at 11:00 AM".
// A WEEKLY rule covering all seven days is presented as "Daily", like the
// reference; MO–FR becomes "Weekdays".
function humanizeRRule(rrule) {
  if (!rrule) return null;
  const body = rrule.replace(/^RRULE:/i, "");
  const freq = /FREQ=(\w+)/i.exec(body)?.[1]?.toUpperCase();
  const interval = Number(/INTERVAL=(\d+)/i.exec(body)?.[1] ?? 1) || 1;
  const hour = /BYHOUR=(\d+)/i.exec(body)?.[1];
  const minute = String(/BYMINUTE=(\d+)/i.exec(body)?.[1] ?? "0").padStart(2, "0");
  const byday = /BYDAY=([A-Z,]+)/i.exec(body)?.[1]?.toUpperCase() || "";
  const at12h = () => {
    const h = Number(hour);
    return `${h % 12 === 0 ? 12 : h % 12}:${minute} ${h < 12 ? "AM" : "PM"}`;
  };
  switch (freq) {
    case "MINUTELY": return interval === 1 ? "Every minute" : `Every ${interval} minutes`;
    case "HOURLY": return interval === 1 ? "Every hour" : `Every ${interval} hours`;
    case "DAILY":
      if (interval > 1) return `Every ${interval} days`;
      return hour != null ? `Daily at ${at12h()}` : "Daily";
    case "WEEKLY": {
      if (interval > 1) return `Every ${interval} weeks`;
      const days = byday.split(",").filter(Boolean);
      const all7 = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"].every((d) => days.includes(d));
      if (all7) return hour != null ? `Daily at ${at12h()}` : "Daily";
      const weekdays = ["MO", "TU", "WE", "TH", "FR"].every((d) => days.includes(d)) && days.length === 5;
      if (weekdays) return hour != null ? `Weekdays at ${at12h()}` : "Weekdays";
      return hour != null ? `Weekly at ${at12h()}` : "Weekly";
    }
    case "MONTHLY": return "Monthly";
    default: return null;
  }
}

export function pluginName(p) {
  return p.interface?.displayName || p.name || p.id || "Plugin";
}

// The reference pins this exact Featured set, in this order (ids matched by
// their slug before the "@marketplace").
export const FEATURED_SLUGS = [
  "computer-use", "chrome", "spreadsheets", "presentations", "data-analytics", "github",
  "investment-banking", "public-equity-investing", "sales", "google-drive", "gmail",
  "slack", "notion", "outlook-email", "google-calendar", "figma", "outlook-calendar",
  "app-69312da8e4dc81919370cb86fd172b6c", // Adobe (formerly Photoshop)
];
// Only the first few Featured cards are shown; the rest collapse into a
// "See X, Y, and N more" row (reference behavior).
export const FEATURED_VISIBLE = 6;
export const CATEGORY_ORDER = [
  "Productivity", "Creativity", "Developer Tools", "Business & Operations", "Data & Analytics",
  "Communication", "Education & Research", "Security", "Finance", "Healthcare", "Travel",
  "Entertainment", "Other",
];
export const pluginSlug = (p) => String(p.id || "").split("@")[0];

// Connector ids read as "connector_openai_codex_document_control" — the
// reference detail page renders them title-cased ("Codex Document Control").
export function appDisplayName(a) {
  const raw = a.displayName || a.name || a.id || "";
  const words = raw
    .replace(/^connector_/, "")
    .split(/[_\-\s]+/)
    .filter(Boolean);
  // "connector_openai_codex_document_control" → "Codex Document Control".
  if (words[0] && words[0].toLowerCase() === "openai") words.shift();
  return words.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
}
