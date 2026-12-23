const fs = require("node:fs");
const path = require("node:path");
const { execFile, spawn } = require("node:child_process");
const crypto = require("node:crypto");
const { getKimiConfigDir } = require("./kimi-history.cjs");
const { runKimiAcp } = require("./kimi-acp.cjs");
const { fetchKimiAccount } = require("./kimi-account.cjs");
const { parseKimiOAuthProfile } = require("./kimi-profile.cjs");
const { parseKimiUsagePayload } = require("./kimi-usage.cjs");
const {
  createKimiWebProfileService,
  normalizeKimiWebProfile,
} = require("./kimi-web-profile.cjs");

const CLAUDE_MODELS = [
  { model: "sonnet", displayName: "Claude Sonnet", description: "Balanced Claude Code model" },
  { model: "opus", displayName: "Claude Opus", description: "Most capable Claude Code model" },
  { model: "haiku", displayName: "Claude Haiku", description: "Fast Claude Code model" },
  { model: "best", displayName: "Claude Best", description: "Best model available to this account" },
  { model: "default", displayName: "Claude Default", description: "Claude Code account default" },
  { model: "opusplan", displayName: "Claude Opus Plan", description: "Opus for planning, Sonnet for execution" },
];
const CLAUDE_EFFORTS = ["low", "medium", "high", "xhigh", "max"];

function modelRecord(runtime, model, extra = {}) {
  const efforts = extra.efforts || [];
  return {
    model,
    runtime,
    provider: runtime,
    displayName: extra.displayName || model,
    description: extra.description || "",
    supportedReasoningEfforts: efforts.map((reasoningEffort) => ({ reasoningEffort })),
    defaultReasoningEffort: extra.defaultEffort || null,
    serviceTiers: [],
  };
}

function requireHost(host) {
  if (
    !host ||
    typeof host.resolveClaudeBinary !== "function" ||
    typeof host.resolveKimiBinary !== "function" ||
    typeof host.startLogin !== "function"
  ) {
    throw new Error("Agent runtime host implementation is required");
  }
  return host;
}

function execFileUtf8(binary, args, options = {}) {
  return new Promise((resolve, reject) => {
    execFile(binary, args, {
      ...options,
      encoding: "utf8",
      windowsHide: true,
      maxBuffer: 4 * 1024 * 1024,
      env: {
        ...process.env,
        NO_COLOR: "1",
        FORCE_COLOR: "0",
        PYTHONUTF8: "1",
        PYTHONIOENCODING: "utf-8",
        ...(options.env || {}),
      },
    }, (error, stdout, stderr) => {
      if (error) {
        error.message = String(stderr || stdout || error.message).trim();
        reject(error);
      } else resolve({ stdout, stderr });
    });
  });
}

async function loadKimiModels(binary, env = process.env) {
  const { stdout } = await execFileUtf8(binary, ["provider", "list", "--json"], { env, timeout: 10000 });
  const catalog = JSON.parse(stdout);
  const providers = catalog.providers || {};
  return Object.entries(catalog.models || {})
    .filter(([, value]) => providers[value.provider]?.type === "kimi")
    .map(([alias, value]) => modelRecord("kimi", alias, {
      displayName: value.displayName || alias,
      efforts: value.supportEfforts || [],
      defaultEffort: value.defaultEffort || null,
    }));
}

// One process-wide entry for the active installation. No watcher or idle timer.
function createModelCache(load, now = Date.now) {
  let entry;
  async function stamp(file) {
    try {
      const stat = await fs.promises.stat(file);
      return [stat.mtimeMs, stat.ctimeMs, stat.size];
    } catch {
      return null;
    }
  }
  return async (binary, homePath, env, { model, refresh } = {}) => {
    const config = path.join(getKimiConfigDir(homePath, env), "config.toml");
    const key = JSON.stringify([binary, config, ...await Promise.all([stamp(binary), stamp(config)])]);
    if (entry?.key === key) {
      if (entry.pending) return entry.pending;
      if (!refresh && entry.until > now() && (!model || entry.models.some((item) => item.model === model))) {
        return entry.models;
      }
    }
    const next = { key, pending: load(binary, env) };
    entry = next;
    try {
      next.models = await next.pending;
      next.until = now() + (next.models.length ? 60000 : 0);
      return next.models;
    } catch (error) {
      if (entry === next) entry = null;
      throw error;
    } finally {
      next.pending = null;
    }
  };
}

const kimiModelsFor = createModelCache(loadKimiModels);

