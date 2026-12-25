import React, { useEffect, useMemo, useRef, useState } from "react";
import * as api from "@app/api.js";
import { useStore } from "@app/store.js";
import { useT } from "@app/i18n.jsx";
import { cx } from "@app/lib/cx.js";
import { basename } from "@app/lib/time.js";
import { IconChevronDown, IconChevronLeft, IconChevronRight, IconFolder, IconSearch } from "@app/components/icons.jsx";
import { Spinner } from "@app/components/ui.jsx";
import { runtimeMeta } from "@modules/agent-runtimes";
import { archivedHistory, historyRuntime, selectProjectCatalog } from "@modules/projects-navigation/state";
import { createProjectCatalog } from "@modules/projects-navigation";
import { historyPage } from "./history-list.mjs";

export default function HistorySection({ removed, scrollRef }) {
  const t = useT();
  const providers = useStore((s) => s.providers);
  const order = useStore((s) => s.runtimeOrder).filter((id) => providers[id] === "enabled");
  const [runtime, setRuntime] = useState(() => useStore.getState().runtime);
  const selected = order.includes(runtime) ? runtime : order[0];
  const resetScroll = () => scrollRef.current?.scrollTo(0, 0);
  if (removed) return <RemovedProjects resetScroll={resetScroll} />;
  if (!selected) return <p className="text-[0.8125rem] text-(--fg-tertiary)">{t("No providers enabled")}</p>;
  const select = (id) => {
    setRuntime(id);
    resetScroll();
  };
  return (
    <>
      <div role="tablist" aria-label="Agent" className="sticky top-0 z-20 mb-4 flex h-11 gap-4 overflow-x-auto border-b border-(--border-light) bg-(--surface) hide-scrollbar">
        {order.map((id, index) => {
          const agent = runtimeMeta(id);
          return (
            <button
              key={id}
              id={`history-tab-${id}`}
              role="tab"
              aria-selected={id === selected}
              aria-controls="history-list"
              tabIndex={id === selected ? 0 : -1}
              onClick={() => select(id)}
              onKeyDown={(e) => {
                const step = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0;
                if (!step) return;
                e.preventDefault();
                const next = (index + step + order.length) % order.length;
                e.currentTarget.parentElement.children[next].focus();
                select(order[next]);
              }}
              className={cx(
                "flex shrink-0 items-center gap-1.5 border-b-2 px-1 pt-1 pb-2.5 text-[0.8125rem]",
                id === selected ? "border-(--fg) font-medium" : "border-transparent text-(--fg-secondary) hover:text-(--fg)",
              )}
            >
              {agent.icon(15)}{agent.label}
            </button>
          );
        })}
      </div>
      <div key={selected} id="history-list" role="tabpanel" aria-labelledby={`history-tab-${selected}`}>
        <ArchivedChats runtime={selected} resetScroll={resetScroll} />
      </div>
    </>
  );
}

function RemovedProjects({ resetScroll }) {
  const catalog = useStore(selectProjectCatalog);
  const edits = useStore((s) => s.sidebarEdits);
  const rows = useMemo(() => Object.keys(edits.hiddenProjects).flatMap((id) => {
    const shared = id.startsWith("shared:");
    const p = catalog.resolve(shared ? id.slice(7) : id);
    const cwd = p?.path || id.match(/^(?:kimi|claude|antigravity):cwd:(.+)$/)?.[1] || "";
    const name = edits.projectNames[id] || p?.name || basename(cwd);
    if (!name) return [];
    const title = shared ? name : `${name} · ${runtimeMeta(historyRuntime(id)).label}`;
    return [{ id, title, cwd }];
  }).sort((a, b) => a.title.localeCompare(b.title)), [catalog, edits]);
  return <HistoryList rows={rows} removed resetScroll={resetScroll} />;
}

