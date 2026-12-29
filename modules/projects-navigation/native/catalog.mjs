import { pluginRequestParams, pluginInstallDescriptor } from "../renderer/plugin-rpc.mjs";
import { pluginSlug, appDisplayName } from "../renderer/navigation-data.mjs";
import { loadCatalog, skillEntry, pluginEntry } from "./catalog-lists.mjs";
export { pluginEntry };

function skillFolder(skill, state) {
  if (!skill || !["repo", "user"].includes(skill.scope)) return;
  const norm = (path) => String(path || "").replaceAll("\\", "/").replace(/\/$/, "");
  const file = norm(skill.path);
  if (!/\/SKILL\.md$/i.test(file) || /(?:^|\/)\.{1,2}(?:\/|$)/.test(file) || file.startsWith("//")) return;
  const path = file.slice(0, file.lastIndexOf("/"));
  const roots = skill.scope === "user" ? [state.appInfo?.home] :
    Object.values(state.gs?.["local-projects"] || {}).flatMap((project) => project.rootPaths || []);
  const prefixes = skill.scope === "user" ? ["/.codex/skills/", "/.agents/skills/"] :
    ["/.codex/skills/", "/.agents/skills/", "/skills/"];
  for (const root of roots) {
    if (!root) continue;
    for (const suffix of prefixes) {
      const base = norm(root) + suffix;
      if (path.startsWith(base) && /^[^/:]+$/.test(path.slice(base.length))) return path;
    }
  }
}

async function targetsFor(plugin, api) {
  try {
    const result = await api.agentRuntimePluginTargets(pluginInstallDescriptor(plugin));
    if (result?.targets?.length) return result.targets;
    throw new Error("No available providers");
  } catch (error) {
    return [
      { id: "codex", label: "Codex", available: true, installed: !!plugin.installed },
      ...["kimi", "claude"].map((id) => ({ id, available: false, reason: error.message })),
    ];
  }
}

