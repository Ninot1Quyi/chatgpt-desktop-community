export async function loadInstalled(rpc) {
  let result;
  try {
    result = await rpc("plugin/installed", {});
  } catch (error) {
    // Older app-servers may only support the full catalog.
    if (error.code !== -32601 && !/method not found|unknown (method|variant)|unsupported method/i.test(error.message)) throw error;
    result = await rpc("plugin/list", {});
  }

  const marketplaces = result.marketplaces || [];
  const plugins = [];
  for (const mp of marketplaces) {
    for (const plugin of mp.plugins || []) {
      if (plugin.installed) plugins.push({ ...plugin, _marketplace: mp.name, _marketplacePath: mp.path });
    }
  }
  return { plugins, marketplaces: marketplaces.filter((mp) => mp.name === "personal") };
}

function nonEmptyString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function fallbackPluginName(plugin) {
  const id = nonEmptyString(plugin?.id);
  return id ? id.split("@")[0].trim() : null;
}

export function pluginRequestParams(plugin) {
  const localPluginName = nonEmptyString(plugin?.name) || fallbackPluginName(plugin);
  if (!localPluginName) {
    throw new Error("Plugin metadata does not include a plugin name");
  }

  const marketplacePath = nonEmptyString(plugin?._marketplacePath);
  if (marketplacePath) {
    return { pluginName: localPluginName, marketplacePath };
  }

  const remoteMarketplaceName = nonEmptyString(plugin?._marketplace);
  if (remoteMarketplaceName) {
    const remotePluginName =
      nonEmptyString(plugin?.remotePluginId) || localPluginName;
    return {
      pluginName: remotePluginName,
      remoteMarketplaceName,
    };
  }

  return { pluginName: localPluginName };
}

export function pluginInstallDescriptor(plugin) {
  const source = plugin?.source && typeof plugin.source === "object"
    ? Object.fromEntries(
      [
        "type",
        "path",
        "url",
        "ref",
        "refName",
        "sha",
        "package",
        "version",
        "registry",
      ]
        .filter((key) => plugin.source[key] != null)
        .map((key) => [key, plugin.source[key]]),
    )
    : null;
  return {
    id: nonEmptyString(plugin?.id),
    name: nonEmptyString(plugin?.name),
    installed: plugin?.installed === true,
    source,
    installPath: nonEmptyString(plugin?.installPath),
    root: nonEmptyString(plugin?.root),
    path: nonEmptyString(plugin?.path),
  };
}
