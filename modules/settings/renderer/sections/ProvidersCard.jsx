import React, { useRef, useState } from "react";
import { agentRuntimeAuthStatus, agentRuntimeLogin, agentRuntimePrepare, openExternal } from "@app/api.js";
import { useStore, runtimeConnected } from "@app/store.js";
import { useT } from "@app/i18n.jsx";
import { IconPlus, IconTrash } from "@app/components/icons.jsx";
import { Menu } from "@app/components/ui.jsx";
import { RUNTIMES } from "@modules/agent-runtimes";
import { Card, Toggle } from "./shared.jsx";

function ProviderRow({ agent, enabled, change }) {
  const t = useT();
  const connected = useStore((s) => runtimeConnected(s, agent.id));
  const missing = useStore((s) => s.runtimeCatalog[agent.id]?.available === false);
  const status = !enabled ? "Disabled" : missing ? "Unavailable" : connected ? "Connected" : "Not signed in";
  const remove = t("Remove {provider} from this app", { provider: agent.label });
  return (
    <div className="flex items-center gap-3 px-4 py-2.5">
      {agent.icon(18)}
      <div className="min-w-0 flex-1">
        <div className="text-[0.8125rem]">{agent.label}</div>
        <div className="mt-0.5 text-[0.75rem] text-(--fg-tertiary)">{t(status)}</div>
      </div>
      <Toggle on={enabled} label={agent.label} onChange={(on) => change(agent.id, on ? "enabled" : "disabled")} />
      <button type="button" title={remove} aria-label={remove} onClick={() => change(agent.id, "removed")}
        className="flex size-7 items-center justify-center rounded-lg text-(--fg-tertiary) hover:bg-(--surface-hover) hover:text-(--danger)">
        <IconTrash size={15} />
      </button>
    </div>
  );
}

export default function ProvidersCard() {
  const t = useT();
  const providers = useStore((s) => s.providers);
  const change = useStore((s) => s.setProviderStatus);
  const button = useRef(null);
  React.useEffect(() => {
    if (useStore.getState().ui.settingsSection === "providers") {
      button.current?.closest("section")?.scrollIntoView({ block: "center" });
    }
  }, []);
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(null);
  const [missing, setMissing] = useState(false);
  React.useEffect(() => {
    if (!pending || providers[pending] !== "removed") return;
    let disposed = false;
    let timer;
    let until;
    async function check(start) {
      try {
        if (start) {
          await agentRuntimePrepare(pending);
          if (disposed) return;
          until = Date.now() + 120000;
        }
        if (pending === "codex") {
          change(pending, "enabled");
          setPending(null);
          return;
        }
        const status = (await agentRuntimeAuthStatus(pending))?.[pending];
        if (disposed) return;
        if (!status || status.failed) throw new Error(t("Could not check sign-in."));
        if (status.loggedIn) {
          change(pending, "enabled");
        } else if (status.missing) {
          setMissing(true);
        } else if (Date.now() < until) {
          if (start) await agentRuntimeLogin(pending);
          if (!disposed) timer = setTimeout(() => check(false), 4000);
          return;
        } else {
          throw new Error(t("Sign-in timed out. Add the provider again when signed in."));
        }
      } catch (error) {
        if (!disposed) {
          setMissing(pending === "antigravity");
          useStore.getState().toast(error.message, "error");
        }
      }
      if (!disposed) setPending(null);
    }
    check(true);
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [pending, providers, change, t]);
  function add(id) {
    setMissing(false);
    setPending(id);
  }
  const available = RUNTIMES.filter(({ id }) => providers[id] === "removed");
  return (
    <Card title="Providers">
      <div className="flex items-center justify-between gap-4 px-4 py-3">
        <p className="text-[0.75rem] leading-5 text-(--fg-tertiary)">
          {pending ? t("Preparing {provider}…", { provider: RUNTIMES.find(({ id }) => id === pending)?.label }) : missing
            ? <button type="button" className="text-(--accent) hover:underline"
                onClick={() => openExternal("https://antigravity.google/docs/getting-started/?app=antigravity&tab=cli")}>{t("Install the Antigravity CLI (agy) to continue")}</button>
            : t("Changes apply only to this app. Your original chats and sign-ins are kept.")}
        </p>
        {pending ? <button type="button" className="text-xs" onClick={() => setPending(null)}>{t("Cancel")}</button>
          : <button type="button" ref={button} aria-haspopup="menu" aria-expanded={open}
          className="flex h-7 shrink-0 items-center gap-1 rounded-lg border border-(--border-light) bg-(--surface) px-2.5 text-[0.75rem] hover:bg-(--surface-hover) disabled:opacity-50"
          disabled={!available.length} title={!available.length ? t("All supported providers have been added") : undefined}
          onClick={() => setOpen(!open)}>
          <IconPlus size={14} />{t("Add provider")}
        </button>}
        <Menu open={open && available.length > 0} onClose={() => setOpen(false)} align="end" width={184}
          anchor={() => button.current?.getBoundingClientRect()}
          items={available.map(({ id, icon, label }) => ({
            id, icon: icon(15), label, onSelect: () => add(id),
          }))} />
      </div>
      {RUNTIMES.filter(({ id }) => providers[id] !== "removed").map((agent) => (
        <ProviderRow key={agent.id} agent={agent} enabled={providers[agent.id] === "enabled"} change={change} />
      ))}
    </Card>
  );
}
