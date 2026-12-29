import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const SHARED_RENDERER_MODULES = Object.freeze({
  "@app": "renderer/src",
  "@modules/conversations/state": "modules/conversations/renderer/state.js",
  "@modules/conversations/composer-drafts": "modules/conversations/renderer/composer-drafts.mjs",
  "@modules/conversations/native-composer": "modules/conversations/native/composer.mjs",
  "@modules/conversations/native-presentation": "modules/conversations/native/presentation.mjs",
  "@modules/projects-navigation/plugin-rpc":
    "modules/projects-navigation/renderer/plugin-rpc.mjs",
  "@modules/projects-navigation/state":
    "modules/projects-navigation/renderer/state.js",
  "@modules/projects-navigation/catalog":
    "modules/projects-navigation/renderer/sidebar-projects.mjs",
  "@modules/projects-navigation/native-actions": "modules/projects-navigation/native/actions.mjs",
  "@modules/projects-navigation/native-navigation": "modules/projects-navigation/native/navigation.mjs",
  "@modules/projects-navigation/native-catalog": "modules/projects-navigation/native/catalog.mjs",
  "@modules/settings/plugin-lists": "modules/settings/renderer/sections/plugin-lists.mjs",
  "@modules/projects-navigation/native-usage": "modules/projects-navigation/native/usage.mjs",
  "@modules/settings/native-profile": "modules/settings/native/profile.mjs",
  "@modules/settings/navigation": "modules/settings/native/navigation.json",
  "@modules/settings/native-settings": "modules/settings/native/settings.mjs",
  "@modules/projects-navigation/roots":
    "modules/projects-navigation/shared/project-roots.mjs",
  "@modules/workspace-panels/agents": "modules/workspace-panels/renderer/outputs-agents.mjs",
  "@modules/workspace-panels/native-review": "modules/workspace-panels/native/review.mjs",
  "@modules/workspace-panels/native-outputs": "modules/workspace-panels/native/outputs.mjs",
  "@modules/workspace-panels/native-actions": "modules/workspace-panels/native/actions.mjs",
  "@modules/workspace-panels/file-icon-map": "modules/workspace-panels/renderer/panel/fileIconMap.js",
  "@modules/agent-runtimes/state": "modules/agent-runtimes/renderer/state.js",
  "@modules/agent-runtimes/usage": "modules/agent-runtimes/renderer/codexUsage.js",
  "@modules/agent-runtimes/kimi-usage": "modules/agent-runtimes/renderer/kimi-usage.mjs",
  "@modules/preferences/state": "modules/preferences/renderer/state.js",
});

const SHARED_MAIN_MODULES = Object.freeze({
  "@modules/agent-runtimes":
    "modules/agent-runtimes/main/register-ipc.cjs",
  "@modules/agent-runtimes/web-profile": "modules/agent-runtimes/main/kimi-web-profile.cjs",
  "@modules/agent-runtimes/native-io": "modules/agent-runtimes/native/io/index.cjs",
  "@modules/agent-runtimes/codex-release": "modules/agent-runtimes/main/codex-release.cjs",
});

export const PRODUCT = Object.freeze({
  packageName: "chatgpt-desktop-community",
  productName: "ChatGPT Desktop Community",
  appId: "com.ninot1quyi.chatgpt-desktop-community",
});

