import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

import runtimeRelease from "../modules/agent-runtimes/main/codex-release.cjs";

export const {
  CODEX_RELEASE_API,
  CODEX_RUNTIME_SPECS,
  codexReleaseManifestFromPayload,
  validateCodexReleaseManifest,
} = runtimeRelease;

function requestHeaders(env) {
  const token = typeof env.GITHUB_TOKEN === "string" ? env.GITHUB_TOKEN.trim() : "";
  return {
    Accept: "application/vnd.github+json",
    "User-Agent": "ChatGPT-Desktop-Community-runtime-packager",
    "X-GitHub-Api-Version": "2022-11-28",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

function retryableStatus(status) {
  return status === 408 || status === 429 || status >= 500;
}

async function fetchReleasePayload({
  env,
  fetchImpl,
  retries,
  sleepImpl,
}) {
  let lastError = null;
  for (let attempt = 0; attempt < retries; attempt += 1) {
    try {
      const response = await fetchImpl(CODEX_RELEASE_API, {
        headers: requestHeaders(env),
        signal: AbortSignal.timeout(30000),
      });
      if (!response.ok) {
        const body = (await response.text()).trim().slice(0, 300);
        const error = new Error(
          `Latest Codex release request failed with HTTP ${response.status}${body ? `: ${body}` : ""}`,
        );
        if (!retryableStatus(response.status)) {
          error.retryable = false;
          throw error;
        }
        lastError = error;
      } else {
        return await response.json();
      }
    } catch (error) {
      if (error?.retryable === false) throw error;
      lastError = error;
    }
    if (attempt + 1 < retries) {
      await sleepImpl(500 * (2 ** attempt));
    }
  }
  throw lastError || new Error("Latest Codex release request failed");
}

async function curlReleasePayload() {
  // The public fallback deliberately omits GITHUB_TOKEN so a curl failure
  // cannot expose the token through a process command line or error object.
  const headers = requestHeaders({});
  const args = [
    "--silent",
    "--show-error",
    "--fail",
    "--location",
    "--retry",
    "5",
    "--retry-delay",
    "2",
    "--retry-all-errors",
    "--connect-timeout",
    "20",
    "--max-time",
    "90",
  ];
  for (const [name, value] of Object.entries(headers)) {
    args.push("--header", `${name}: ${value}`);
  }
  args.push(CODEX_RELEASE_API);
  const executable = process.platform === "win32" ? "curl.exe" : "curl";
  const { stdout } = await execFileAsync(executable, args, {
    encoding: "utf8",
    maxBuffer: 10 * 1024 * 1024,
    windowsHide: true,
  });
  return JSON.parse(stdout);
}

export async function resolveLatestCodexRelease(options = {}) {
  const env = options.env || process.env;
  const fetchProvided = Object.hasOwn(options, "fetchImpl");
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const retries = options.retries || 3;
  const sleepImpl = options.sleepImpl
    || ((milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)));
  let payload;
  try {
    payload = await fetchReleasePayload({
      env,
      fetchImpl,
      retries,
      sleepImpl,
    });
  } catch (fetchError) {
    if (fetchProvided) throw fetchError;
    try {
      payload = await curlReleasePayload();
    } catch (curlError) {
      throw new AggregateError(
        [fetchError, curlError],
        "Unable to resolve the latest stable Codex CLI release",
      );
    }
  }
  return codexReleaseManifestFromPayload(payload);
}

export async function readCodexReleaseManifest(filePath) {
  const manifest = JSON.parse(await readFile(filePath, "utf8"));
  return validateCodexReleaseManifest(manifest);
}

export async function writeCodexReleaseManifest(filePath, manifest) {
  const validated = validateCodexReleaseManifest(manifest);
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, `${JSON.stringify(validated, null, 2)}\n`, "utf8");
}
