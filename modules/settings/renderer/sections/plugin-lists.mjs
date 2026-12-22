export async function loadApps(rpc) {
  const result = await rpc("app/list", { cursor: null, limit: 50, threadId: null, forceRefetch: false });
  return result?.data || result?.apps || [];
}

export async function loadMcps(rpc) {
  const [result, cfg] = await Promise.all([
    rpc("mcpServerStatus/list", { cursor: null, limit: 50, detail: "full", threadId: null }),
    rpc("config/read", {}).catch(() => null),
  ]);
  const servers = cfg?.config?.mcp_servers || cfg?.config?.mcpServers;
  const all = result?.data || [];
  if (!servers || typeof servers !== "object") return all;
  return all.filter((server) => Object.hasOwn(servers, server.name));
}

export async function loadSkills(rpc, home) {
  const result = await rpc("skills/list", { cwds: [home] });
  const root = home.replaceAll("\\", "/").replace(/\/$/, "");
  const dirs = [root + "/.codex/skills/", root + "/.agents/skills/"];
  const byName = new Map();
  for (const group of result?.data || []) {
    for (const skill of group.skills || []) {
      const path = (skill.path || "").replaceAll("\\", "/");
      if (skill.scope === "user" && dirs.some((dir) => path.startsWith(dir)) && !byName.has(skill.name)) {
        byName.set(skill.name, skill);
      }
    }
  }
  return [...byName.values()];
}

// A late response is still useful unless the user has retried or left settings.
export function watchList(request, onData, onError, timeoutMs = 15000) {
  let live = true;
  const timer = setTimeout(() => onError("Loading timed out."), timeoutMs);
  request.then(
    (data) => {
      clearTimeout(timer);
      if (live) onData(data);
    },
    () => {
      clearTimeout(timer);
      if (live) onError("Could not load this list.");
    },
  );
  return () => {
    live = false;
    clearTimeout(timer);
  };
}