async function getRuntimeCatalog({
  homePath,
  env = process.env,
  host,
  runtime,
  providers = runtime ? [runtime] : ["claude", "kimi"],
  model,
  refresh,
} = {}) {
  const implementation = requireHost(host);
  const claudeBinary = providers.includes("claude") ? implementation.resolveClaudeBinary(homePath, env) : null;
  const kimiBinary = providers.includes("kimi") ? implementation.resolveKimiBinary(homePath, env) : null;
  let kimiModels = [];
  let kimiError = null;
  if (kimiBinary) {
    try {
      kimiModels = await kimiModelsFor(kimiBinary, homePath, env, { model, refresh });
    } catch (error) {
      kimiError = error.message;
    }
  }
  const catalog = {
    claude: {
      id: "claude",
      label: "Claude Code",
      available: !!claudeBinary,
      error: claudeBinary ? null : "Claude Code CLI was not found",
      models: CLAUDE_MODELS.map((entry) => modelRecord("claude", entry.model, {
        ...entry,
        efforts: CLAUDE_EFFORTS,
        defaultEffort: "high",
      })),
    },
    kimi: {
      id: "kimi",
      label: "Kimi Code",
      available: !!kimiBinary && kimiModels.length > 0,
      error: kimiError || (kimiBinary && kimiModels.length > 0
        ? null
        : kimiBinary ? "No Kimi models are configured" : "Kimi Code CLI was not found"),
      models: kimiModels,
    },
  };
  return Object.fromEntries(Object.entries(catalog).filter(([id]) => providers.includes(id)));
}

function validateRun(request, catalog) {
  const runtime = request?.runtime;
  if (runtime !== "claude" && runtime !== "kimi") throw new Error("Unsupported external runtime");
  const entry = catalog[runtime];
  if (!entry?.available) throw new Error(entry?.error || `${runtime} runtime is unavailable`);
  const selected = entry.models.find((model) => model.model === request.model);
  if (!selected) {
    throw new Error(`Model "${request.model}" does not belong to ${entry.label}`);
  }
  if (request.effort) {
    const efforts = selected.supportedReasoningEfforts || [];
    if (efforts.length && !efforts.some((effort) => effort.reasoningEffort === request.effort)) {
      throw new Error(`Effort "${request.effort}" is not available for model "${request.model}"`);
    }
  }
  if (request.sessionId) {
    const valid = runtime === "claude"
      ? /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(request.sessionId)
      : /^session_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(request.sessionId);
    if (!valid) throw new Error(`Invalid ${entry.label} session ID`);
  }
}

function spawnUtf8(binary, args, options = {}) {
  const child = spawn(binary, args, {
    cwd: options.cwd || undefined,
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"],
    env: {
      ...process.env,
      NO_COLOR: "1",
      FORCE_COLOR: "0",
      PYTHONUTF8: "1",
      PYTHONIOENCODING: "utf-8",
    },
  });
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  return child;
}

function waitForChild(child, { stdin = null } = {}) {
  return new Promise((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    const append = (current, chunk) => (current + chunk).slice(-4 * 1024 * 1024);
    child.stdout.on("data", (chunk) => { stdout = append(stdout, chunk); });
    child.stderr.on("data", (chunk) => { stderr = append(stderr, chunk); });
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error((stderr || stdout || `Runtime exited with code ${code}${signal ? ` (${signal})` : ""}`).trim()));
    });
    if (stdin != null) child.stdin.end(stdin, "utf8");
    else child.stdin.end();
  });
}

function claudePermissionArgs(permission, planMode) {
  const mode = planMode ? "plan" : permission === "full" ? "bypassPermissions" : permission === "approve" ? "acceptEdits" : "default";
  return ["--permission-mode", mode];
}

async function runExternalAgent(request, {
  homePath,
  env = process.env,
  host,
  onSpawn,
  onUpdate,
  onPermissionRequest,
} = {}) {
  const implementation = requireHost(host);
  const runtime = request.runtime;
  const catalog = await getRuntimeCatalog({ homePath, env, host: implementation, runtime, model: request.model });
  validateRun(request, catalog);
  const cwd = request.cwd && fs.existsSync(request.cwd) ? request.cwd : homePath;
  let sessionId = request.sessionId || null;
  let child;

  if (runtime === "claude") {
    const binary = implementation.resolveClaudeBinary(homePath, env);
    if (!sessionId) sessionId = crypto.randomUUID();
    const args = [
      "-p",
      "--output-format", "stream-json",
      "--verbose",
      "--model", request.model,
      "--effort", request.effort || "high",
      ...claudePermissionArgs(request.permission, request.planMode),
    ];
    if (request.sessionId) args.push("--resume", sessionId);
    else args.push("--session-id", sessionId);
    child = spawnUtf8(binary, args, { cwd });
    onSpawn?.(child);
    await waitForChild(child, { stdin: request.prompt });
  } else {
    const binary = implementation.resolveKimiBinary(homePath, env);
    const result = await runKimiAcp(request, {
      binary,
      cwd,
      env,
      onSpawn,
      onUpdate,
      onPermissionRequest,
    });
    sessionId = result.sessionId;
    if (!sessionId) throw new Error("Kimi Code completed but its session ID could not be identified");
  }
  return { runtime, sessionId };
}

