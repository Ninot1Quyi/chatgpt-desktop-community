import { parseAutomationToml, parsePrSearch, flattenPluginList, pluginSlug, pluginName } from "../renderer/navigation-data.mjs";

async function pullRequests(state, rpc, live) {
  const repos = [...new Set(state.threads.map((t) => t.cwd).filter(Boolean))].slice(0, 8);
  const login = rpc("command/exec", { command: ["gh", "api", "user", "--jq", ".login"], timeoutMs: 15000 })
    .then((r) => (r?.stdout || "").trim()).catch(() => "");
  const result = [];
  const sort = (items) => items.sort((a, b) => new Date(b.updatedAt || 0) - new Date(a.updatedAt || 0));
  try {
    let id = state.activeThreadId;
    if (!id) {
      const page = await rpc("thread/list", { cursor: null, limit: 1, useStateDbOnly: true });
      id = page?.data?.[0]?.id || page?.threads?.[0]?.id;
      if (id && live()) await rpc("thread/resume", { threadId: id }).catch(() => {});
    }
    if (id) {
      const seen = new Set();
      for (const query of ["author:@me", "review-requested:@me", "reviewed-by:@me"]) {
        if (!live()) return;
        const response = await rpc("mcpServer/tool/call", {
          server: "codex_apps", tool: "github.search_prs", arguments: { query }, threadId: id,
        });
        for (const row of parsePrSearch(response)) {
          if (!seen.has(row.url)) result.push({ ...row, _bucket: query });
          seen.add(row.url);
        }
      }
      if (result.length) return { rows: sort(result), me: await login };
    }
  } catch {
    // A GitHub CLI session can still serve the inbox without the connector.
  }
  const rows = [];
  let errors = 0;
  for (const cwd of repos) {
    if (!live()) return;
    try {
      const response = await rpc("command/exec", {
        command: ["gh", "pr", "list", "--state", "all", "--limit", "20", "--json",
          "number,title,state,headRefName,baseRefName,url,updatedAt,isDraft,body,author,reviewRequests"],
        cwd, timeoutMs: 20000,
      });
      if (response.exitCode) throw new Error("Repository unavailable");
      for (const item of JSON.parse(response.stdout || response.output || "[]")) rows.push({ ...item, repo: cwd });
    } catch {
      errors++;
    }
  }
  return { rows: sort(rows), me: await login, errors, count: repos.length };
}

async function scheduled(state, rpc, live) {
  const path = state.codexHome + "/automations";
  const root = await rpc("fs/readDirectory", { path }).catch(() => null);
  const rows = [];
  for (const entry of root?.entries || []) {
    if (!live()) return;
    const id = entry.fileName;
    if (!entry.isDirectory || !id || id === "." || id === ".." || /[\\/:]/.test(id)) continue;
    const data = await rpc("fs/readFile", { path: path + "/" + id + "/automation.toml" }).catch(() => null);
    if (data == null) continue;
    const text = typeof data === "string" ? data : data.dataBase64 ?
      nativeBase64Text(data.dataBase64) : data.content || data.data || "";
    const row = parseAutomationToml(text);
    rows.push({ ...row, id: row.id || id, name: row.name || id });
  }
  const time = (row) => 60 * Number(/BYHOUR=(\d+)/i.exec(row.rrule)?.[1] ?? 99) +
    Number(/BYMINUTE=(\d+)/i.exec(row.rrule)?.[1] ?? 99);
  rows.sort((a, b) => Number(b.status === "ACTIVE") - Number(a.status === "ACTIVE") ||
    a.name.localeCompare(b.name) || time(a) - time(b));
  return { rows };
}

async function loadSite(state, rpc) {
  const plugins = flattenPluginList(await rpc("plugin/list", {}));
  return { plugin: plugins.find((p) => pluginSlug(p) === "sites" || pluginName(p).toLowerCase() === "sites") };
}

export function createNavigation(store, api) {
  let page, view, previous, sequence = 0;
  const readers = { "pull-requests": pullRequests, scheduled, sites: loadSite };
  async function reload() {
    const request = ++sequence;
    const read = readers[page];
    if (!read) {
      view = null;
      return;
    }
    const live = () => request === sequence;
    view = { loading: true };
    try {
      const value = await read(store.getState(), api.rpc, live);
      if (live()) view = value;
    } catch (error) {
      if (live()) view = { error: error.message };
    }
  }
  function sync(state, patch, main) {
    const next = main && state.status === "ready" && state.ui.navView;
    if (next !== page) {
      page = next;
      reload();
    }
    if (previous !== view) patch.navigation = previous = view;
  }
  function review(url) {
    if (page !== "pull-requests" || !view?.rows?.some((p) => p.url === url) || !/^https?:\/\/\S+$/.test(url)) return;
    store.getState().setUi({ navView: "chats" });
    return store.getState().sendMessage("Review this pull request: " + url);
  }
  function sites(open) {
    const entry = open && view?.plugin;
    const site = { kind: "site", name: "Sites", displayName: "Sites" };
    if (!entry) return store.getState().newChatWithPrefill("Create a website that …", [site]);
    const info = entry.interface || {};
    if (info.websiteUrl) return api.openExternal(info.websiteUrl);
    const prompt = [info.defaultPrompt].flat().find(Boolean) || "Create a website that ";
    const skill = { kind: "skill", name: pluginSlug(entry), displayName: pluginName(entry),
      path: entry.source?.path || "", icon: info.composerIcon || info.logo || null };
    store.getState().newChatWithPrefill(prompt + " ", [entry.installed ? skill : site]);
  }
  return { reload, sync, review, sites };
}
