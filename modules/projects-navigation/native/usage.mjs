import { codexUsageReminderKey, nextUsageReminder } from "../renderer/usage-nudge.mjs";
import { stored, persist } from "@modules/preferences/state";
import { runtimeConnected, hasExternalProvider, RUNTIME_IDS } from "@modules/agent-runtimes/state";
import { codexBillingDetails, codexRateLimitSections, codexRateLimitWindows, codexRemainingPercent, codexResetDate } from "@modules/agent-runtimes/usage";
import { pollWhileVisible, whileVisible } from "@app/lib/visibility.mjs";
import { planLabel } from "@app/store.js";
import { kimiDetails } from "@modules/agent-runtimes/kimi-usage";

function sections(data) {
  return codexRateLimitSections(data).map(({ id, title, snapshot }) => ({
    id, title, reached: snapshot.rateLimitReachedType?.replaceAll("_", " "),
    windows: codexRateLimitWindows(snapshot).map(({ id, label, window }) => ({
      id, label, remaining: codexRemainingPercent(window),
      duration: window.windowDurationMins, reset: codexResetDate(window.resetsAt, true),
    })),
  })).filter((section) => section.windows.length > 0);
}

export function createUsage(store, api, prepareConnection) {
  let owner, stop, reminder, shown, previous, timer;
  let details, polling, previousDetails, previousKimi;
  function dismiss() {
    clearTimeout(timer);
    reminder = null;
  }
  function watch(key) {
    let live = true;
    let last;
    let limitId = "codex";
    let history = stored(key, null);
    function update(snapshot) {
      const current = snapshot?.primary;
      const remaining = codexRemainingPercent(current);
      if (remaining == null || (snapshot.limitId && snapshot.limitId !== limitId)) return;
      last = {
        ...current,
        resetsAt: current.resetsAt ?? last?.resetsAt,
        windowDurationMins: current.windowDurationMins ?? last?.windowDurationMins,
      };
      const next = nextUsageReminder(remaining, last.resetsAt, history);
      if (next) {
        history = next;
        persist(key, next);
        dismiss();
        timer = setTimeout(dismiss, 10000);
      } else if (!reminder || remaining > reminder.threshold) {
        dismiss();
        return;
      }
      reminder = { remaining, threshold: history.threshold, reset: codexResetDate(last.resetsAt, true),
        weekly: last.windowDurationMins >= 7 * 24 * 60 - 1 };
    }
    const unsubscribe = store.getState().onCodexRateLimits(update);
    api.rpc("account/rateLimits/read", null).then(({ rateLimits }) => {
      if (!live || last) return;
      limitId = rateLimits?.limitId || "codex";
      update(rateLimits);
    }).catch(() => {});
    return () => { live = false; unsubscribe(); dismiss(); };
  }
  function sync(state, patch, main) {
    if (previousKimi !== state.externalAccounts.kimi) {
      previousKimi = state.externalAccounts.kimi;
      patch.kimiUsage = kimiDetails(previousKimi);
    }
    const connected = main && state.status === "ready" && state.accountChecked && runtimeConnected(state, "codex");
    const user = connected && (state.account?.id || state.account?.email || state.account?.type || "local");
    const next = state.ui.sidebarOpen && !state.ui.settingsOpen && state.runtime === "codex" && user;
    if (owner !== next) {
      stop?.();
      owner = next;
      if (owner) {
        let live = true, unmount;
        codexUsageReminderKey(owner).then((key) => {
          if (live) unmount = whileVisible(() => watch(key));
        });
        stop = () => { live = false; unmount?.(); };
      }
    }
    if (previous !== reminder) {
      previous = reminder;
      patch.usageReminder = reminder || null;
    }
    const signingIn = main && state.status === "ready" && state.accountChecked && state.externalAuthChecked
      && !state.ui.settingsOpen && !RUNTIME_IDS.some((id) => runtimeConnected(state, id));
    const refresh = (shown || signingIn) && hasExternalProvider(state.providers);
    if (refresh && !polling) {
      polling = pollWhileVisible(() => {
        if (viewingAntigravity()) prepare();
        return store.getState().refreshExternalAuth().catch(() => {});
      }, 4000);
    } else if (!refresh && polling) {
      polling();
      polling = undefined;
    }
    if (details?.user && details.user !== user) details = null;
    if (details !== previousDetails) {
      previousDetails = details;
      patch.codexUsage = details?.rows || [];
      patch.billing = details?.billing || null;
      patch.usageBusy = !!details?.busy;
      patch.usageError = details?.error || null;
    }
  }
  let sequence = 0;
  async function refresh() {
    const request = ++sequence;
    const state = store.getState();
    const user = state.account?.id || state.account?.email || state.account?.type || "local";
    try {
      const data = await api.rpc("account/rateLimits/read", null);
      const main = data?.rateLimits;
      const { limit, resets } = codexBillingDetails(data);
      const billing = {
        plan: planLabel(main?.planType || state.account?.planType),
        credits: main?.credits, spendControlReached: main?.spendControlReached,
        limit: limit && { ...limit, reset: codexResetDate(limit.resetsAt, true) },
        resets: resets && { count: resets.count,
          credits: resets.credits.map((item) => ({ ...item, expiry: codexResetDate(item.expiresAt, true) })) },
      };
      if (sequence === request) details = { user, rows: sections(data), billing };
    } catch (error) {
      if (sequence === request) details = { user, error: error.message };
    }
  }
  async function consume(creditId) {
    const credits = details?.billing?.resets?.credits;
    if (details?.busy || !creditId || !credits?.some((row) => row.id === creditId && row.status === "available")) return;
    const pending = details = { ...details, busy: true };
    try {
      await api.rpc("account/rateLimitResetCredit/consume", { creditId, idempotencyKey: crypto.randomUUID() });
      if (details !== pending) return;
      store.getState().toast("Rate limits reset");
      await refresh();
    } finally {
      if (details === pending) details = { ...pending, busy: false };
    }
  }
  function viewingAntigravity() {
    return shown === "antigravity" && !document.hidden && runtimeConnected(store.getState(), "antigravity");
  }
  // Only the connection warms up. A quota read still starts on every open
  // and after each turn, including when the account menu was already open.
  function prepare() {
    if (!document.hidden && runtimeConnected(store.getState(), "antigravity")) {
      prepareConnection().catch(() => {});
    }
  }
  function provider(id) {
    shown = id;
    if (id && id !== "antigravity") prepare();
  }
  function afterTurn(runtime) {
    if (runtime !== "antigravity") return;
    const state = store.getState();
    if (state.externalAccountLoading[runtime] || viewingAntigravity()) {
      state.refreshExternalAccount(runtime, { recheckWhen: viewingAntigravity });
    }
  }
  function resume() {
    if (viewingAntigravity()) store.getState().refreshExternalAccount("antigravity");
  }
  return { sync, dismiss, refresh, consume, afterTurn, resume, prepare, provider };
}