const IMPLEMENTATIONS = Object.freeze({
  "desktop-shell": {
    "windows-frameless": {
      native: "modules/desktop-shell/implementations/windows-frameless/native.rs",
      cargo: "modules/desktop-shell/implementations/windows-frameless/frames.mjs",
    },
    "macos-native": {
      native: "modules/desktop-shell/implementations/macos-native/native.rs",
    },
  },
  shortcuts: {
    "control-key": {
      renderer: "modules/shortcuts/implementations/control-key/index.mjs",
    },
    "command-key": {
      renderer: "modules/shortcuts/implementations/command-key/index.mjs",
    },
  },
  terminal: {
    powershell: {
      renderer: "modules/terminal/implementations/powershell/index.mjs",
      native: "modules/terminal/implementations/powershell/native.rs",
    },
    "posix-login-shell": {
      renderer: "modules/terminal/implementations/posix-login-shell/index.mjs",
      native: "modules/terminal/implementations/posix-login-shell/native.rs",
    },
  },
  "host-copy": {
    "file-explorer": {
      renderer: "modules/host-copy/implementations/file-explorer/index.mjs",
    },
    finder: {
      renderer: "modules/host-copy/implementations/finder/index.mjs",
    },
  },
  "runtime-locator": {
    "win32-executable": {
      native: "modules/runtime-locator/implementations/win32-executable/native.rs",
      main: "modules/runtime-locator/implementations/win32-executable/index.cjs",
    },
    "posix-executable": {
      native: "modules/runtime-locator/implementations/posix-executable/native.rs",
      main: "modules/runtime-locator/implementations/posix-executable/index.cjs",
    },
  },
  "agent-runtimes": {
    "win32-cli": {
      native: "modules/agent-runtimes/implementations/win32-cli/native.rs",
      main: "modules/agent-runtimes/implementations/win32-cli/host.cjs",
    },
    "posix-cli": {
      native: "modules/agent-runtimes/implementations/posix-cli/native.rs",
      main: "modules/agent-runtimes/implementations/posix-cli/host.cjs",
    },
  },
  "workspace-panels": {
    webview2: { native: "modules/workspace-panels/implementations/webview2/native.rs" },
    wkwebview: { native: "modules/workspace-panels/implementations/wkwebview/native.rs" },
  },
  updater: {
    nsis: {
      native: "modules/updater/implementations/nsis/native.rs",
    },
    squirrel: {
      native: "modules/updater/implementations/squirrel/native.rs",
    },
  },
  distribution: {
    "nsis-x64": {
      native: "modules/distribution/implementations/nsis-x64/native.mjs",
    },
    "dmg-zip": {
      native: "modules/distribution/implementations/dmg-zip/native.mjs",
    },
  },
});

const WINDOWS_MODULES = Object.freeze({
  "desktop-shell": "windows-frameless",
  shortcuts: "control-key",
  terminal: "powershell",
  "host-copy": "file-explorer",
  "runtime-locator": "win32-executable",
  "agent-runtimes": "win32-cli",
  "workspace-panels": "webview2",
  updater: "nsis",
  distribution: "nsis-x64",
});

const MACOS_MODULES = Object.freeze({
  "desktop-shell": "macos-native",
  shortcuts: "command-key",
  terminal: "posix-login-shell",
  "host-copy": "finder",
  "runtime-locator": "posix-executable",
  "agent-runtimes": "posix-cli",
  "workspace-panels": "wkwebview",
  updater: "squirrel",
  distribution: "dmg-zip",
});

export const TARGETS = Object.freeze({
  "win32-x64": {
    id: "win32-x64",
    platform: "win32",
    updateTarget: "win32-x64",
    arch: "x64",
    runtimeTarget: "win32-x64",
    modules: WINDOWS_MODULES,
  },
  "darwin-arm64": {
    id: "darwin-arm64",
    platform: "darwin",
    updateTarget: "darwin-universal",
    arch: "arm64",
    runtimeTarget: "darwin-arm64",
    modules: MACOS_MODULES,
  },
  "darwin-x64": {
    id: "darwin-x64",
    platform: "darwin",
    updateTarget: "darwin-universal",
    arch: "x64",
    runtimeTarget: "darwin-x64",
    modules: MACOS_MODULES,
  },
  "darwin-universal": {
    id: "darwin-universal",
    platform: "darwin",
    updateTarget: "darwin-universal",
    arch: "universal",
    runtimeTarget: "darwin-universal",
    modules: MACOS_MODULES,
  },
});

export function targetIds() {
  return Object.keys(TARGETS);
}

export function resolveTarget(id) {
  if (!id || !Object.hasOwn(TARGETS, id)) {
    throw new Error(
      `Missing or invalid --target. Expected one of: ${targetIds().join(", ")}`,
    );
  }
  return TARGETS[id];
}

