const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");

function firstExisting(candidates) {
  return candidates.find((candidate) => candidate && fs.existsSync(candidate)) || null;
}

function executableCandidates(homePath, env, executable) {
  return [
    path.join(homePath, ".local", "bin", executable),
    path.join("/opt", "homebrew", "bin", executable),
    path.join("/usr", "local", "bin", executable),
    ...(env.PATH || "").split(":").filter(path.posix.isAbsolute).map((dir) => path.posix.join(dir, executable)),
  ];
}

function resolveClaudeBinary(homePath, env = process.env) {
  return firstExisting([env.CLAUDE_CLI_PATH, ...executableCandidates(homePath, env, "claude")]);
}

function resolveAntigravityBinary(homePath, env = process.env, userDataPath) {
  return firstExisting([
    env.ANTIGRAVITY_CLI_PATH,
    ...executableCandidates(homePath, env, "agy"),
    userDataPath && path.join(userDataPath, "agent-runtimes", "antigravity", "agy"),
  ]);
}

function resolveKimiBinary(homePath, env = process.env) {
  return firstExisting([
    env.KIMI_CLI_PATH,
    path.join(homePath, ".kimi-code", "bin", "kimi"),
    ...executableCandidates(homePath, env, "kimi"),
  ]);
}

function shellQuote(value) {
  return `'${String(value).replaceAll("'", "'\\''")}'`;
}

function startLogin({ args, binary, runtime }) {
  const launcher = path.join(
    os.tmpdir(),
    `chatgpt-desktop-community-${runtime}-login.command`,
  );
  const command = [binary, ...args].map(shellQuote).join(" ");
  fs.writeFileSync(
    launcher,
    [
      "#!/bin/zsh",
      command,
      "status=$?",
      "echo",
      "read -k 1 \"?Press any key to close...\"",
      "exit $status",
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
  fs.chmodSync(launcher, 0o755);
  const child = spawn("open", [launcher], {
    detached: true,
    stdio: "ignore",
  });
  child.unref();
  return { started: true };
}

function startUpgrade({ runtime, binary }, options) {
  options?.progress({ step: "terminal" });
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "community-upgrade-"));
  const launcher = path.join(directory, "upgrade.command");
  const command = runtime === "kimi" ? "upgrade" : "update";
  fs.writeFileSync(launcher, [
    "#!/bin/zsh",
    `${shellQuote(binary)} ${command}`,
    'read -k 1 "?Press any key to close..."',
    'rm -f -- "$0"',
    'rmdir -- "$0:h"',
  ].join("\n"), { mode: 0o700 });
  return new Promise((resolve, reject) => {
    const child = spawn("/usr/bin/open", [launcher], { stdio: "ignore" });
    child.once("error", reject);
    child.once("close", (code) => code === 0 ? resolve() : reject(new Error("Could not open Terminal")));
  });
}

module.exports = {
  runtimeFiles: { claude: "claude", kimi: "kimi", antigravity: "agy" },
  gravityRelease: { platform: process.arch === "arm64" ? "darwin_arm64" : "darwin_amd64", archiveMember: "antigravity" },
  codexPackageKey: `darwin-${process.arch}`,
  tarBinary: "/usr/bin/tar",
  startUpgrade,
  resolveAntigravityBinary,
  resolveClaudeBinary,
  resolveKimiBinary,
  startLogin,
};
