const base = (p) => String(p || "").replaceAll("\\", "/").replace(/\/+$/, "").split("/").pop();

export function groupHooks(data) {
  const user = new Map(); // key -> hook (deduped across cwd groups)
  const plugins = new Map(); // pluginLabel -> Map(key -> hook)
  const projects = new Map(); // projectLabel -> Map(key -> hook)
  for (const g of data || []) {
    for (const h of g.hooks || []) {
      if (h.pluginId) {
        const label = String(h.pluginId).split("@")[0];
        if (!plugins.has(label)) plugins.set(label, new Map());
        plugins.get(label).set(h.key, h);
      } else if (h.source === "user") {
        user.set(h.key, h);
      } else {
        const label = base(g.cwd);
        if (!projects.has(label)) projects.set(label, new Map());
        projects.get(label).set(h.key, h);
      }
    }
  }
  const toList = (m) => [...m.values()].sort((a, b) => (a.displayOrder ?? 0) - (b.displayOrder ?? 0));
  return {
    user: toList(user),
    plugins: [...plugins.entries()].map(([label, m]) => ({ label, hooks: toList(m) })),
    projects: [...projects.entries()].map(([label, m]) => ({ label, hooks: toList(m) })),
  };
}