export function readTargetArg(args) {
  const equalsArg = args.find((arg) => arg.startsWith("--target="));
  if (equalsArg) return equalsArg.slice("--target=".length);
  const index = args.indexOf("--target");
  return index >= 0 ? args[index + 1] : null;
}

function implementationFor(target, moduleName, surface) {
  const implementationName = target.modules[moduleName];
  const implementation = IMPLEMENTATIONS[moduleName]?.[implementationName];
  const relativePath = implementation?.[surface];
  if (!relativePath) {
    throw new Error(
      `Target ${target.id} does not provide ${surface} implementation for ${moduleName}`,
    );
  }
  const absolutePath = path.join(repoRoot, relativePath);
  if (!fs.existsSync(absolutePath)) {
    throw new Error(
      `Target ${target.id} selects missing ${moduleName} implementation: ${relativePath}`,
    );
  }
  return absolutePath;
}

export function rendererAliases(target) {
  const aliases = {
    "@modules/shortcuts": implementationFor(target, "shortcuts", "renderer"),
    "@modules/terminal": implementationFor(target, "terminal", "renderer"),
    "@modules/host-copy": implementationFor(target, "host-copy", "renderer"),
  };
  for (const [alias, relativePath] of Object.entries(SHARED_RENDERER_MODULES)) {
    const absolutePath = path.join(repoRoot, relativePath);
    if (!fs.existsSync(absolutePath)) {
      throw new Error(`Missing shared renderer module entry: ${relativePath}`);
    }
    aliases[alias] = absolutePath;
  }
  return aliases;
}

export function mainAliases(target) {
  const aliases = {
    "@modules/runtime-locator": implementationFor(target, "runtime-locator", "main"),
    "@modules/agent-runtime-host": implementationFor(target, "agent-runtimes", "main"),
  };
  for (const [alias, relativePath] of Object.entries(SHARED_MAIN_MODULES)) {
    const absolutePath = path.join(repoRoot, relativePath);
    if (!fs.existsSync(absolutePath)) {
      throw new Error(`Missing shared main module entry: ${relativePath}`);
    }
    aliases[alias] = absolutePath;
  }
  return aliases;
}

export function nativeDistribution(target) {
  return implementationFor(target, "distribution", "native");
}

export function nativeCargo(target) {
  const name = target.modules["desktop-shell"];
  return IMPLEMENTATIONS["desktop-shell"][name].cargo
    ? implementationFor(target, "desktop-shell", "cargo")
    : null;
}

export function nativeAliases(target) {
  return {
    shell: implementationFor(target, "desktop-shell", "native"),
    agent_light: path.join(repoRoot, "modules/desktop-shell/native/lighting.rs"),
    layout: path.join(repoRoot, "modules/desktop-shell/native/layout.rs"),
    instance: path.join(repoRoot, "modules/desktop-shell/native/instance.rs"),
    locator: implementationFor(target, "runtime-locator", "native"),
    agent_host: implementationFor(target, "agent-runtimes", "native"),
    update_host: implementationFor(target, "updater", "native"),
    browser_host: implementationFor(target, "workspace-panels", "native"),
    terminal_host: implementationFor(target, "terminal", "native"),
    ...Object.fromEntries([
      "agent-runtimes", "conversations", "projects-navigation", "preferences",
      "settings", "workspace-panels", "terminal", "diagnostics", "updater", "shortcuts",
    ].map((name) => [
      name.replaceAll("-", "_"), path.join(repoRoot, "modules", name, "native", "mod.rs"),
    ])),
  };
}

export function selectedImplementationPaths(target) {
  const selected = [];
  for (const [moduleName, implementationName] of Object.entries(target.modules)) {
    const implementation = IMPLEMENTATIONS[moduleName]?.[implementationName];
    if (!implementation) continue;
    for (const relativePath of Object.values(implementation)) {
      selected.push(path.join(repoRoot, relativePath));
    }
  }
  return selected;
}
