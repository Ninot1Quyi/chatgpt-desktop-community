import React, { useEffect, useMemo, useReducer, useState } from "react";
import { useT } from "@app/i18n.jsx";
import { loadInstalled } from "@modules/projects-navigation/plugin-rpc";
import { loadApps, loadMcps, loadSkills, watchList } from "./plugin-lists.mjs";
import * as api from "@app/api.js";
import { useStore } from "@app/store.js";
import { cx } from "@app/lib/cx.js";
import { Toggle } from "./shared.jsx";
import { Spinner, Menu } from "@app/components/ui.jsx";
import {
  PluginDetailView,
  PluginIcon,
  pluginName,
  skillName,
} from "@modules/projects-navigation/plugin-views";
import { IconSearch, IconMore, IconSkillCube } from "@app/components/icons.jsx";

// Start each list on first visit and keep it while switching tabs.
function usePluginList(active, load, home) {
  const [attempt, reload] = useReducer((n) => n + 1, active ? 1 : 0);
  const [data, setData] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (active && !attempt) reload();
  }, [active, attempt]);

  useEffect(() => {
    if (!attempt) return;
    setError("");
    return watchList(load(api.rpc, home), (value) => {
      setData(value);
      setError("");
    }, setError);
  }, [attempt, load, home]);

  return { data, setData, error, reload };
}

