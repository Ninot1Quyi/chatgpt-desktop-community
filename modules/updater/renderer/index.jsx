import React from "react";
import * as api from "@app/api.js";
import { useStore } from "@app/store.js";
import { desktopVersion } from "@app/lib/desktopVersion.mjs";
import { useT } from "@app/i18n.jsx";
import { Dialog, Spinner } from "@app/components/ui.jsx";
import { IconArrowUp, IconRefresh, IconX, LucideIcon } from "@app/components/icons.jsx";
import { ProviderVersion, useProviderUpdates } from "@modules/agent-runtimes";

const ACTION_CLASS = "flex h-7 shrink-0 items-center gap-1 rounded-full bg-(--accent-soft) px-2.5 text-xs font-medium text-(--accent) hover:brightness-95 disabled:opacity-60";

export function DesktopUpdateRow({ inList = false, locked = false }) {
  const t = useT();
  const current = useStore((s) => s.appInfo?.version);
  const { status, version, percent, checking, checkFailed } = useStore((s) => s.updateStatus);
  const updating = status === "downloading" || status === "installing";
  const action = { available: "Update", failed: "Retry", downloaded: "Restart to update" }[status];
  const detail = checking ? t("Checking for updates…")
    : status === "downloading" ? t("Downloading update — {percent}%", { percent })
    : t({
      available: "The app will restart after downloading.",
      downloaded: "Ready to install. Restart when your tasks finish.",
      installing: "Restarting to update…",
      failed: "Update failed. The app will restart after a successful retry.",
      error: "Could not check for updates",
      none: "You're up to date",
    }[status] || "App updates");

  const install = async () => {
    const state = useStore.getState();
    const warn = () => state.toast(t("Wait for the current task to finish before updating."), "warn");
    if (state.queue.length || Object.values(state.conversations).some((c) => c.activeTurnId)) return warn();
    try {
      const result = await api.installUpdate(version);
      if (result === "busy") warn();
      if (result === "retry") state.toast(t("Check for updates again before installing."), "warn");
    } catch {
      state.toast(t("Update failed. Check again to retry."), "error");
    }
  };

  return (
    <div className="flex items-center gap-3 py-3">
      <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-(--surface-under)">
        <LucideIcon name="Monitor" size={18} />
      </span>
      <div className="min-w-0 flex-1" aria-live="polite">
        <div className="flex flex-wrap items-center gap-1 text-[0.8125rem] font-medium tabular-nums">
          <span>{t("Desktop app")}</span>
          <span className="text-(--fg-secondary)">{desktopVersion(current)}</span>
          {version && <span className="text-(--accent)">→ {desktopVersion(version)}</span>}
        </div>
        <div className="mt-0.5 text-[0.6875rem] leading-4 text-(--fg-tertiary)">{detail}</div>
        {checkFailed && version && !checking && (
          <div className="text-[0.6875rem] text-(--warning)">{t("Could not check for updates")}</div>
        )}
        {status === "downloading" && (
          <div role="progressbar" aria-label={t("App updates")} aria-valuenow={percent}
            className="mt-1.5 h-1 overflow-hidden rounded-full bg-(--surface-active)">
            <div className="h-full bg-(--accent)" style={{ width: `${percent}%` }} />
          </div>
        )}
      </div>
      {updating && <Spinner size={15} />}
      {!inList && !updating && !action && (
        <button className="rounded-lg border border-(--border) px-3 py-1.5 text-[0.8125rem] hover:bg-(--surface-hover)"
          disabled={checking} onClick={() => api.checkForUpdates()}>
          {t("Check for updates")}
        </button>
      )}
      {action && (
        <button className={ACTION_CLASS} disabled={checking || locked} onClick={install}
          aria-label={t("{action} · {name}", { action: t(action), name: t("Desktop app") })}>
          {status === "available" ? <IconArrowUp size={13} /> : <IconRefresh size={13} />}
          {t(action)}
        </button>
      )}
    </div>
  );
}

export function UpdatesDialog() {
  const open = useStore((s) => s.ui.updatesOpen && s.updateStatus?.manualDownload);
  return open ? <UpdateList /> : null;
}

function UpdateList() {
  const t = useT();
  const { rows, agents } = useProviderUpdates();
  const app = useStore((s) => s.updateStatus);
  const checking = app.checking || agents.some(({ id }) => rows[id]?.checking);
  const locked = agents.some(({ id }) => rows[id]?.phase === "installing");
  const close = () => useStore.getState().setUi({ updatesOpen: false });
  const refresh = async () => {
    try {
      await Promise.all([api.checkForUpdates(), api.checkProviders()]);
    } catch {
      useStore.getState().toast(t("Could not check for updates"), "error");
    }
  };

  return (
    <Dialog open width={460} onClose={close}>
      <div className="mb-1 flex items-center gap-3">
        <h2 className="flex-1 text-[0.9375rem] font-semibold">{t("Updates")}</h2>
        <button onClick={refresh} disabled={checking || locked || ["downloading", "installing"].includes(app.status)}
          className="flex h-7 items-center gap-1.5 rounded-lg px-2 text-xs text-(--fg-secondary) hover:bg-(--surface-hover) disabled:opacity-60">
          {checking ? <Spinner size={13} /> : <IconRefresh size={13} />}
          {t(checking ? "Checking…" : "Check for updates")}
        </button>
        <button onClick={close} aria-label={t("Close")} className="rounded-md p-1 text-(--fg-secondary) hover:bg-(--surface-hover)">
          <IconX size={16} />
        </button>
      </div>
      <div className="-mb-2 max-h-[70vh] divide-y divide-(--border-light) overflow-x-hidden overflow-y-auto">
        <DesktopUpdateRow inList locked={locked} />
        {agents.map(({ id }) => <ProviderVersion key={id} agent={id} rows={rows} inList />)}
      </div>
    </Dialog>
  );
}
