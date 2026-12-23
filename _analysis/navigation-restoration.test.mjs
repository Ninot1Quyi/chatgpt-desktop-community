import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (relativePath) => fs.readFileSync(path.join(repoRoot, relativePath), "utf8");

test("sidebar and keyboard nav include Sites between Scheduled and Plugins", () => {
  const sidebar = read("modules/projects-navigation/renderer/Sidebar.jsx");
  const app = read("renderer/src/App.jsx");
  const store = read("renderer/src/store.js");
  assert.match(sidebar, /id: "sites", label: "Sites"/);
  assert.match(app, /\["chats", "pull-requests", "scheduled", "sites", "plugins"\]/);
  assert.match(store, /chats \| pull-requests \| scheduled \| sites \| plugins/);
});

test("Sites view uses the Sites plugin when available and can create a Sites chat", () => {
  const source = read("modules/projects-navigation/renderer/NavViews.jsx");
  assert.match(source, /case "sites": return <SitesView \/>/);
  assert.match(source, /function SitesView\(\)/);
  assert.match(source, /api\.rpc\("plugin\/list", \{\}\)/);
  assert.match(source, /kind: "site"/);
  assert.match(source, /Create a website that /);
});

test("project and thread drag persist only community layout and move preferences", () => {
  const sidebar = read("modules/projects-navigation/renderer/Sidebar.jsx");
  const state = read("modules/projects-navigation/renderer/state.js");
  assert.match(sidebar, /application\/x-chatgpt-desktop-sidebar/);
  assert.match(sidebar, /type: "project", projectId: project\.id/);
  assert.match(sidebar, /type: "thread", threadId: thread\.id/);
  assert.doesNotMatch(sidebar, /gsPatch/);
  assert.match(sidebar, /setProjectOrder\(order\)/);
  assert.match(sidebar, /setSidebarEdit\("moves"/);
  assert.match(state, /updateProjectLayout/);
});

test("sidebar retains Help while adding a pending-update-only entry", () => {
  const sidebar = read("modules/projects-navigation/renderer/Sidebar.jsx");
  const settings = read("modules/settings/renderer/Settings.jsx");
  const store = read("renderer/src/store.js");

  assert.match(sidebar, /IconHelpCircle/);
  assert.match(sidebar, /HELP_URL/);
  assert.match(sidebar, /title="Help"/);
  assert.match(sidebar, /label: "Codex usage remaining"/);
  assert.match(sidebar, /shouldShowUpdateEntry\(updateStatus\)/);
  assert.match(sidebar, /\{showUpdate && \(/);
  assert.match(sidebar, /\{t\("Updates"\)\}/);
  assert.match(sidebar, /installUpdate\(\)/);
  assert.match(store, /updateStatus: null/);
  assert.match(store, /set\(\{ updateStatus: s \}\)/);
  assert.match(settings, /const st = useStore\(\(s\) => s\.updateStatus\)/);
  assert.doesNotMatch(settings, /api\.getUpdateStatus\(\)/);
});

test("settings reserve the Windows menu bar without adding a second title bar", () => {
  const shell = "modules/desktop-shell/implementations/windows-frameless/";
  const renderer = read(shell + "renderer.jsx");
  const header = renderer.slice(renderer.indexOf("function WindowsHeader()"), renderer.indexOf("function WindowsPeekHeader()"));
  const settings = read("modules/settings/renderer/Settings.jsx");

  assert.match(read(shell + "styles.css"), /--window-header-height: var\(--height-toolbar\)/);
  assert.match(header, /app-drag .*h-\(--window-header-height\)/);
  assert.match(header, /!ui\.settingsOpen && [\s\S]*?<NavigationButtons \/>[\s\S]*?\)\}\s*<WinMenuBar \/>[\s\S]*?<WinWindowControls \/>/);
  assert.match(settings, /top-\[var\(--window-header-height,0rem\)\]/);
  assert.match(settings, /calc\(var\(--height-toolbar\)-var\(--window-header-height,0rem\)\)/);
  assert.doesNotMatch(settings, /<WinMenuBar|<WinWindowControls/);
});

test("settings link only to supported sections and the external account page", () => {
  const settings = read("modules/settings/renderer/Settings.jsx");
  const navigation = settings.slice(settings.indexOf("const SECTIONS ="), settings.indexOf("export default function Settings"));
  const ids = [...navigation.matchAll(/id: "([^"]+)"/g)].map((match) => match[1]);
  const sections = [...settings.matchAll(/case "([^"]+)":/g)].map((match) => match[1]);
  assert.deepEqual(sections, ids.filter((id) => id !== "account"));
  assert.ok(ids.includes("account"));
  assert.match(settings, /api\.openExternal\("https:\/\/chatgpt\.com\/#settings"\)/);
  assert.doesNotMatch(navigation, /id: "(experiments|pets|appshots|browser|computer|git|environments|worktrees)"/);
  assert.doesNotMatch(settings, /settings\.openDestination|thread\/delete/);
  const history = read("modules/settings/renderer/sections/HistorySection.jsx");
  assert.match(history, /thread\/unarchive/);
  assert.doesNotMatch(history, /thread\/delete/);
  assert.ok(ids.includes("archived") && ids.includes("removed-projects"));
  assert.doesNotMatch(read("modules/projects-navigation/renderer/Sidebar.jsx"), /Restore removed projects|canRestore/);
});

test("settings keep the connected controls without their inactive preferences", () => {
  const section = (name) => read("modules/settings/renderer/sections/" + name + "Section.jsx");
  assert.doesNotMatch(section("Configuration"), /ultraSlider|reasoningEfforts|runVersionCheck|--version/);
  assert.match(section("Configuration"), /config\/read/);
  assert.doesNotMatch(section("Appearance"), /uiFontSize|codeFontSize|diffMarkers/);
  assert.doesNotMatch(section("Voice"), /dictat|voice\.(dictionary|keepBarVisible|history)/i);
  assert.doesNotMatch(section("Personalization"), /memory[./]|personalization\.personality/);
  assert.doesNotMatch(section("Connections"), /connections\.keepAwake|SSH/);
  assert.match(section("Connections"), /remoteControl\/pairing\/start/);
  assert.doesNotMatch(section("Profile"), /Profile is private/);
});

test("navigation and composer omit unavailable actions but keep working paths", () => {
  const views = read("modules/projects-navigation/renderer/NavViews.jsx");
  const header = read("modules/desktop-shell/shared/parts.jsx");
  const composer = read("modules/conversations/renderer/Composer.jsx");
  const conversation = read("modules/conversations/renderer/Conversation.jsx");
  const messages = read("modules/conversations/renderer/items.jsx");
  assert.doesNotMatch(views, /No sites yet|Search sites|SCHEDULED_SUGGESTIONS/);
  assert.match(views, /automation\.toml/);
  assert.doesNotMatch(header, /Create scheduled task/);
  assert.doesNotMatch(composer, /isn't wired|aren't wired|composer:open-attach-menu|Show MCP server status/);
  assert.doesNotMatch(conversation, /Add scheduled task/);
  assert.match(conversation, /"git", "worktree", "add"/);
  assert.doesNotMatch(messages, /thread\/rollback/);
  assert.match(messages, /feedback\/upload/);
});

test("settings retain the Usage & billing page and credit controls", () => {
  const settings = read("modules/settings/renderer/Settings.jsx");
  assert.match(settings, /id: "usage", label: "Usage & billing"/);
  assert.match(settings, /case "usage":[\s\S]*?<UsageSection/);
  assert.match(settings, /function UsageSection\(\)/);
  assert.match(settings, /account\/rateLimitResetCredit\/consume/);
});
