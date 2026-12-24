import React, { useEffect, useState } from "react";
import * as api from "@app/api.js";
import { useT } from "@app/i18n.jsx";
import { useStore } from "@app/store.js";
import { IconArrowUp, IconRefresh } from "@app/components/icons.jsx";
import { Spinner } from "@app/components/ui.jsx";
import { RUNTIMES, runtimeMeta } from "./runtimes.jsx";

export function hasProviderUpdate(row) {
  return ["available", "installing", "failed", "terminal", "restart"].includes(row?.phase);
}

export function useProviderUpdates() {
  const [rows, setRows] = useState({});
  const providers = useStore((s) => s.providers);
  useEffect(() => {
    let changed = false;
    const unsubscribe = api.onProviderChanged((value) => {
      changed = true;
      setRows(value);
    });
    api.providerStatus()?.then((value) => {
      if (!changed) setRows(value);
    }).catch(() => {});
    return () => {
      changed = true;
      unsubscribe?.();
    };
  }, []);
  const agents = RUNTIMES.filter(({ id }) => providers[id] === "enabled" && id !== "antigravity");
  const updates = agents.filter(({ id }) => hasProviderUpdate(rows[id]))
    .sort((a, b) => Number(rows[b.id].phase === "available") - Number(rows[a.id].phase === "available"));
  return { rows, updates, agents };
}

function installMessage(t, row) {
  const { step, code, received, total } = row?.detail || {};
  if (row?.phase === "failed") {
    if (step === "rollback") return t("Could not restore Kimi. The previous version is saved as kimi.exe.community.bak.");
    if (step === "save" && ["EBUSY", "EPERM", "EACCES"].includes(code)) {
      return t("Close any running copies of the CLI and check write permissions before retrying.");
    }
    if (code === "ENOSPC") return t("Not enough disk space");
    if (code === "DIGEST_MISMATCH") return t("Verification failed. Download again.");
    if (code === "IDLE_TIMEOUT") return t("Download stalled. Retry to resume.");
    if (step === "download") {
      if (code?.startsWith("HTTP_")) return t("Download failed (HTTP {status})", { status: code.slice(5) });
      return t("Download interrupted. Retry to resume.");
    }
    return t({
      release: "Release check failed. Refresh the version list.",
      check: "Local version changed or unavailable. Check again.",
      prepare: "Could not create the download folder",
      extract: "Could not unpack the update",
      probe: "Could not verify the new CLI version",
      verify: "Could not verify the download",
      save: "Could not save the update",
      terminal: "Could not start the terminal",
    }[step] || "Update failed. Check again to retry.");
  }
  if (step === "download") {
    const mib = (bytes) => (bytes / 1048576).toFixed(1);
    return total ? t("Downloading {percent}% · {done} / {total} MiB", {
      percent: Math.floor(received * 100 / total), done: mib(received), total: mib(total),
    }) : t("Downloading · {done} MiB", { done: mib(received) });
  }
  return t({
    release: "Checking for updates…",
    verify: "Verifying download…",
    extract: "Unpacking update…",
    probe: "Verifying CLI version…",
    rollback: "Restoring the previous version…",
  }[step] || "Updating…");
}

export function ProviderVersion({ agent, rows, inList = false }) {
  const t = useT();
  const row = rows[agent];
  const language = useStore((s) => s.ui.language);
  const checking = !row || Object.values(rows).some((entry) => entry.checking);
  const appUpdating = useStore((s) => s.updateStatus?.manualDownload && ["downloading", "installing"].includes(s.updateStatus.status));
  const locked = appUpdating || Object.values(rows).some((entry) => entry.phase === "installing");
  const retry = row?.phase === "failed" && !["release", "check", "rollback"].includes(row.detail?.step);
  const available = row?.phase === "available" || retry;
  const label = runtimeMeta(agent).label;
  const progress = (row?.phase === "installing" || row?.phase === "failed") && installMessage(t, row);
  const info = {
    available: row?.custom ? t("Custom CLI · Update manually") : t("Update available"),
    missing: t("CLI not found"),
    terminal: t("Finish in the terminal, then check again"),
    installing: progress,
    failed: progress,
    restart: t("Restart the app to use the new version"),
    error: t("Could not check for updates"),
    current: t("You're up to date"),
  };
  const checked = row?.checkedAt && new Date(row.checkedAt).toLocaleString(language, {
    month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
  });
  const detail = checking && row?.checking ? t("Checking…")
    : info[row?.phase] || t("Checking for updates…");
  const refresh = async () => {
    try { await api.checkProviders(); }
    catch { useStore.getState().toast(t("Could not check for updates"), "error"); }
  };
  const upgrade = async () => {
    const state = useStore.getState();
    const busyMessage = t("Wait for the current task to finish before updating.");
    if (Object.values(state.conversations).some((c) => c.activeTurnId) || state.queue.length) {
      state.toast(busyMessage, "warn");
      return;
    }
    try {
      const result = await api.upgradeProvider(agent, row.latest);
      if (result === "busy") state.toast(busyMessage, "warn");
      if (result === "retry") state.toast(t("Check for updates again before installing."), "warn");
    } catch {
      state.toast(t("Update failed. Check again to retry."), "error");
    }
  };

  return (
    <div className={inList ? "flex items-center gap-3 py-3" : "mt-4 flex items-center gap-2 border-t border-(--border-light) pt-3"}>
      {inList && <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-(--surface-under)">{runtimeMeta(agent).icon(19)}</span>}
      <div className="min-w-0 flex-1" aria-live="polite">
        <div className="flex flex-wrap items-center gap-1 text-[0.8125rem] font-medium tabular-nums">
          <span>{label}</span>
          {row?.current && <span className="text-(--fg-secondary)">{row.current}</span>}
          {hasProviderUpdate(row) && <span className="text-(--accent)">→ {row.latest}</span>}
        </div>
        <div className="mt-0.5 text-[0.6875rem] leading-4 text-(--fg-tertiary)">
          {detail}
          {checked && ["current", "available"].includes(row.phase) && !row.checking
            && <span> · {t("Checked {time}", { time: checked })}</span>}
        </div>
      </div>
      {!inList && (
        <button
          type="button" title={t("Check for updates")} aria-label={t("Check for updates")}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-(--fg-secondary) hover:bg-(--surface-hover) disabled:opacity-60"
          disabled={checking || locked} onClick={refresh}
        >
          {checking || row?.phase === "installing" ? <Spinner size={14} /> : <IconRefresh size={15} />}
        </button>
      )}
      {inList && row?.phase === "installing" && <Spinner size={14} />}
      {available && !row.custom && (
        <button
          type="button" onClick={upgrade} disabled={checking || locked}
          aria-label={inList ? t("{action} · {name}", { action: t(retry ? "Retry" : "Update"), name: label }) : undefined}
          className="flex h-7 shrink-0 items-center gap-1 rounded-full bg-(--accent-soft) px-2.5 text-xs font-medium text-(--accent) hover:brightness-95 disabled:opacity-60"
        >
          {retry ? <IconRefresh size={13} /> : <IconArrowUp size={13} />}{t(retry ? "Retry" : "Update")}
        </button>
      )}
    </div>
  );
}