function ArchivedChats({ runtime, resetScroll }) {
  const t = useT();
  const gs = useStore((s) => s.gs);
  const projectLayout = useStore((s) => s.projectLayout);
  const appInfo = useStore((s) => s.appInfo);
  const edits = useStore((s) => s.sidebarEdits);
  const visibility = useStore((s) => s.chatVisibility);
  const [threads, setThreads] = useState([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [revision, reload] = React.useReducer((v) => v + 1, 0);
  const [busy, setBusy] = useState(null);
  const firstLoad = useRef(true);

  useEffect(() => {
    window.addEventListener("focus", reload);
    return () => window.removeEventListener("focus", reload);
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setLoading(true);
    setFailed(false);
    // Avoid rescanning the entire archive when a single local flag is cleared.
    archivedHistory(api, useStore.getState().chatVisibility, runtime, {
      handoffs: useStore.getState().handoffs,
      signal,
      onPreview: firstLoad.current ? setThreads : undefined,
    }).then((result) => {
      if (signal.aborted) return;
      firstLoad.current = false;
      setThreads(result.rows);
      setFailed(result.failed);
      setLoading(false);
    });
    return () => controller.abort();
  }, [runtime, revision]);

  const restore = async (thread) => {
    const state = useStore.getState();
    setBusy(thread.id);
    try {
      if (thread.nativeArchive) {
        await api.rpc("thread/unarchive", { threadId: thread.id });
        setThreads((prev) => prev.filter((row) => row.id !== thread.id));
        if (loading) reload();
        state.refreshHistory("codex");
      }
      if (state.chatVisibility[thread.id] === "archived") await state.unarchiveThread(thread.id);
    } catch (error) {
      state.toast(error.message, "error");
    } finally {
      setBusy(null);
    }
  };

  const rows = useMemo(() => {
    const catalog = createProjectCatalog({ gs, projectLayout, appInfo, sidebarEdits: edits }, threads);
    const grouped = [];
    for (const row of threads) {
      const status = visibility[row.id];
      if (status === "removed" || (!row.nativeArchive && status !== "archived")) continue;
      let project = catalog.projectFor(row, true);
      // Codex worktrees can live outside the original project root.
      if (runtime === "codex" && project === catalog.other && !edits.moves[row.id] && !edits.workspaces?.[row.id]) {
        const leaf = row.cwd.match(/[\\/]\.codex[\\/]worktrees[\\/](?:[^\\/]+[\\/])?([^\\/]+)$/)?.[1];
        if (leaf) {
          project = catalog.ordered.find((p) =>
            p.rootPaths.some((root) => basename(root) && leaf.startsWith(basename(root)))) || project;
        }
      }
      grouped.push({
        ...row, title: edits.threadNames[row.id] || row.name || t("New chat"),
        project: {
          id: project.id, path: project.path,
          name: project === catalog.other ? t("Other chats") : project.rootPaths.length > 1
            ? `${project.name} · ${t("{count} repositories", { count: project.rootPaths.length })}` : project.name,
        },
      });
    }
    return grouped;
  }, [runtime, threads, gs, projectLayout, appInfo, edits, visibility, t]);

  return (
    <HistoryList rows={rows} busy={busy} restore={restore} resetScroll={resetScroll}
      loading={loading} failed={failed} reload={reload} />
  );
}

function HistoryList({ rows, resetScroll, removed = false, restore, busy, loading, failed, reload }) {
  const t = useT();
  const language = useStore((s) => s.ui.language);
  const date = useMemo(() => new Intl.DateTimeFormat(language, {
    year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
  }), [language]);
  const [query, setQuery] = useState("");
  const [project, setProject] = useState(null);
  const [page, setPage] = useState(0);
  const go = (index) => {
    setPage(index);
    resetScroll();
  };
  const projects = useMemo(() => {
    const options = new Map();
    const seen = new Set();
    const repeated = new Set();
    for (const { project: p } of rows) {
      if (!p || options.has(p.id)) continue;
      if (seen.has(p.name)) repeated.add(p.name);
      seen.add(p.name);
      options.set(p.id, p);
    }
    for (const [id, p] of options) {
      if (repeated.has(p.name)) options.set(id, { ...p, label: `${p.name} · ${p.path || id}` });
    }
    return options;
  }, [rows]);
  const selected = project?.id || "";
  const results = useMemo(() => historyPage(rows, query, selected, page), [rows, query, selected, page]);
  const searchLabel = t(removed ? "Search projects" : "Search archived chats");
  const pager = "grid size-7 place-items-center rounded-lg hover:bg-(--surface-hover) disabled:pointer-events-none disabled:opacity-30";
  const action = "shrink-0 rounded-lg bg-(--surface-under) px-2.5 py-1.5 text-[0.75rem] font-medium hover:bg-(--surface-hover) disabled:opacity-50";
  return (
    <>
      <div className="sticky top-11 z-10 bg-(--surface) pt-1 pb-3">
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex h-8 min-w-0 flex-1 basis-48 items-center gap-2 rounded-full border border-(--border) px-3 focus-within:border-(--accent)">
            <IconSearch size={13} className="shrink-0 text-(--fg-tertiary)" />
            <input type="search" value={query} aria-label={searchLabel} placeholder={searchLabel} spellCheck={false}
              className="min-w-0 flex-1 bg-transparent text-[0.8125rem] outline-none placeholder:text-(--fg-faint)"
              onChange={(e) => { setQuery(e.target.value); go(0); }} />
          </label>
          {!removed && (
            <label className="relative flex h-8 w-48 max-w-full items-center gap-2 rounded-full border border-(--border) px-3 focus-within:border-(--accent)">
              <IconFolder size={14} className="shrink-0 text-(--fg-secondary)" />
              <select aria-label={t("All projects")} value={selected}
                onChange={(e) => { setProject(projects.get(e.target.value) || null); go(0); }}
                className="min-w-0 flex-1 appearance-none truncate bg-transparent text-[0.8125rem] outline-none">
                <option value="">{t("All projects")}</option>
                {project && !projects.has(selected) && <option value={selected}>{project.label || project.name}</option>}
                {[...projects.values()].map((p) => <option key={p.id} value={p.id}>{p.label || p.name}</option>)}
              </select>
              <IconChevronDown size={13} className="pointer-events-none shrink-0 text-(--fg-tertiary)" />
            </label>
          )}
          {loading && <Spinner size={14} />}
        </div>
        {results.pages > 1 && (
          <div className="mt-2 flex items-center justify-end gap-2 text-[0.75rem] text-(--fg-tertiary)">
            <span aria-live="polite">{results.start + 1}–{results.end} / {results.count}</span>
            <button aria-label={t("Previous page")} className={pager} disabled={!results.page}
              onClick={() => go(results.page - 1)}><IconChevronLeft size={14} /></button>
            <select value={results.page} aria-label={t("Page")} className="rounded-md bg-(--surface-under) px-1.5 py-1 text-(--fg)"
              onChange={(e) => go(Number(e.target.value))}>
              {Array.from({ length: results.pages }, (_, i) => <option key={i} value={i}>{i + 1}</option>)}
            </select>
            <button aria-label={t("Next page")} className={pager} disabled={results.page + 1 === results.pages}
              onClick={() => go(results.page + 1)}><IconChevronRight size={14} /></button>
          </div>
        )}
      </div>
      {failed && <button className="mb-3 text-[0.8125rem] text-(--danger)" onClick={reload}>
        {t("Some archives could not be loaded. Retry")}
      </button>}
      {!loading && !failed && !results.count && (
        <p className="py-6 text-center text-[0.8125rem] text-(--fg-tertiary)">
          {t(query.trim() || selected ? "No matches" : removed ? "No removed projects" : "No archived chats")}
        </p>
      )}
      {results.visible.map((group) => (
        <section key={group.project?.id || "projects"} className="mb-5">
          {group.project && (
            <div className="flex items-center gap-2 border-b border-(--border-light) py-3 text-[0.8125rem]">
              <IconFolder size={14} className="shrink-0 text-(--fg-secondary)" />
              <h2 title={group.project.path} className="min-w-0 flex-1 truncate font-medium">
                {projects.get(group.project.id).label || group.project.name}
              </h2>
              <span className="shrink-0 text-[0.75rem] text-(--fg-tertiary)">
                {t(group.count === 1 ? "{count} chat" : "{count} chats", { count: group.count })}
              </span>
            </div>
          )}
          <ul className="divide-y divide-(--border-light)">
            {group.rows.map((row) => (
              <li key={row.id} className="flex items-center gap-3 py-3">
                {removed && <IconFolder size={15} className="shrink-0 text-(--fg-secondary)" />}
                <div className="min-w-0 flex-1">
                  <div title={row.title} className="truncate text-[0.8125rem] font-medium">{row.title}</div>
                  <div className="mt-0.5 truncate text-[0.75rem] text-(--fg-tertiary)" title={row.cwd}>
                    {removed ? row.cwd : row.updatedAt ? date.format(row.updatedAt * 1000) : ""}
                  </div>
                </div>
                {removed ? (
                  <button className={action} onClick={() => useStore.getState().setSidebarEdit("hiddenProjects", row.id, null)}>
                    {t("Restore to sidebar")}
                  </button>
                ) : (
                  <div className="flex max-w-[65%] flex-wrap justify-end gap-2">
                    <button disabled={!!busy} className={action} onClick={() => restore(row)}>
                      {busy === row.id ? <Spinner size={14} /> : t(row.nativeArchive ? "Restore in Codex" : "Unarchive")}
                    </button>
                    <button disabled={busy === row.id} className={cx(action, "text-(--danger)")}
                      onClick={() => useStore.getState().requestChatRemoval(row)}>
                      {t("Remove from this app")}
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </>
  );
}