export function createCatalog(store, api, invalidate) {
  let page, tab = "plugins", list, detail, revision = 0;
  // Keep previously visited settings lists and their counts until the page closes.
  // The tokens are per list so a late Apps reply cannot replace the active Skills tab.
  const visited = new Map();
  const requests = new Map();
  let previousDetail, previousBusy, previousTab, previousMode, previousRevision;
  const busy = new Set();
  const state = () => store.getState();
  const enabled = (target) => state().providers[target.id] === "enabled";
  const isManager = () => page === "manager";
  const kind = () => isManager() ? tab === "marketplace" ? "plugins" : tab : page;
  const toast = (text, type) => state().toast(text, type);
  const update = (current, patch) => {
    if (!detail || detail.identity !== current.identity) return;
    detail = { ...detail, ...patch };
  };

  async function load(refresh = false, source = kind()) {
    if (!page) return;
    const cached = visited.get(source);
    if (!refresh && cached) {
      if (source === kind()) list = cached;
      return;
    }
    const request = {};
    requests.set(source, request);
    const publish = (next) => {
      if (requests.get(source) !== request) return;
      visited.set(source, next);
      revision++;
      if (source === kind()) list = next;
    };
    if (!cached?.items) publish({ view: { loading: true } });
    const timer = setTimeout(() => {
      publish({ view: { error: "Loading timed out." } });
    }, 15000);
    try {
      publish(await loadCatalog(source, state(), api.rpc));
    } catch (error) {
      publish({ view: { error: error.message || "Could not load this list." } });
    } finally {
      clearTimeout(timer);
    }
  }

  function sync(s, patch, main) {
    const next = !main ? null : s.ui.settingsOpen ? s.ui.settingsSection === "plugins" ? "manager" : null :
      s.ui.navView === "plugins" ? s.ui.pluginsTab === "skills" ? "directory" : "catalog" : null;
    if (next !== page) {
      page = next;
      visited.clear();
      requests.clear();
      list = null;
      detail = null;
      tab = "plugins";
      load();
    }
    if (previousRevision !== revision || tab !== previousTab || page !== previousMode) {
      previousTab = tab;
      previousMode = page;
      previousRevision = revision;
      const count = visited.get("plugins")?.view?.marketplaces?.length || 0;
      const counts = isManager() ? Object.fromEntries([...visited]
        .filter(([, value]) => value.items)
        .map(([id, value]) => [id, value.items.length])) : {};
      patch.catalog = page ? { ...list?.view, tab, page, counts, marketplaceCount: count } : null;
    }
    if (detail !== previousDetail) {
      previousDetail = detail;
      patch.catalogDetail = detail?.view || null;
    }
    const current = [...busy].join("|");
    if (previousBusy !== current) {
      previousBusy = current;
      patch.catalogBusy = [...busy];
    }
  }

  async function show(item, skill) {
    const source = skill ? skillEntry(item) : pluginEntry(item);
    const current = detail = { identity: {}, item, view: { ...source, skill, loading: true } };
    if (skill) {
      const folder = skillFolder(item, state());
      let body;
      try {
        const file = await api.rpc("fs/readFile", { path: item.path });
        const text = typeof file === "string" ? file : file.dataBase64 ?
          nativeBase64Text(file.dataBase64) : file.content || file.data || "";
        body = text.replace(/\r\n/g, "\n").replace(/^---\n[\s\S]*?\n---\n?/, "")
          .replace(/^\s*#\s+[^\n]*\n+/, "").trim();
      } catch {
        body = source.desc;
      }
      update(current, { view: { ...source, skill: true, body, folder } });
      return;
    }
    const [response, targets] = await Promise.all([
      Promise.resolve().then(() => api.rpc("plugin/read", pluginRequestParams(item))).catch(() => null),
      targetsFor(item, api),
    ]);
    const data = response?.plugin || response || {};
    const iface = item.interface || {};
    const prompts = [iface.defaultPrompt].flat().filter((v) => typeof v === "string" && v);
    const view = { ...source, prompts, targets, shareUrl: data.shareUrl,
      version: data.summary?.localVersion || item.localVersion || item.version, developer: iface.developerName,
      long: iface.longDescription, website: iface.websiteUrl, privacy: iface.privacyPolicyUrl, terms: iface.termsOfServiceUrl,
      apps: (data.apps || []).map((a) => ({ name: appDisplayName(a), desc: a.description })),
      skills: (data.skills || []).map(skillEntry),
    };
    update(current, { view, targets });
  }

  async function install(entry, id) {
    if (!entry || entry.view.skill || !entry.targets?.length) return;
    const all = id === "all";
    const successes = [];
    const errors = [];
    const eligible = (t) => enabled(t) && !t.installed && t.available && (id === t.id || all);
    let targets = entry.targets;
    let item = entry.item;
    const codex = targets.find((t) => t.id === "codex" && eligible(t));
    if (codex) {
      try {
        await api.rpc("plugin/install", pluginRequestParams(item));
        successes.push("Codex");
        const refreshed = await loadCatalog("catalog", state(), api.rpc);
        item = refreshed.items.find((p) => p.id === item.id) || item;
        targets = await targetsFor(item, api);
      } catch (error) {
        errors.push("Codex · " + error.message);
      }
    }
    const external = targets.filter((t) => t.id !== "codex" && eligible(t));
    const results = await Promise.allSettled(external.map((t) =>
      api.agentRuntimePluginInstall(t.id, pluginInstallDescriptor(item))));
    results.forEach((result, index) => {
      const { id, label } = external[index];
      if (result.status === "fulfilled") successes.push(label || id);
      else errors.push((label || id) + " · " + result.reason?.message);
    });
    if (successes.length) {
      const value = successes.join(", ");
      toast(state().ui.language === "zh-CN" ? "已安装到 " + value : "Installed for " + value);
      invalidate();
      if (["manager", "catalog"].includes(page)) await load(true, isManager() ? "plugins" : "catalog");
    }
    if (entry.identity === detail?.identity) await show(item, false);
    if (errors.length) toast(errors.join(" · "), "error");
  }

  function tryPrompt(entry, index, name) {
    const { item, view } = entry;
    const prompts = [item.interface?.defaultPrompt].flat().filter(Boolean);
    const prompt = prompts[index || 0];
    const skill = { kind: "skill", name: view.skill ? item.name : pluginSlug(item),
      displayName: name || view.name, path: view.skill ? item.path : "",
      icon: view.skill ? item.interface?.iconSmall : item.interface?.composerIcon || item.interface?.logo };
    detail = null;
    if (isManager()) state().setUi({ settingsOpen: false, settingsSection: null });
    state().newChatWithPrefill(prompt ? prompt + " " : "", [skill]);
  }

  async function action(op, key, arg) {
    if (!page) return;
    if (op === "close") { detail = null; return; }
    if (op === "reload") return load(true);
    if (op === "tab" && isManager() && ["plugins", "apps", "mcps", "skills", "marketplace"].includes(key)) {
      detail = null;
      tab = key;
      return load();
    }
    const isSkill = kind() === "directory" || kind() === "skills";
    const keyAtStart = kind();
    const source = list?.items || [];
    const find = (value) => source.find((item) => (isSkill ? item.path : item.id) === value);
    if (op === "detail") {
      const item = find(key);
      if (item) await show(item, isSkill);
      return;
    }
    if (op === "prompt" && detail) return tryPrompt(detail, key, arg);
    if (busy.size) return;
    busy.add(key || op);
    const current = detail;
    try {
      if (op === "install") return await install(current, key);
      const item = find(key);
      if (!item) return;
      if (op === "toggle" && isSkill) {
        const next = !item.enabled;
        const result = await api.rpc("skills/config/write", { path: item.path, enabled: next });
        const enabled = result?.effectiveEnabled ?? next;
        item.enabled = enabled;
        if (current?.item.path === item.path) update(current, { view: { ...current.view, enabled } });
      } else if (op === "toggle" && isManager() && tab === "plugins") {
        const keyPath = "plugins." + JSON.stringify(item.id) + ".enabled";
        await api.rpc("config/value/write", { keyPath, value: !item.enabled, mergeStrategy: "replace" });
      } else if (op === "remove" && !isSkill && item.installed) {
        await api.rpc("plugin/uninstall", { pluginId: item.id });
        if (detail?.item.id === item.id) detail = null;
      } else if (op === "remove" && isSkill && current?.item.path === key) {
        const folder = skillFolder(item, state());
        if (!folder || folder !== arg || folder !== current.view.folder) throw new Error("Invalid skill folder");
        await api.rpc("fs/remove", { path: folder, recursive: true });
        if (detail?.item.path === key) detail = null;
      } else return;
      invalidate();
      if (visited.get(keyAtStart)?.items === source) await load(true, keyAtStart);
    } finally {
      busy.clear();
    }
  }
  return { sync, action };
}
