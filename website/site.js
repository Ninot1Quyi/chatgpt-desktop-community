const language = document.querySelector("#language");
const toggle = document.querySelector("#toggle");
const navigation = document.querySelector("#nav");
const defaultTitle = document.title;
const gallery = document.querySelector(".gallery-bar");
const screenError = document.querySelector(".screen-error");
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
const prepared = new Map();
let screenImage = document.querySelector("#screen");
let backdrop = document.querySelector(".backdrop");
let selection = 0;
const descriptions = {
  review: ["Codex 对话与右侧代码审查面板", "Codex chat with the code review panel"],
  chat: ["Claude Code 在对话中对比两次构建的耗时", "Claude Code comparing build times in a chat"],
  files: ["Kimi Code 对话与右侧 Markdown 文档预览", "Kimi Code chat with a Markdown file preview"],
  models: ["Antigravity 在渐变光影主题下列出移动导航回归测试清单", "Antigravity with a regression test checklist for mobile navigation"],
};

function sweepLight(theme) {
  const strips = [
    [document.querySelector(".light-rail i"), "-70%", .38],
    [document.querySelector(".light-bar i"), "-122%", .3],
  ];
  for (const [strip, travel, intensity] of strips) {
    if (!strip.animate) continue;
    for (const effect of strip.getAnimations()) effect.cancel();
    if (reducedMotion.matches) continue;
    const peak = (theme === "dark" ? .16 : intensity) * 1.65;
    strip.animate([
      { transform: `translateX(${travel})`, opacity: 0 },
      { offset: .42, opacity: peak },
      { transform: "translateX(0)", opacity: 0 },
    ], { duration: 640, easing: "cubic-bezier(.37, 0, .63, 1)" });
  }
}

function crossfade(previous, next, duration) {
  previous.setAttribute("aria-hidden", "true");
  previous.after(next);
  if (reducedMotion.matches || !next.animate) {
    previous.remove();
    return;
  }
  // Keep the previous layer opaque until its replacement fully covers it.
  const fade = next.animate([{ opacity: 0 }, { opacity: 1 }], {
    duration,
    easing: "cubic-bezier(.22, .68, .28, 1)",
  });
  fade.onfinish = fade.oncancel = () => previous.remove();
}

function prepare(path, priority) {
  if (!prepared.has(path)) {
    const image = new Image(1920, 1032);
    image.decoding = "async";
    image.fetchPriority = priority;
    image.src = path;
    prepared.set(path, image);
  }
  return prepared.get(path);
}

function warmNeighbors(view, lang, theme) {
  if (navigator.connection?.saveData) {
    prepared.clear();
    return;
  }
  const paths = new Set();
  for (const other of Object.keys(descriptions)) {
    const mode = other === view ? (theme === "light" ? "dark" : "light") : theme;
    paths.add(`./assets/${other}-${lang}-${mode}.webp`);
  }
  for (const path of prepared.keys()) {
    if (!paths.has(path)) prepared.delete(path);
  }
  for (const path of paths) {
    if (prepared.has(path)) continue;
    const image = prepare(path, "low");
    image.decode().catch(() => {
      if (prepared.get(path) === image) prepared.delete(path);
    });
  }
}

function positionIndicator(button) {
  const group = button.parentElement;
  group.style.setProperty("--indicator-x", `${button.offsetLeft}px`);
  group.style.setProperty("--indicator-width", `${button.offsetWidth}px`);
  group.classList.add("has-indicator");
}

if (window.ResizeObserver) {
  const resize = new ResizeObserver(() => {
    positionIndicator(gallery.querySelector("[data-theme][aria-pressed=true]"));
  });
  for (const button of gallery.querySelectorAll("[data-theme]")) resize.observe(button);
}

async function showScreen() {
  const request = ++selection;
  const { view, agent } = gallery.querySelector("[data-view][aria-pressed=true]").dataset;
  const theme = gallery.querySelector("[data-theme][aria-pressed=true]").dataset.theme;
  const lang = document.documentElement.lang === "en" ? "en" : "zh";
  const path = `./assets/${view}-${lang}-${theme}.webp`;
  const current = screenImage.getAttribute("src") === path;
  const next = current && (!screenImage.complete || screenImage.naturalWidth)
    ? screenImage : prepare(path, "high");
  screenError.hidden = true;
  try {
    await next.decode();
  } catch {
    if (request !== selection) return;
    prepared.delete(path);
    screenError.textContent = lang === "en"
      ? "Preview unavailable. Select again to retry."
      : "截图加载失败，请再次点击重试。";
    screenError.hidden = false;
    return;
  }
  if (request !== selection) return;
  prepared.delete(path);
  const changedAgent = agent !== backdrop.dataset.agentTheme;
  if (changedAgent) {
    const layer = backdrop.cloneNode(false);
    layer.dataset.agentTheme = agent;
    document.body.dataset.agentTheme = agent;
    crossfade(backdrop, layer, 340);
    backdrop = layer;
  }
  if (next !== screenImage) {
    screenImage.removeAttribute("id");
    next.id = "screen";
    next.alt = descriptions[view][lang === "en" ? 1 : 0];
    crossfade(screenImage, next, 240);
    screenImage = next;
    if (changedAgent) sweepLight(theme);
  }
  warmNeighbors(view, lang, theme);
}

