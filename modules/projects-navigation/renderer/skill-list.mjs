function titleizeSlug(slug) {
  return String(slug || "")
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((w) => (w === "cli" ? "CLI" : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(" ");
}
export function skillName(s) {
  return s.interface?.displayName || titleizeSlug(s.name) || "Skill";
}
export function skillDesc(s) {
  return s.interface?.shortDescription || s.shortDescription || s.description || "";
}
// Plugin-provided skills carry "plugin:skill" names — the reference Skills
// tab hides them everywhere (they live on the Plugins tab instead).
export const isPluginSkill = (s) => (s.name || "").includes(":");
// zh collation matches the reference ordering (CJK first, then Latin).
export function sortSkills(list) {
  return [...list].sort((a, b) => skillName(a).localeCompare(skillName(b), "zh"));
}
// The reference dedupes by skill name (same skill installed in several
// projects shows once). When copies differ, the one carrying metadata
// (interface / shortDescription — typically the repo copy) wins over a bare
// linked copy of the same skill.
export function dedupeByName(lists) {
  const seen = new Map();
  const score = (s) => (s.interface ? 2 : 0) + (s.shortDescription ? 1 : 0);
  for (const list of lists) {
    for (const s of list || []) {
      const prev = seen.get(s.name);
      if (!prev || score(s) >= score(prev)) seen.set(s.name, s);
    }
  }
  return [...seen.values()];
}
