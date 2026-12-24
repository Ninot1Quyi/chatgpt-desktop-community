const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { upgradeKimi } = require("./kimi-upgrade.cjs");

function firstExisting(candidates) {
  return candidates.find((candidate) => candidate && fs.existsSync(candidate)) || null;
}

function pathCandidates(env, name) {
  return (env.PATH || env.Path || "").split(";").filter(path.win32.isAbsolute)
    .map((dir) => path.win32.join(dir, name));
}

function resolveClaudeBinary(homePath, env = process.env) {
  return firstExisting([
    env.CLAUDE_CLI_PATH,
    path.join(
      env.APPDATA || path.join(homePath, "AppData", "Roaming"),
      "npm",
      "node_modules",
      "@anthropic-ai",
      "claude-code",
      "bin",
      "claude.exe",
    ),
    path.join(homePath, ".local", "bin", "claude.exe"),
    ...pathCandidates(env, "claude.exe"),
  ]);
}

function resolveAntigravityBinary(homePath, env = process.env, userDataPath) {
  return firstExisting([
    env.ANTIGRAVITY_CLI_PATH,
    path.join(env.LOCALAPPDATA || path.join(homePath, "AppData", "Local"), "agy", "bin", "agy.exe"),
    ...pathCandidates(env, "agy.exe"),
    userDataPath && path.join(userDataPath, "agent-runtimes", "antigravity", "agy.exe"),
  ]);
}

function resolveKimiBinary(homePath, env = process.env) {
  return firstExisting([
    env.KIMI_CLI_PATH,
    path.join(homePath, ".kimi-code", "bin", "kimi.exe"),
    ...pathCandidates(env, "kimi.exe"),
  ]);
}

function startLogin({ args, binary, runtime }) {
  const launcher = path.join(
    os.tmpdir(),
    `chatgpt-desktop-community-${runtime}-login.bat`,
  );
  fs.writeFileSync(
    launcher,
    `@echo off\r\n"${binary}" ${args.join(" ")}\r\necho.\r\npause\r\n`,
  );
  const child = spawn(
    "cmd.exe",
    ["/c", `start "ChatGPT Desktop Community - ${runtime} sign-in" "${launcher}"`],
    {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
      windowsVerbatimArguments: true,
    },
  );
  child.unref();
  return { started: true };
}

function startUpgrade({ runtime, binary }, options) {
  if (runtime === "kimi") return upgradeKimi(binary, options);
  if (runtime !== "claude") throw new Error("Unknown upgrade target");
  options?.progress({ step: "terminal" });
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "community-upgrade-"));
  const launcher = path.join(directory, "upgrade.cmd");
  // Keep the resolved executable out of the shell command line.
  fs.writeFileSync(launcher, `@echo off\r\nsetlocal DisableDelayedExpansion\r\n"%COMMUNITY_AGENT_EXE%" update\r\npause\r\ndel "%~f0"\r\n`);
  const system = path.join(process.env.SystemRoot, "System32", "cmd.exe");
  return new Promise((resolve, reject) => {
    const child = spawn(system, ["/d", "/c", 'start "Agent update" /wait cmd.exe /d /c upgrade.cmd'], {
      cwd: directory, env: { ...process.env, COMMUNITY_AGENT_EXE: binary },
      windowsHide: true, windowsVerbatimArguments: true, stdio: "ignore",
    });
    child.once("error", reject);
    child.once("spawn", resolve);
    child.once("close", () => fs.rmdir(directory, () => {}));
    child.unref();
  });
}

module.exports = {
  runtimeFiles: { claude: "claude.exe", kimi: "kimi.exe", antigravity: "agy.exe" },
  gravityRelease: { platform: "windows_amd64", archiveMember: null },
  codexPackageKey: "win32-x64",
  tarBinary: path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe"),
  startUpgrade,
  resolveAntigravityBinary,
  resolveClaudeBinary,
  resolveKimiBinary,
  startLogin,
};
