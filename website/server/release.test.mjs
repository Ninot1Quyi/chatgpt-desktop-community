import assert from "node:assert/strict";
import { test } from "node:test";

const github = "https://github.com/Ninot1Quyi/chatgpt-desktop-community/releases";
const api = "https://api.github.com/repos/Ninot1Quyi/chatgpt-desktop-community/releases/latest";
const packages = {
  windows: "ChatGPT-Desktop-Community-Setup-1.12.3-win32-x64.exe",
  "windows-zip": "ChatGPT-Desktop-Community-1.12.3-win32-x64-portable.zip",
  macos: "ChatGPT-Desktop-Community-1.12.3-darwin-universal.dmg",
  "macos-zip": "ChatGPT-Desktop-Community-1.12.3-darwin-universal.zip",
};
const assets = Object.values(packages).map(name => ({ name, state: "uploaded", size: 1234 }));

async function setup(t, fetch) {
  t.mock.method(globalThis, "fetch", fetch);
  const { handle } = await import("./worker.mjs?" + encodeURIComponent(t.name));
  return (path, method = "GET") => handle(new Request("https://example.org" + path, { method }), {}, {});
}

test("all four downloads follow the Latest release after the three minute cache expires", async t => {
  let now = 0;
  t.mock.method(Date, "now", () => now);
  const release = { tag_name: "v1.12.3", assets };
  const get = await setup(t, async url => {
    assert.equal(url, api);
    return Response.json(release);
  });
  assert.deepEqual(await (await get("/api/release")).json(), { tag: "v1.12.3" });
  for (const [route, name] of Object.entries(packages)) {
    const response = await get("/download/" + route);
    assert.equal(response.status, 302);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.equal(response.headers.get("Location"), github + "/download/v1.12.3/" + name);
  }
  assert.equal(globalThis.fetch.mock.callCount(), 1);
  now = 180001;
  release.tag_name = "v2.0.0";
  release.assets = assets.map(asset => ({ ...asset, name: asset.name.replace("1.12.3", "2.0.0") }));
  const next = await get("/download/windows", "HEAD");
  assert.equal(next.headers.get("Location"), github + "/download/v2.0.0/" + packages.windows.replace("1.12.3", "2.0.0"));
});

test("a beta-labelled full Latest release keeps its exact tag and asset names", async t => {
  const tag = "v0.3.3-beta.1";
  const release = {
    tag_name: tag,
    assets: assets.map(asset => ({ ...asset, name: asset.name.replace("1.12.3", tag.slice(1)) })),
    prerelease: true,
  };
  const get = await setup(t, async () => Response.json(release));
  assert.equal((await get("/api/release")).status, 200);
  assert.equal((await get("/download/windows")).headers.get("Location"), github + "/latest");
  release.prerelease = false;
  assert.equal((await (await get("/api/release")).json()).tag, tag);
  for (const [route, name] of Object.entries(packages)) {
    const location = (await get("/download/" + route)).headers.get("Location");
    assert.equal(location, github + "/download/" + tag + "/" + name.replace("1.12.3", tag.slice(1)));
  }
});

test("missing packages, unfinished uploads, uninstallers and previews never become downloads", async t => {
  let now = 0;
  t.mock.method(Date, "now", () => now);
  const release = { tag_name: "v1.12.3", assets: [
    { ...assets[0], state: "new" },
    { ...assets[1], size: 0 },
    { ...assets[2], name: "Uninstall-" + packages.macos },
    { ...assets[3], name: packages["macos-zip"] + ".blockmap" },
  ] };
  const get = await setup(t, async () => Response.json(release));
  for (const route of Object.keys(packages)) {
    assert.equal((await get("/download/" + route)).headers.get("Location"), github + "/latest");
  }
  now = 15001;
  release.assets = assets;
  release.prerelease = true;
  assert.equal((await get("/download/windows")).headers.get("Location"), github + "/latest");
  release.prerelease = false;
  release.draft = true;
  assert.equal((await get("/download/macos")).headers.get("Location"), github + "/latest");
  assert.equal((await get("/download/windows", "POST")).status, 405);
  assert.equal((await get("/download/other")).status, 404);
});

test("when the public API is rate limited, verify the tagged asset before redirecting", async t => {
  const url = github + "/download/v1.12.3/" + packages.windows;
  const get = await setup(t, async (path, options) => {
    if (path === api) return new Response(null, { status: 403 });
    assert.equal(options.method, "HEAD");
    assert.equal(options.redirect, "manual");
    if (path === github + "/latest") return Response.redirect(github + "/tag/v1.12.3");
    return new Response(null, { status: path === url ? 302 : 404 });
  });
  assert.equal((await get("/download/windows")).headers.get("Location"), url);
  assert.equal((await get("/download/macos")).headers.get("Location"), github + "/latest");
});

test("if GitHub cannot be reached, send visitors to the release page", async t => {
  const get = await setup(t, async () => { throw Error("offline"); });
  assert.deepEqual(await (await get("/api/release")).json(), { tag: null });
  assert.equal((await get("/download/macos")).headers.get("Location"), github + "/latest");
});

test("release announcements reuse the cached download lookup and separate both languages", async t => {
  const release = {
    tag_name: "v1.12.3", assets,
    published_at: "2026-12-24T06:10:45Z",
    body: [
      "## 下载 / Downloads", "- [ZIP](https://example.org/zip)",
      "## 新增 Antigravity", "- 添加 **Antigravity**。", "- 使用 `agy` 登录。",
      "## What's new", "- Add **Antigravity**.", "- Sign in with `agy`.",
      "## What's Changed", "- Auto-generated pull request",
    ].join("\r\n"),
  };
  const get = await setup(t, async () => Response.json(release));
  await get("/download/windows");
  assert.deepEqual(await (await get("/api/release")).json(), {
    tag: release.tag_name,
    notice: {
      date: "2026-12-24",
      zh: ["添加 Antigravity。", "使用 agy 登录。"],
      en: ["Add Antigravity.", "Sign in with agy."],
    },
  });
  assert.equal(globalThis.fetch.mock.callCount(), 1);
});

test("announcements omit markup, long entries and excess bullets without affecting downloads", async t => {
  const release = {
    tag_name: "v1.12.3", assets, published_at: "2026-12-24T06:10:45Z",
    body: ["## Highlights", "- <b>markup</b>", "- https://example.org", "- " + "a".repeat(281),
      "- One", "- Two", "- Three", "- Four"].join("\n"),
  };
  const get = await setup(t, async () => Response.json(release));
  const response = await (await get("/api/release")).json();
  assert.deepEqual(response.notice, { date: "2026-12-24", zh: [], en: ["One", "Two", "Three"] });
  assert.equal((await get("/download/macos")).headers.get("Location"), github + "/download/v1.12.3/" + packages.macos);
});
