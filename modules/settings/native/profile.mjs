import { buildTokenSeries, recentUsageRows } from "../renderer/sections/profile-usage.mjs";

// The raw usage history stays in the logic context. Mode and language changes
// re-project it locally without re-reading the account or the threads database.
export function createProfile(api) {
  let session, displayed, previousMode, previousLanguage, previousUsage;
  let mode = "daily";

  async function insights(report, home) {
    if (home) {
      try {
        const query = [
          "SELECT COUNT(*) FROM threads",
          "SELECT reasoning_effort, COUNT(*) FROM threads WHERE reasoning_effort != '' GROUP BY reasoning_effort ORDER BY COUNT(*) DESC LIMIT 1",
          "SELECT COUNT(*) FROM threads WHERE reasoning_effort != ''",
        ].join("; ");
        const result = await api.rpc("command/exec", {
          command: ["sqlite3", "-readonly", "-separator", "|", home + "/state_5.sqlite", query],
          timeoutMs: 8000,
        });
        const [count, effort, total] = String(result?.stdout || "").trim().split(/\r?\n/);
        if (/^\d+$/.test(count)) {
          const [level, used] = (effort || "").split("|");
          const labels = { low: "Light", medium: "Medium", high: "High", xhigh: "Extra High", max: "Max", none: "None", minimal: "Minimal" };
          report.info = { ...report.info, chats: count };
          if (level && total > 0 && Number.isFinite(+used)) {
            report.info.reasoning = labels[level] || level;
            report.info.percent = Math.round(100 * used / total);
          }
          return;
        }
      } catch {
        // sqlite3 is optional. Ask the server for the bounded first page.
      }
    }
    const list = await api.rpc("thread/list", {
      limit: 100, sortKey: "updated_at", sortDirection: "desc", useStateDbOnly: true,
    });
    report.info = { ...report.info, chats: list.nextCursor ? "100+" : String(list.data?.length || 0) };
  }

  function load(user, home) {
    const report = { user, info: { loading: true } };
    api.rpc("account/usage/read", null).then((usage) => {
      report.usage = usage;
      report.info = { ...report.info, loading: false, summary: usage?.summary };
    }).catch((error) => {
      report.info = { ...report.info, loading: false, error: error.message || "Usage data is not available" };
    });
    api.rpc("skills/list", {}).then((response) => {
      const groups = response?.skills || response?.data || (Array.isArray(response) ? response : []);
      const names = new Set(groups.flatMap((group) =>
        (group.skills || []).map((s) => s.interface?.displayName || s.name || s.path)));
      report.info = { ...report.info, skills: names.size || groups.length };
    }).catch(() => {});
    insights(report, home).catch(() => {});
    return report;
  }

  function sync(state, patch) {
    const user = state.ui.settingsOpen && state.ui.settingsSection === "profile" &&
      (state.account?.id || state.account?.email || state.account?.type || "local");
    if (user !== session?.user) {
      if (!user && !session) return;
      session = user && load(user, state.codexHome || (state.appInfo?.home && state.appInfo.home + "/.codex"));
      mode = "daily";
    }
    if (displayed !== session?.info) {
      displayed = session?.info;
      patch.profileReport = displayed || null;
    }
    const language = state.ui.language;
    if (previousMode === mode && previousUsage === session?.usage && previousLanguage === language) return;
    previousMode = mode;
    previousLanguage = language;
    previousUsage = session?.usage;
    if (!session) {
      patch.tokenChart = null;
      return;
    }
    const series = buildTokenSeries(session.usage, mode, new Date(), language);
    const rows = mode === "monthly" ? series.filter((bucket) => bucket.tokens != null).reverse()
      : recentUsageRows(session.usage);
    patch.tokenChart = { mode, series, rows };
  }

  return { sync, select(value) { mode = value; } };
}
