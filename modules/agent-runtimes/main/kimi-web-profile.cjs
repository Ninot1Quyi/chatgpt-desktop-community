const KIMI_WEB_ORIGIN = "https://www.kimi.com";
const MAX_AVATAR_BYTES = 2 * 1024 * 1024;
const ALLOWED_AVATAR_CONTENT_TYPES = new Set([
  "image/avif",
  "image/gif",
  "image/jpeg",
  "image/png",
  "image/webp",
]);

const PROFILE_EVALUATION_SCRIPT = `(() => {
  const safeMessage = (value) => String(value || "").slice(0, 240);
  const parseClaims = (token) => {
    try {
      const part = String(token || "").split(".")[1];
      if (!part) return {};
      const normalized = part.replace(/-/g, "+").replace(/_/g, "/");
      const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=");
      return JSON.parse(decodeURIComponent(Array.from(atob(padded))
        .map((char) => "%" + char.charCodeAt(0).toString(16).padStart(2, "0"))
        .join("")));
    } catch {
      return {};
    }
  };
  const requestProfile = async (accessToken) => {
    const claims = parseClaims(accessToken);
    return fetch("/api/user", {
      method: "GET",
      credentials: "include",
      headers: {
        Accept: "application/json",
        Authorization: "Bearer " + accessToken,
        "x-msh-platform": "web",
        ...(claims.user_id ? { "X-Traffic-Id": String(claims.user_id) } : {}),
      },
    });
  };
  const refreshAccessToken = async () => {
    const refreshToken = localStorage.getItem("refresh_token");
    if (!refreshToken) return null;
    const response = await fetch("/api/auth/token/refresh", {
      method: "GET",
      credentials: "include",
      headers: {
        Accept: "application/json",
        Authorization: "Bearer " + refreshToken,
        "x-msh-platform": "web",
      },
    });
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        localStorage.removeItem("access_token");
        localStorage.removeItem("refresh_token");
        localStorage.removeItem("msh_user_id");
      }
      return null;
    }
    const payload = await response.json();
    if (typeof payload.access_token === "string" && payload.access_token) {
      localStorage.setItem("access_token", payload.access_token);
    }
    if (typeof payload.refresh_token === "string" && payload.refresh_token) {
      localStorage.setItem("refresh_token", payload.refresh_token);
    }
    return typeof payload.access_token === "string" ? payload.access_token : null;
  };

  return (async () => {
    try {
      if (location.origin !== "${KIMI_WEB_ORIGIN}") {
        return { status: "not_connected" };
      }
      let accessToken = localStorage.getItem("access_token");
      if (!accessToken) {
        return { status: "not_connected" };
      }
      let response = await requestProfile(accessToken);
      if (response.status === 401) {
        accessToken = await refreshAccessToken();
        if (!accessToken) {
          return { status: "not_connected" };
        }
        response = await requestProfile(accessToken);
      }
      if (!response.ok) {
        return {
          status: "unavailable",
          error: "Kimi profile request failed with HTTP " + response.status,
        };
      }
      const raw = await response.json();
      return {
        status: "connected",
        profile: {
          id: raw && raw.id,
          nickname: raw && (raw.nickname || raw.name),
          avatarUrl: raw && (raw.avatar || raw.avatar_url),
          region: raw && raw.region,
          isAnonymous: Boolean(raw && raw.is_anonymous),
        },
      };
    } catch (error) {
      return {
        status: "unavailable",
        error: safeMessage(error && error.message ? error.message : error),
      };
    }
  })();
})()`;

function stringValue(value, maxLength) {
  const text = typeof value === "string"
    ? value.trim()
    : typeof value === "number"
      ? String(value)
      : "";
  return text.slice(0, maxLength);
}

function normalizeKimiWebProfile(raw) {
  if (!raw || typeof raw !== "object" || raw.isAnonymous === true) return null;
  const id = stringValue(raw.id, 200);
  const nickname = stringValue(raw.nickname, 200);
  const avatarUrl = stringValue(raw.avatarUrl, 2048);
  const region = stringValue(raw.region, 100);
  if (!id && !nickname) return null;
  return {
    avatarUrl,
    profile: {
      id,
      username: nickname || id || "Kimi account",
      usernameSource: nickname ? "service" : id ? "account_id" : "fallback",
      avatar: null,
      avatarSource: "unavailable",
      region: region || null,
      membershipLevel: null,
      businessId: null,
      availability: "service",
    },
  };
}

function isAllowedAvatarUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "https:") return false;
  const host = url.hostname.toLowerCase();
  return host === "kimi.com"
    || host.endsWith(".kimi.com")
    || host === "moonshot.cn"
    || host.endsWith(".moonshot.cn")
    || host === "moonshot.ai"
    || host.endsWith(".moonshot.ai");
}

async function fetchAvatarDataUrl(value, session) {
  if (!isAllowedAvatarUrl(value) || typeof session?.fetch !== "function") return null;
  try {
    const response = await session.fetch(value, {
      headers: { Accept: "image/*" },
    });
    const contentType = (response.headers.get("content-type") || "")
      .split(";")[0]
      .trim()
      .toLowerCase();
    if (!response.ok || !ALLOWED_AVATAR_CONTENT_TYPES.has(contentType)) return null;
    const contentLength = Number(response.headers.get("content-length") || 0);
    if (contentLength > MAX_AVATAR_BYTES) return null;
    const reader = response.body?.getReader?.();
    if (!reader) return null;
    const chunks = [];
    let total = 0;
    while (true) {
      const { done, value: chunk } = await reader.read();
      if (done) break;
      total += chunk.byteLength;
      if (total > MAX_AVATAR_BYTES) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(Buffer.from(chunk));
    }
    if (!total) return null;
    const bytes = Buffer.concat(chunks, total);
    return `data:${contentType};base64,${bytes.toString("base64")}`;
  } catch {
    return null;
  }
}

module.exports = {
  PROFILE_EVALUATION_SCRIPT,
  KIMI_WEB_ORIGIN,
  fetchAvatarDataUrl,
  isAllowedAvatarUrl,
  normalizeKimiWebProfile,
};
