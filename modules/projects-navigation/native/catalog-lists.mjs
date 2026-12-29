import { appDisplayName, flattenPluginList, pluginName, pluginSlug, CATEGORY_ORDER, FEATURED_SLUGS } from "../renderer/navigation-data.mjs";
import { skillName, skillDesc, isPluginSkill, sortSkills, dedupeByName } from "../renderer/skill-list.mjs";
import { loadInstalled } from "../renderer/plugin-rpc.mjs";
import { loadApps, loadMcps, loadSkills } from "@modules/settings/plugin-lists";

const pathKey = (path) => String(path || "").replaceAll("\\", "/").replace(/\/$/, "");
const group = (title, entries, lookup) => ({ title, ids: entries.map((item) => lookup.get(item)) });
const groupBy = (list, getKey) => {
  const groups = new Map();
  for (const entry of list) {
    const key = getKey(entry);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(entry);
  }
  return groups;
};

export function pluginEntry(item) {
  return {
    id: item.id, name: pluginName(item), installed: !!item.installed, enabled: !!item.enabled,
    desc: item.interface?.shortDescription, market: item._marketplace, path: item.source?.path,
    image: item.interface?.composerIcon || item.interface?.logo,
    logoUrl: item.interface?.logoUrl, color: item.brandColor || item.interface?.brandColor,
  };
}
export function skillEntry(item) {
  return {
    id: item.path, name: skillName(item), slug: item.name, enabled: !!item.enabled, path: item.path,
    desc: skillDesc(item), image: item.interface?.iconSmall, color: item.interface?.brandColor,
  };
}
export function appEntry(item) {
  return { name: item.displayName || item.name || appDisplayName(item), desc: item.description,
    logoUrl: item.logoUrl || item.iconAssets?.["256_square"] };
}

export function pluginList(result) {
  const items = flattenPluginList(result);
  const indices = new Map(items.map((item, i) => [item, i]));
  const bySlug = new Map();
  for (const item of items) if (!bySlug.has(pluginSlug(item))) bySlug.set(pluginSlug(item), item);
  const featured = FEATURED_SLUGS.map((slug) => bySlug.get(slug)).filter(Boolean);
  const catalog = items.filter((p) => p._marketplace === "openai-curated-remote");
  const categories = groupBy(catalog, (p) => p.interface?.category || "Other");
  const rank = { "openai-primary-runtime": 0, "openai-bundled": 1, personal: 2 };
  const locals = items.filter((p) => p._marketplace !== "openai-curated-remote" && p.installed &&
    !FEATURED_SLUGS.includes(pluginSlug(p))).sort((a,b) => (rank[a._marketplace] ?? 3) - (rank[b._marketplace] ?? 3));
  const productivity = categories.get("Productivity") || [];
  categories.set("Productivity", [...productivity.slice(0, 6), ...locals, ...productivity.slice(6)]);
  const sections = [group("Featured", featured, indices)];
  for (const name of new Set([...CATEGORY_ORDER, ...categories.keys()])) {
    const members = categories.get(name);
    if (members?.length) sections.push(group(name, members, indices));
  }
  const personal = [];
  const others = groupBy(items.filter((p) =>
    !["openai-bundled", "openai-primary-runtime", "openai-curated-remote"].includes(p._marketplace)), (p) => p._marketplace || "Other");
  if (others.has("personal")) personal.push(group("Created by you", others.get("personal"), indices));
  for (const [name, members] of others) {
    if (name !== "personal") personal.push(group(name[0].toUpperCase() + name.slice(1), members, indices));
  }
  return { items, view: { rows: items.map(pluginEntry), sections, personal } };
}

function skillList(groups, home, roots) {
  const lists = groups.map((g) => (g.skills || []).filter((s) => !isPluginSkill(s)));
  const all = sortSkills(dedupeByName(lists));
  const personal = sortSkills(dedupeByName(lists.map((list) => list.filter((s) => s.scope === "user" &&
    ["/.codex/skills/", "/.agents/skills/"].some((suffix) => pathKey(s.path).startsWith(pathKey(home) + suffix))))));
  const candidates = [];
  for (const root of roots) {
    const key = pathKey(root);
    const skills = groups.find((g) => pathKey(g.cwd) === key)?.skills || [];
    const direct = (s) => pathKey(s.path).startsWith(key + "/skills/");
    const repo = sortSkills(dedupeByName([skills.filter((s) =>
      s.scope === "repo" && !isPluginSkill(s) && (direct(s) || pathKey(s.path).startsWith(key + "/.codex/skills/")))]));
    if (repo.length >= 2) candidates.push({ name: key.split("/").at(-1), skills: repo, order: repo.some(direct) ? 0 : 1 });
  }
  const indices = new Map();
  const items = [];
  function collect(title, entries) {
    for (const item of entries) if (!indices.has(item)) {
      indices.set(item, items.length);
      items.push(item);
    }
    return group(title, entries, indices);
  }
  const installed = collect("Installed", all);
  const scopes = personal.length ? [collect("Personal", personal)] : [];
  const covered = new Set();
  candidates.sort((a, b) => a.order - b.order || a.name.localeCompare(b.name, "zh"));
  for (const project of candidates) {
    if (project.skills.every((s) => covered.has(s.name))) continue;
    for (const skill of project.skills) covered.add(skill.name);
    scopes.push(collect(project.name, project.skills));
  }
  return { items, view: { rows: items.map(skillEntry), installed, scopes } };
}

export async function loadCatalog(kind, state, rpc) {
  const home = state.appInfo?.home || "";
  let items, entries;
  switch (kind) {
    case "catalog": return pluginList(await rpc("plugin/list", {}));
    case "directory": {
      const roots = [...new Set(Object.values(state.gs?.["local-projects"] || {}).flatMap((p) => p.rootPaths || []))];
      const { data } = await rpc("skills/list", { cwds: [home, ...roots] });
      return skillList(data || [], home, roots);
    }
    case "plugins": {
      const { plugins, marketplaces } = await loadInstalled(rpc);
      return { items: plugins, view: { rows: plugins.map(pluginEntry),
        marketplaces: marketplaces.map((m) => ({ name: m.name, desc: m.path })) } };
    }
    case "apps":
      items = await loadApps(rpc);
      entries = items.map(appEntry);
      break;
    case "mcps":
      items = await loadMcps(rpc);
      entries = items.map((item) => ({ name: item.name, desc: item.serverInfo?.name,
        tools: item.tools && Object.keys(item.tools).length }));
      break;
    case "skills":
      items = await loadSkills(rpc, home);
      entries = items.map(skillEntry);
      break;
    default: throw new Error("Unknown list");
  }
  return { items, view: { rows: entries } };
}