export default function PluginsSection() {
  const t = useT();
  const toast = useStore((s) => s.toast);
  const home = useStore((s) => s.appInfo?.home) || "";
  const [activeTab, setTab] = useState("plugins");
  const pluginList = usePluginList(true, loadInstalled);
  const appList = usePluginList(activeTab === "apps", loadApps);
  const mcpList = usePluginList(activeTab === "mcps", loadMcps);
  const skillList = usePluginList(activeTab === "skills", loadSkills, home);
  const { plugins, marketplaces } = pluginList.data || {};
  const apps = appList.data;
  const mcps = mcpList.data;
  const skills = skillList.data;
  const [query, setQuery] = useState("");
  const [overflow, setOverflow] = useState(null); // {rect, plugin}
  const [detail, setDetail] = useState(null); // plugin open in the detail page

  const q = query.trim().toLowerCase();
  const installed = useMemo(
    () => (plugins || []).filter((p) => !q || pluginName(p).toLowerCase().includes(q) || (p.interface?.shortDescription || "").toLowerCase().includes(q)),
    [plugins, q]
  );
  const appsFiltered = useMemo(() => (apps || []).filter((a) => !q || (a.name || "").toLowerCase().includes(q)), [apps, q]);
  const mcpsFiltered = useMemo(() => (mcps || []).filter((m) => !q || (m.name || "").toLowerCase().includes(q)), [mcps, q]);
  const skillsFiltered = useMemo(
    () => (skills || []).filter((s) => !q || skillName(s).toLowerCase().includes(q)),
    [skills, q]
  );
  const mpsFiltered = useMemo(() => (marketplaces || []).filter((m) => !q || (m.name || "").toLowerCase().includes(q)), [marketplaces, q]);

  const tabs = [
    { id: "plugins", label: "Plugins", count: plugins?.length, list: pluginList },
    { id: "apps", label: "Apps", count: apps?.length, list: appList },
    { id: "mcps", label: "MCPs", count: mcps?.length, list: mcpList },
    { id: "skills", label: "Skills", count: skills?.length, list: skillList },
  ];
  if (marketplaces?.length || activeTab === "marketplace") {
    tabs.push({ id: "marketplace", label: "Marketplace", count: marketplaces?.length, list: pluginList });
  }
  const { list } = tabs.find((item) => item.id === activeTab);

  const setPluginEnabled = async (p, enabled) => {
    try {
      await api.rpc("config/value/write", { keyPath: `plugins."${p.id}".enabled`, value: enabled, mergeStrategy: "replace" });
      pluginList.reload();
    } catch (e) {
      toast(`Update failed: ${e.message}`, "error");
    }
  };
  const setSkillEnabled = async (s, enabled) => {
    try {
      await api.rpc("skills/config/write", { path: s.path, enabled });
      skillList.setData((cur) => cur.map((x) => (x.path === s.path ? { ...x, enabled } : x)));
    } catch (e) {
      toast(`Update failed: ${e.message}`, "error");
    }
  };

  if (detail) {
    return <PluginDetailView plugin={detail} onBack={() => setDetail(null)} onUninstalled={pluginList.reload} />;
  }

  return (
    <div>
      <div className="-mt-3 mb-4 text-[0.8125rem] text-(--fg-tertiary)">Manage plugins, skills, and MCPs</div>

      {/* tab row + search */}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex flex-wrap items-center rounded-2xl border border-(--border-light) bg-(--surface-under) p-0.5">
          {tabs.map((t) => (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              className={cx(
                "h-6 whitespace-nowrap rounded-full px-3 text-xs",
                activeTab === t.id ? "bg-(--surface-active) text-(--fg)" : "text-(--fg-tertiary) hover:text-(--fg)"
              )}
            >
              {t.label} {t.count}
            </button>
          ))}
        </div>
        <div className="flex h-7 min-w-32 max-w-[13.75rem] flex-1 items-center gap-2 rounded-full border border-(--border-light) bg-(--input-bg) px-2.5">
          <IconSearch size={12} className="shrink-0 text-(--fg-faint)" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search plugins"
            spellCheck={false}
            className="min-w-0 flex-1 bg-transparent text-xs outline-none placeholder:text-(--fg-faint)"
          />
        </div>
      </div>

      {list.error && (
        <div role="alert" className="flex items-center justify-center gap-3 py-6 text-xs text-(--fg-tertiary)">
          {t(list.error)}
          <button className="text-(--fg) underline" onClick={list.reload}>{t("Retry")}</button>
        </div>
      )}
      {list.data === null ? (
        !list.error && <div className="flex justify-center py-8 text-(--fg-tertiary)"><Spinner /></div>
      ) : activeTab === "plugins" ? (
        <div className="divide-y divide-(--border-light) rounded-2xl border border-(--border-light) bg-(--surface-under)">
          {installed.length === 0 && <div className="px-4 py-6 text-center text-xs text-(--fg-faint)">No installed plugins</div>}
          {installed.map((p) => (
            <div key={p.id} className="flex cursor-pointer items-center gap-3 px-4 py-3 hover:bg-(--fg)/5" onClick={() => setDetail(p)}>
              <PluginIcon plugin={p} size={34} />
              <div className="min-w-0 flex-1">
                <div className="truncate text-[0.8125rem] font-medium">
                  {pluginName(p)}
                  {(p._marketplace === "personal" || p._marketplace === "ponytail") && (
                    <span className="ml-1.5 font-normal text-(--fg-tertiary)">{p._marketplace}</span>
                  )}
                </div>
                <div className="truncate text-[0.75rem] text-(--fg-tertiary)">{p.interface?.shortDescription || ""}</div>
              </div>
              <button
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-(--fg-tertiary) hover:bg-(--surface-hover) hover:text-(--fg)"
                title="More actions"
                onClick={(e) => { e.stopPropagation(); setOverflow({ rect: e.currentTarget.getBoundingClientRect(), plugin: p }); }}
              >
                <IconMore size={14} />
              </button>
              <span onClick={(e) => e.stopPropagation()}>
                <Toggle on={!!p.enabled} onChange={(v) => setPluginEnabled(p, v)} />
              </span>
            </div>
          ))}
        </div>
      ) : activeTab === "apps" ? (
        <div className="divide-y divide-(--border-light) rounded-2xl border border-(--border-light) bg-(--surface-under)">
          {appsFiltered.length === 0 && <div className="px-4 py-6 text-center text-xs text-(--fg-faint)">No installed apps</div>}
          {appsFiltered.map((a) => (
            <div key={a.id} className="flex items-center gap-3 px-4 py-3">
              {a.logoUrl || a.iconAssets?.["256_square"] ? (
                <img src={a.logoUrl || a.iconAssets["256_square"]} alt="" className="size-8 rounded-lg object-cover" />
              ) : (
                <span className="flex size-8 items-center justify-center rounded-lg bg-(--surface-active) text-xs font-medium">
                  {(a.name || "?").charAt(0)}
                </span>
              )}
              <div className="min-w-0 flex-1">
                <div className="truncate text-[0.8125rem] font-medium">{a.name}</div>
                <div className="truncate text-[0.75rem] text-(--fg-tertiary)">{a.description || ""}</div>
              </div>
            </div>
          ))}
        </div>
      ) : activeTab === "mcps" ? (
        <div className="divide-y divide-(--border-light) rounded-2xl border border-(--border-light) bg-(--surface-under)">
          {mcpsFiltered.length === 0 && <div className="px-4 py-6 text-center text-xs text-(--fg-faint)">No MCP servers configured</div>}
          {mcpsFiltered.map((m) => (
            <div key={m.name} className="flex items-center gap-3 px-4 py-3">
              <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-(--surface-active) text-xs font-medium">
                {(m.name || "?").charAt(0).toUpperCase()}
              </span>
              <div className="min-w-0 flex-1">
                <div className="truncate text-[0.8125rem] font-medium">{m.name}</div>
                <div className="truncate text-[0.75rem] text-(--fg-tertiary)">
                  {m.serverInfo?.name || ""}
                  {m.tools ? ` · ${Object.keys(m.tools).length} tools` : ""}
                </div>
              </div>
            </div>
          ))}
        </div>
      ) : activeTab === "skills" ? (
        <div className="divide-y divide-(--border-light) rounded-2xl border border-(--border-light) bg-(--surface-under)">
          {skillsFiltered.length === 0 && <div className="px-4 py-6 text-center text-xs text-(--fg-faint)">No skills installed</div>}
          {skillsFiltered.map((s) => (
            <div key={s.path} className="flex items-center gap-3 px-4 py-3">
              <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-(--surface)">
                {s.interface?.iconSmall ? (
                  <img src={api.localFileUrl(s.interface.iconSmall)} alt="" className="size-6 rounded object-cover" />
                ) : (
                  <IconSkillCube size={20} />
                )}
              </span>
              <div className="min-w-0 flex-1">
                <div className="truncate text-[0.8125rem] font-medium">{skillName(s)}</div>
                <div className="truncate text-[0.75rem] text-(--fg-tertiary)">{s.interface?.shortDescription || s.shortDescription || s.description || ""}</div>
              </div>
              <Toggle on={!!s.enabled} onChange={(v) => setSkillEnabled(s, v)} />
            </div>
          ))}
        </div>
      ) : (
        <div className="divide-y divide-(--border-light) rounded-2xl border border-(--border-light) bg-(--surface-under)">
          {mpsFiltered.length === 0 && <div className="px-4 py-6 text-center text-xs text-(--fg-faint)">No marketplaces</div>}
          {mpsFiltered.map((m) => (
            <div key={m.name} className="flex items-center gap-3 px-4 py-3">
              <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-(--surface-active) text-xs font-medium">
                {(m.name || "?").charAt(0).toUpperCase()}
              </span>
              <div className="min-w-0 flex-1">
                <div className="truncate text-[0.8125rem] font-medium">{m.name}</div>
                <div className="truncate text-[0.75rem] text-(--fg-tertiary)">{m.path || ""}</div>
              </div>
            </div>
          ))}
        </div>
      )}

      <Menu
        open={!!overflow}
        anchor={() => overflow?.rect}
        onClose={() => setOverflow(null)}
        align="end"
        width={180}
        items={[
          {
            id: "reveal",
            label: "Reveal in folder",
            disabled: !overflow?.plugin?.source?.path,
            onSelect: () => api.showItemInFolder(overflow.plugin.source.path),
          },
          {
            id: "uninstall",
            label: "Uninstall",
            onSelect: () =>
              api.rpc("plugin/uninstall", { pluginId: overflow.plugin.id })
                .then(pluginList.reload)
                .catch((e) => toast(`Uninstall failed: ${e.message}`)),
          },
        ]}
      />
    </div>
  );
}