// ---------------------------------------------------------------------------
// External vendor auth: status detection + login flow launch.
// Codex auth is owned by the app-server (account/read); these cover the two
// CLI-based vendors.
// ---------------------------------------------------------------------------

// Claude: `claude auth status` prints JSON ({ loggedIn, authMethod, ... }).
// Falls back to loggedIn:false when the CLI is missing or errors.
async function getClaudeAuth(homePath, env, host) {
  const binary = requireHost(host).resolveClaudeBinary(homePath, env);
  if (!binary) return { loggedIn: false, detail: "Claude Code CLI was not found" };
  try {
    const { stdout } = await execFileUtf8(binary, ["auth", "status"], { timeout: 15000 });
    const status = JSON.parse(stdout);
    return { loggedIn: !!status.loggedIn, detail: status.authMethod || null };
  } catch (error) {
    return { loggedIn: false, detail: error.message };
  }
}

// Kimi: the CLI stores OAuth credentials as JSON files under
// <config>/credentials (device-code login via `kimi login`).
function getKimiAuth(homePath, env) {
  try {
    const credDir = path.join(getKimiConfigDir(homePath, env), "credentials");
    const files = fs.readdirSync(credDir).filter((f) => f.endsWith(".json"));
    for (const file of files) {
      try {
        const credential = JSON.parse(fs.readFileSync(path.join(credDir, file), "utf8"));
        const accessToken = typeof credential?.access_token === "string"
          ? credential.access_token.trim()
          : "";
        const refreshToken = typeof credential?.refresh_token === "string"
          ? credential.refresh_token.trim()
          : "";
        // An expired access token is still a usable login when a refresh token
        // is present: Kimi Code owns refresh/rotation when the runtime starts.
        if (accessToken || refreshToken) {
          return { loggedIn: true, detail: "oauth_credentials" };
        }
      } catch {}
    }
    return { loggedIn: false, detail: "No saved Kimi credentials" };
  } catch {
    return { loggedIn: false, detail: "No saved Kimi credentials" };
  }
}

const kimiVersionCache = new Map();
async function getKimiAccount({
  homePath,
  env = process.env,
  forceRefresh = false,
  host,
  profileProvider = null,
} = {}) {
  const binary = requireHost(host).resolveKimiBinary(homePath, env);
  if (!binary) throw new Error("Kimi Code CLI was not found");
  let clientVersion = kimiVersionCache.get(binary);
  if (!clientVersion) {
    const { stdout } = await execFileUtf8(binary, ["--version"], { timeout: 5000 });
    clientVersion = String(stdout || "").trim().split(/\s+/).at(-1) || "unknown";
    kimiVersionCache.set(binary, clientVersion);
  }
  return fetchKimiAccount({
    clientVersion,
    configDir: getKimiConfigDir(homePath, env),
    env,
    forceRefresh,
    profileProvider,
  });
}

async function getExternalAuthStatus({
  homePath,
  env = process.env,
  host,
  providers = ["claude", "kimi"],
} = {}) {
  const [claude, kimi] = await Promise.all([
    providers.includes("claude") ? getClaudeAuth(homePath, env, host) : null,
    providers.includes("kimi") ? getKimiAuth(homePath, env) : null,
  ]);
  return { claude, kimi };
}

// Login flows are interactive; the selected host module owns how a real
// terminal window is launched.
const LOGIN_ARGS = { claude: ["auth", "login"], kimi: ["login"] };
function startExternalLogin(runtime, {
  homePath,
  env = process.env,
  host,
} = {}) {
  const args = LOGIN_ARGS[runtime];
  if (!args) throw new Error(`Unsupported runtime "${runtime}"`);
  const implementation = requireHost(host);
  const binary = runtime === "claude"
    ? implementation.resolveClaudeBinary(homePath, env)
    : implementation.resolveKimiBinary(homePath, env);
  if (!binary) throw new Error(`${runtime === "claude" ? "Claude Code" : "Kimi Code"} CLI was not found`);
  return implementation.startLogin({ args, binary, runtime });
}

module.exports = {
  ...require("./claude-history.cjs"),
  ...require("./kimi-history.cjs"),
  CLAUDE_MODELS,
  createModelCache,
  createKimiWebProfileService,
  getExternalAuthStatus,
  getKimiAccount,
  getKimiAuth,
  getRuntimeCatalog,
  loadKimiModels,
  normalizeKimiWebProfile,
  parseKimiOAuthProfile,
  parseKimiUsagePayload,
  runExternalAgent,
  startExternalLogin,
  validateRun,
};