gallery.addEventListener("click", (event) => {
  const choice = event.target.closest("button");
  if (!choice || (choice.getAttribute("aria-pressed") === "true" && screenError.hidden)) return;
  if (choice.parentElement.classList.contains("has-indicator")) positionIndicator(choice);
  for (const button of choice.parentElement.querySelectorAll("button")) {
    button.setAttribute("aria-pressed", String(choice === button));
  }
  showScreen();
});

function translateLabels(root, english) {
  for (const element of root.querySelectorAll("[data-en]")) {
    element.dataset.zh ??= element.textContent;
    element.textContent = english ? element.dataset.en : element.dataset.zh;
  }
}

function setLanguage(english) {
  document.documentElement.lang = english ? "en" : "zh-CN";
  document.title = english ? "ChatGPT Desktop Community · AI coding workspace" : defaultTitle;
  translateLabels(document, english);
  language.querySelector("span").textContent = english ? "中文" : "EN";
  language.setAttribute("aria-label", english ? "切换至简体中文" : "Switch to English");
  toggle.setAttribute("aria-label", english ? "Navigation menu" : "导航菜单");
  document.querySelector("#feedback").href = english ? "./feedback.html?lang=en" : "./feedback.html";
  renderAnnouncement();
  showScreen();
}

const newsList = document.querySelector(".news-list");
const headline = document.querySelector("#news-headline");
headline.dataset.zh = headline.textContent;
const initialRelease = newsList.querySelector("details[data-version]");
const releaseTemplate = document.querySelector("#release-news");
let recentRelease;
let releaseItem;

// Handwritten announcements stay available even when GitHub is unreachable.
// A newer release shares the download lookup, so the two version numbers agree.
function renderAnnouncement() {
  if (!recentRelease) return;
  const { tag, notice, displayVersion } = recentRelease;
  const english = document.documentElement.lang === "en";
  if (!releaseItem) {
    releaseItem = releaseTemplate.content.querySelector("details").cloneNode(true);
    translateLabels(releaseItem, english);
    initialRelease.open = false;
    initialRelease.before(releaseItem);
  }
  const title = english ? `${displayVersion} is now available` : `${displayVersion} 已发布`;
  headline.textContent = title;
  releaseItem.querySelector(".news-title").textContent = title;
  releaseItem.querySelector("a").href =
    "https://github.com/Ninot1Quyi/chatgpt-desktop-community/releases/tag/" + tag;
  const time = releaseItem.querySelector("time");
  time.hidden = !notice?.date;
  if (notice?.date) {
    time.dateTime = notice.date;
    time.textContent = notice.date.replaceAll("-", ".");
  }
  const highlights = notice?.[english ? "en" : "zh"] || [];
  const list = releaseItem.querySelector("ul");
  list.hidden = !highlights.length;
  list.replaceChildren(...highlights.map(text => {
    const item = document.createElement("li");
    item.textContent = text;
    return item;
  }));
}

document.querySelector(".news-link").addEventListener("click", () => {
  (releaseItem || initialRelease).open = true;
});

language.hidden = false;
language.addEventListener("click", () => {
  const english = document.documentElement.lang !== "en";
  const url = new URL(location.href);
  if (english) {
    url.searchParams.set("lang", "en");
  } else {
    url.searchParams.delete("lang");
  }
  history.replaceState(null, "", url);
  setLanguage(english);
});
if (new URLSearchParams(location.search).get("lang") === "en") setLanguage(true);
else showScreen();

// Download links also resolve the current release for visitors who leave a tab open.
let releaseRequest = 0;
async function showRelease() {
  const request = ++releaseRequest;
  let label = "";
  try {
    const response = await fetch("./api/release", { signal: AbortSignal.timeout(9000) });
    if (response.ok) {
      const release = await response.json();
      if (request !== releaseRequest) return;
      const { tag } = release;
      const match = /^(v\d+\.\d+\.\d+)(?:-beta\.([1-9]\d*))?$/.exec(tag);
      if (match) {
        const displayVersion = match[2] ? `${match[1]} Beta ${match[2]}` : tag;
        label = " · " + displayVersion;
        if (!newsList.querySelector(`[data-version="${tag}"]`)) {
          recentRelease = { ...release, displayVersion };
          renderAnnouncement();
        } else if (releaseItem) {
          releaseItem.remove();
          releaseItem = recentRelease = null;
          initialRelease.open = true;
          headline.textContent = document.documentElement.lang === "en" ? headline.dataset.en : headline.dataset.zh;
        }
      }
    }
  } catch {
    // The server can still redirect downloads if this optional label fails to load.
  }
  if (request === releaseRequest && label) {
    for (const element of document.querySelectorAll("[data-release]")) element.textContent = label;
  }
}

showRelease();
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) showRelease();
});

function showMenu(open) {
  toggle.setAttribute("aria-expanded", String(open));
  navigation.classList.toggle("open", open);
}

toggle.hidden = false;
toggle.addEventListener("click", () => showMenu(toggle.getAttribute("aria-expanded") !== "true"));
document.addEventListener("click", (event) => {
  if (!toggle.contains(event.target)) showMenu(false);
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && navigation.classList.contains("open")) {
    showMenu(false);
    toggle.focus();
  }
});
