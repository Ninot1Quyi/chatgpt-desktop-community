const site = "https://lightsoftware.heyusun1.chatgpt.site";
const repository = "Ninot1Quyi/chatgpt-desktop-community";
const issuer = "https://token.actions.githubusercontent.com";
const encoder = new TextEncoder();
const uuid = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/;
const kinds = { bug: "使用异常", idea: "功能建议", other: "其他反馈" };
const invalid = () => json({ error: "invalid" }, 400);

const releases = "https://github.com/" + repository + "/releases";
const releaseTag = /^v\d+\.\d+\.\d+(?:-beta\.[1-9]\d*)?$/;
const downloads = {
  "/download/windows": v => `ChatGPT-Desktop-Community-Setup-${v}-win32-x64.exe`,
  "/download/windows-zip": v => `ChatGPT-Desktop-Community-${v}-win32-x64-portable.zip`,
  "/download/macos": v => `ChatGPT-Desktop-Community-${v}-darwin-universal.dmg`,
  "/download/macos-zip": v => `ChatGPT-Desktop-Community-${v}-darwin-universal.zip`,
};
let cachedRelease;

// Only quote short, plain release highlights. Download tables, automatic PR
// lists and unrecognized Markdown stay on the linked GitHub release page.
function announcement(release) {
  const date = release.published_at?.match?.(/^([0-9]{4}-[0-9]{2}-[0-9]{2})T/)?.[1];
  if (!date || Number.isNaN(Date.parse(release.published_at))) return;
  const note = { date, zh: [], en: [] };
  if (typeof release.body !== "string") return note;
  let section;
  for (const line of release.body.slice(0, 16000).split(/\r?\n/)) {
    if (line.startsWith("#")) {
      if (/^#{1,3}\s+(主要更新|新增|更新内容|更新说明|新功能|版本亮点)/.test(line)) section = note.zh;
      else if (/^#{1,3}\s+(what['’]s new|highlights|new features)\b/i.test(line)) section = note.en;
      else section = null;
    }
    if (!section || section.length >= 3 || !/^[-*] /.test(line)) continue;
    const text = line.slice(2).replace(/\*\*|`/g, "").trim();
    if (text && text.length <= 280 && !/[<>\[\]]|https?:\/\//i.test(text)) section.push(text);
  }
  return note;
}

function githubRequest(url, method = "GET") {
  return fetch(url, {
    method,
    headers: { "User-Agent": "Community-Site-Downloads" },
    redirect: "manual",
    signal: AbortSignal.timeout(3500),
  });
}

async function latestRelease() {
  if (cachedRelease?.expires > Date.now()) return cachedRelease;
  try {
    const response = await githubRequest("https://api.github.com/repos/" + repository + "/releases/latest");
    if (response.ok) {
      const release = await response.json();
      const tag = release.tag_name;
      if (release.draft || release.prerelease || !releaseTag.test(tag)) return null;
      const names = new Set(release.assets.filter(a => a.state === "uploaded" && a.size > 0).map(a => a.name));
      const complete = Object.values(downloads).every(name => names.has(name(tag.slice(1))));
      cachedRelease = { tag, names, notice: announcement(release), expires: Date.now() + (complete ? 180000 : 15000) };
      return cachedRelease;
    }
  } catch {
    // Public API requests can time out or hit a shared rate limit.
  }
  try {
    const response = await githubRequest(releases + "/latest", "HEAD");
    const location = response.headers.get("Location");
    const prefix = releases + "/tag/";
    const tag = location?.startsWith(prefix) && location.slice(prefix.length);
    if (response.status === 302 && releaseTag.test(tag)) {
      cachedRelease = { tag, expires: Date.now() + 60000 };
      return cachedRelease;
    }
  } catch {
    // Keep the public release page reachable if both lookups are unavailable.
  }
  return null;
}

async function download(path) {
  const release = await latestRelease();
  if (path === "/api/release") return json({ tag: release?.tag ?? null, notice: release?.notice });
  let location = releases + "/latest";
  if (release) {
    const name = downloads[path](release.tag.slice(1));
    const url = releases + "/download/" + release.tag + "/" + name;
    if (release.names?.has(name)) location = url;
    if (!release.names) {
      // With only a tag available, verify the exact package before redirecting.
      try {
        const asset = await githubRequest(url, "HEAD");
        if (asset.ok || asset.status === 302) location = url;
      } catch {
        // Leave the visitor on GitHub's latest release page.
      }
    }
  }
  return new Response(null, { status: 302, headers: { Location: location, "Cache-Control": "no-store" } });
}

function json(data, status = 200) {
  return Response.json(data, { status, headers: { "Cache-Control": "private, no-store" } });
}

async function digest(value) {
  const hash = await crypto.subtle.digest("SHA-256", encoder.encode(value));
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
}

function decode(value) {
  const raw = atob(value.replaceAll("-", "+").replaceAll("_", "/"));
  return Uint8Array.from(raw, c => c.charCodeAt(0));
}

// Only a run of the approved workflow on the repository's main branch may read or acknowledge reports.
async function isWorkflow(token, now) {
  if (!token || token.length > 12000) return false;
  const parts = token.split(".");
  if (parts.length !== 3) return false;
  try {
    const parse = part => JSON.parse(new TextDecoder().decode(decode(part)));
    const header = parse(parts[0]);
    const claim = parse(parts[1]);
    if (header.alg !== "RS256" || typeof header.kid !== "string" ||
        claim.iss !== issuer || claim.aud !== site + "/api/relay" ||
        claim.repository_id !== "1311756456" || claim.repository !== repository ||
        claim.workflow_ref !== repository + "/.github/workflows/site-feedback.yml@refs/heads/main" ||
        claim.ref !== "refs/heads/main" || !["schedule", "workflow_dispatch"].includes(claim.event_name) ||
        !Number.isFinite(claim.exp) || claim.exp <= now || !Number.isFinite(claim.iat) ||
        claim.iat > now + 30 || claim.iat < now - 600 || claim.nbf > now + 30) return false;
    const response = await fetch(issuer + "/.well-known/jwks", {
      headers: { "User-Agent": "Community-Site-Feedback" },
      redirect: "error",
    });
    if (!response.ok) return false;
    const jwk = (await response.json()).keys.find(key => key.kid === header.kid && key.kty === "RSA");
    if (!jwk) return false;
    const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    return await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, decode(parts[2]), encoder.encode(parts[0] + "." + parts[1]));
  } catch {
    return false;
  }
}

async function relay(db, action, data, now) {
  if (action === "/api/relay/ack") {
    if (!uuid.test(data.id) || !Number.isSafeInteger(data.number) || data.number < 1) return invalid();
    const row = await db.prepare(`UPDATE feedback SET issue = ?, title = NULL, body = NULL, lease = 0
      WHERE id = ? AND attempts > 0 AND (issue IS NULL OR issue = ?) RETURNING issue`)
      .bind(data.number, data.id, data.number).first();
    return row ? json({ acknowledged: true }) : invalid();
  }
  if (action !== "/api/relay/take") return invalid();
  const next = await db.prepare(`UPDATE feedback SET attempts = attempts + 1, lease = ?
    WHERE id = (SELECT id FROM feedback WHERE issue IS NULL AND body IS NOT NULL AND lease <= ? ORDER BY created LIMIT 1)
    RETURNING id, created, title, body, attempts`).bind(now + 600, now).first();
  return json({ report: next });
}

function status(row) {
  if (!row.issue && !row.ready) return json({ error: "uploading" }, 409);
  return row.issue ? json({ status: "created", number: row.issue }) : json({ status: "queued" }, 202);
}

async function imageFormat(file) {
  const b = new Uint8Array(await file.slice(0, 16).arrayBuffer());
  const starts = (...values) => values.every((v, index) => b[index] === v);
  const ascii = start => String.fromCharCode(...b.slice(start, start + 4));
  if (starts(137, 80, 78, 71, 13, 10, 26, 10) && ascii(12) === "IHDR") return "png";
  if (starts(255, 216, 255)) return "jpeg";
  if (ascii(0) === "RIFF" && ascii(8) === "WEBP" && ascii(12).startsWith("VP8")) return "webp";
  return null;
}

async function feedback(env, path, data, request, now, images) {
  const db = env.DB;
  if (typeof data.id !== "string" || !uuid.test(data.id)) return invalid();
  const lookup = db.prepare("SELECT issue, body IS NOT NULL AS ready FROM feedback WHERE id = ?").bind(data.id);
  const existing = await lookup.first();
  if (existing) return status(existing);
  if (path.endsWith("/status")) return json({ error: "unknown" }, 404);
  const { id, kind, platform, publish, homepage } = data;
  if (![data.title, data.description, data.version].every(v => typeof v === "string") ||
      typeof kind !== "string" || !Object.hasOwn(kinds, kind) ||
      !["Windows", "macOS", "unspecified"].includes(platform) || publish !== true || homepage) return invalid();
  const title = data.title.trim();
  const version = data.version.trim();
  const details = data.description.trim().replace(/\r\n?/g, "\n");
  if (title.length < 4 || title.length > 100 || (!images.length && details.length < 10) || details.length > 4000 ||
      version.length > 32 || /[\u0000-\u001f\u007f]/.test(title + version) ||
      /[\u0000-\u0008\u000b-\u001f\u007f]/.test(details)) return invalid();

  if (images.length > 3 || images.some(file => !file.size || file.size > 5 * 1024 * 1024)) {
    return json({ error: "size" }, 413);
  }
  const keys = [];
  for (const image of images) {
    const format = await imageFormat(image);
    if (!format || image.type !== "image/" + format) return json({ error: "format" }, 415);
    keys.push("screenshots/" + crypto.randomUUID() + "." + format);
  }
  // Render visitor text literally in GitHub. Do not generate mentions, embeds or commands.
  const literal = value => value.replace(/^/gm, "    ");
  const body = [
    "来自项目主页 · " + kinds[kind],
    "操作系统：" + (platform === "unspecified" ? "未指定" : platform),
    ...(version ? ["软件版本", literal(version)] : []),
    ...(details ? ["详细描述", literal(details)] : []),
    ...keys.map((key, i) => "![截图 " + (i + 1) + "](" + site + "/" + key + ")"),
  ].join("\n\n");
  const address = request.headers.get("CF-Connecting-IP");
  const client = await digest(Math.floor(now / 86400) + ":" + (address || "shared"));
  const inserted = await db.prepare(`INSERT INTO feedback (id, created, client, title, body)
    SELECT ?, ?, ?, ?, ?
    WHERE (SELECT COUNT(*) FROM feedback WHERE created > ?) < 50
      AND (SELECT COUNT(*) FROM feedback WHERE created > ? AND client = ?) < ?
    ON CONFLICT(id) DO NOTHING RETURNING issue, body IS NOT NULL AS ready`)
    .bind(id, now, client, title, images.length ? null : body, now - 3600, now - 600, client, address ? 3 : 15).first();
  let row = inserted || await lookup.first();
  if (!row) return json({ error: "rate_limited" }, 429);
  // The relay cannot claim a row until all of its attachments are durable.
  if (inserted && images.length) {
    try {
      for (let i = 0; i < images.length; i++) {
        await env.BUCKET.put(keys[i], images[i].stream(), { httpMetadata: { contentType: images[i].type } });
      }
    } catch {
      await db.prepare("DELETE FROM feedback WHERE id = ? AND body IS NULL AND issue IS NULL").bind(id).run();
      await env.BUCKET.delete(keys);
      return json({ error: "upload" }, 503);
    }
    row = await db.prepare("UPDATE feedback SET body = ? WHERE id = ? RETURNING issue, 1 AS ready").bind(body, id).first();
  }
  await db.prepare("DELETE FROM feedback WHERE created < ? AND issue IS NOT NULL").bind(now - 30*86400).run();
  return status(row);
}

async function readPayload(request, multipart) {
  const limit = 24576 + (multipart ? 15 * 1024 * 1024 : 0);
  if (Number(request.headers.get("Content-Length")) > limit) throw new RangeError();
  const reader = request.body?.getReader();
  if (!reader) return {};
  const chunks = [];
  let size = 0;
  while (true) {
    const chunk = await reader.read();
    if (chunk.done) break;
    size += chunk.value.length;
    if (size > limit) {
      await reader.cancel();
      throw new RangeError();
    }
    chunks.push(chunk.value);
  }
  const payload = new Response(new Blob(chunks), { headers: { "Content-Type": request.headers.get("Content-Type") } });
  if (!multipart) return { data: await payload.json(), images: [] };
  const form = await payload.formData();
  const report = form.get("report");
  if (typeof report !== "string" || report.length > 24576) throw new RangeError();
  return { data: JSON.parse(report), images: form.getAll("images") };
}

export async function handle(request, env, files) {
  const url = new URL(request.url);
  const path = url.pathname;
  if (path === "/api/release" || Object.hasOwn(downloads, path)) {
    if (!["GET", "HEAD"].includes(request.method)) return new Response(null, { status: 405 });
    return download(path);
  }
  if (!path.startsWith("/api/")) {
    if (!["GET", "HEAD"].includes(request.method)) return new Response(null, { status: 405 });
    const image = path.match(/^\/screenshots\/([a-f0-9-]{36})\.(png|jpeg|webp)$/);
    if (image && uuid.test(image[1])) {
      const object = await env.BUCKET.get(path.slice(1));
      if (!object) return new Response("Not found", { status: 404 });
      return new Response(request.method === "HEAD" ? null : object.body, { headers: {
        "Content-Type": "image/" + image[2],
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "public, max-age=3600",
        "Content-Security-Policy": "default-src 'none'; sandbox",
      } });
    }
    const file = files[path === "/" ? "/index.html" : path];
    if (!file) return new Response("Not found", { status: 404 });
    const [mime, bytes, tag] = file;
    const headers = {
      "Content-Type": mime,
      "Cache-Control": "public, max-age=0, must-revalidate",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "strict-origin-when-cross-origin",
      "Content-Security-Policy": "default-src 'self'; img-src 'self' blob:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; form-action 'self'",
      ETag: tag,
    };
    if (request.headers.get("If-None-Match") === tag) return new Response(null, { headers, status: 304 });
    return new Response(request.method === "HEAD" ? null : decode(bytes), { headers });
  }
  if (request.method !== "POST") return json({ error: "method" }, 405);
  const type = request.headers.get("Content-Type")?.split(";")[0].trim();
  const multipart = path === "/api/feedback" && type === "multipart/form-data";
  if (!multipart && type !== "application/json") return invalid();
  const now = Math.floor(Date.now() / 1000);
  const trusted = path.startsWith("/api/relay/");
  if (trusted) {
    if (!await isWorkflow(request.headers.get("X-Feedback-Identity"), now)) return json({ error: "denied" }, 403);
  } else {
    if (path !== "/api/feedback" && path !== "/api/feedback/status") return json({ error: "unknown" }, 404);
    if (request.headers.get("Origin") !== url.origin) return json({ error: "origin" }, 403);
  }
  let data, images;
  try {
    ({ data, images } = await readPayload(request, multipart));
  } catch (err) {
    if (err instanceof RangeError) return json({ error: "size" }, 413);
    return invalid();
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) return invalid();
  try {
    return trusted ? await relay(env.DB, path, data, now) : await feedback(env, path, data, request, now, images);
  } catch {
    return json({ error: "unavailable" }, 503);
  }
}
