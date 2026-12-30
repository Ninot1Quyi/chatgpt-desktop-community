import assert from "node:assert/strict";
import test from "node:test";
import { rust } from "./native-test.mjs";

const sidebar = rust("modules/projects-navigation/native/sidebar.rs");
const navigation = rust("modules/projects-navigation/native/navigation.mjs");
const sections = JSON.parse(rust("modules/settings/native/navigation.json"));
const settings = rust("modules/settings/native/mod.rs");

test("the sidebar and keyboard put Sites between Scheduled and Plugins", () => {
  const view = rust("modules/projects-navigation/native/mod.rs");
  assert.match(view, /\("scheduled", "Scheduled"[\s\S]*?\("sites", "Sites"[\s\S]*?\("plugins", "Plugins"/);
  assert.ok(rust("modules/shortcuts/native/mod.rs").includes('["chats", "pull-requests", "scheduled", "sites", "plugins"]'));
});

test("Sites can use the installed plugin or create a chat from a prefill", () => {
  assert.ok(navigation.includes('rpc("plugin/list", {})'));
  assert.ok(navigation.includes('kind: "site"'));
  assert.ok(navigation.includes('newChatWithPrefill("Create a website that'));
  assert.ok(navigation.includes('entry.installed ? skill : site'));
});

test("sidebar reordering and moves use community preferences, never global edits", () => {
  const actions = rust("modules/projects-navigation/native/actions.mjs");
  assert.ok(sidebar.includes(".on_drag(") && sidebar.includes('"reorderSidebar"'));
  assert.ok(sidebar.includes('"moveChat"'));
  assert.ok(actions.includes('state.setSidebarEdit("moves", id, target)'));
  assert.ok(actions.includes("state.setProjectOrder(order)"));
  assert.doesNotMatch(actions, /gsPatch/);
});

test("sidebar retains Help and shows the update indicator only for a pending update", () => {
  assert.ok(sidebar.includes('"help"'));
  assert.match(sidebar, /self\.available_updates\(\)[\s\S]*?when\(count > 0[\s\S]*?update-count/);
  assert.ok(sidebar.includes("updatesOpen"));
});

test("Windows settings keep a single native titlebar and menu", () => {
  const chrome = rust("modules/desktop-shell/implementations/windows-frameless/chrome.rs");
  assert.equal(chrome.split("self.top_bar(window, cx)").length, 2);
  assert.ok(chrome.includes('if !self.ui()["settingsOpen"].flag()'));
  assert.equal(settings.split("self.top_bar(win, cx)").length, 2);
  assert.match(rust("main/native/src/desktop.rs"), /else if settings \{\s*self.settings_view\(window, cx\)[\s\S]*?else \{\s*self.workspace_view/);
});

test("settings expose the supported sections and restore archived threads without deleting them", () => {
  assert.deepEqual(sections.map((row) => row[1]), [
    "general", "profile", "appearance", "voice", "configuration", "personalization",
    "shortcuts", "usage", "account", "plugins", "hooks", "connections", "archived", "removed-projects",
  ]);
  assert.ok(settings.includes("in SECTIONS"));
  const history = rust("modules/settings/native/history.mjs");
  assert.ok(history.includes("thread/unarchive"));
  assert.ok(!history.includes("thread/delete"));
});

test("Account uses the same local settings navigation as the other sections", () => {
  const desktop = rust("main/native/src/desktop.rs");
  const account = rust("modules/settings/native/account.rs");
  assert.doesNotMatch(desktop, /chatgpt\.com\/#settings/);
  assert.doesNotMatch(settings, /key == "account"/);
  assert.ok(rust("modules/settings/native/sections.rs").includes('"account" => return self.account_section(cx)'));
  const cli = rust("modules/settings/native/cli.rs");
  assert.ok(account.includes("self.cli_row(id, cx)"));
  assert.ok(cli.includes("self.cli_login_button(id, cx)"));
  assert.ok(cli.includes('command("connect", json!(id))'));
  assert.ok(cli.includes('command("install-cli", json!(id))'));
  assert.ok(cli.includes('command("ask-remove-cli", json!(id))'));
  assert.ok(account.includes('run("api", json!(["restartAppServer"]))'));
});

test("configuration and pairing use the app-server protocol", () => {
  assert.ok(settings.includes("config/read"));
  assert.ok(rust("modules/settings/native/settings.mjs").includes('rpc("remoteControl/pairing/start"'));
});

test("the native conversation retains scheduled tasks, git worktrees and feedback", () => {
  assert.ok(navigation.includes("automation.toml"));
  assert.ok(rust("modules/projects-navigation/native/actions.mjs").includes('["git", "worktree", "add"'));
  assert.ok(rust("modules/conversations/native/presentation.mjs").includes('api.rpc("feedback/upload"'));
});

test("settings include usage, billing and server-backed reset credits", () => {
  assert.equal(sections.find((row) => row[1] === "usage")[2], "Usage & billing");
  assert.ok(rust("modules/settings/native/sections.rs").includes("self.billing_section(cx)"));
  assert.ok(rust("modules/projects-navigation/native/usage.mjs").includes("account/rateLimitResetCredit/consume"));
});
