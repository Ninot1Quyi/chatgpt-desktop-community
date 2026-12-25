const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const test = require("node:test");
const { manualDownload, registerUpdates } = require("./main.cjs");

function fixture(t) {
  const app = new EventEmitter();
  const autoUpdater = new EventEmitter();
  const calls = [];
  const handlers = {};
  let state = { status: "idle", manualDownload };
  let active = false;
  autoUpdater.checkForUpdates = async () => {
    calls.push("check");
    return { isUpdateAvailable: true, updateInfo: { version: "1.1.0" } };
  };
  autoUpdater.downloadUpdate = async () => { calls.push("download"); };
  autoUpdater.quitAndInstall = () => calls.push("install");
  const status = () => state;
  registerUpdates({
    app, autoUpdater, status,
    busy: () => active,
    ipcMain: { handle(name, fn) { handlers[name] = fn; } },
    send(data) { state = { ...state, ...data }; },
  });
  t.after(() => app.emit("before-quit"));
  return {
    app, autoUpdater, calls, status,
    check: handlers["update:check"],
    install: (version = "1.1.0") => handlers["update:install"](null, version),
    busy(value) { active = value; },
  };
}

test("a beta label must never replace the exact update version during installation", async (t) => {
  const f = fixture(t);
  f.autoUpdater.checkForUpdates = async () => ({
    isUpdateAvailable: true,
    updateInfo: { version: "0.3.3-beta.1" },
  });
  await f.check();
  assert.equal(await f.install("v0.3.3 Beta 1"), "retry");
  assert.equal(await f.install("0.3.3-beta.1"), "ok");
  assert.deepEqual(f.calls, ["download", "install"]);
});

test("only the displayed release can download and trigger a single install", async (t) => {
  const f = fixture(t);
  assert.equal(manualDownload, true);
  assert.equal(await f.install(), "retry");
  const checking = f.check();
  assert.equal(await f.check(), false);
  await checking;
  assert.equal(f.status().status, "available");
  assert.equal(await f.install("2.0.0"), "retry");
  f.busy(true);
  assert.equal(await f.install(), "busy");
  assert.deepEqual(f.calls, ["check"]);
  f.busy(false);
  const gate = Promise.withResolvers();
  f.autoUpdater.downloadUpdate = () => gate.promise;
  const updating = f.install();
  f.autoUpdater.emit("download-progress", { percent: 37.6 });
  assert.equal(f.status().percent, 38);
  assert.equal(f.status().status, "downloading");
  assert.equal(await f.install(), "retry");
  assert.equal(await f.check(), false);
  assert.deepEqual(f.calls, ["check"]);
  gate.resolve();
  assert.equal(await updating, "ok");
  assert.equal(await f.install(), "retry");
  assert.deepEqual(f.calls, ["check", "install"]);
});

test("new activity during a download defers restart until an explicit second click", async (t) => {
  const f = fixture(t);
  await f.check();
  const download = f.install();
  f.busy(true);
  assert.equal(await download, "busy");
  assert.equal(f.status().status, "downloaded");
  f.busy(false);
  assert.equal(await f.check(), false);
  assert.deepEqual(f.calls, ["check", "download"]);
  assert.equal(await f.install(), "ok");
  assert.deepEqual(f.calls, ["check", "download", "install"]);
});

test("failed verification never starts the installer and launch errors can be retried", async (t) => {
  const f = fixture(t);
  await f.check();
  const download = f.autoUpdater.downloadUpdate;
  f.autoUpdater.downloadUpdate = async () => { throw new Error("checksum"); };
  assert.equal(await f.install(), "failed");
  assert.equal(f.status().status, "failed");
  assert.deepEqual(f.calls, ["check"]);
  f.autoUpdater.downloadUpdate = download;
  const launch = f.autoUpdater.quitAndInstall;
  f.autoUpdater.quitAndInstall = () => f.autoUpdater.emit("error", new Error("launch"));
  assert.equal(await f.install(), "failed");
  f.autoUpdater.quitAndInstall = launch;
  assert.equal(await f.install(), "ok");
});

test("checks preserve an offer when offline, and clear it when withdrawn", async (t) => {
  const f = fixture(t);
  await f.check();
  f.autoUpdater.checkForUpdates = async () => { throw new Error("offline"); };
  assert.equal(await f.check(), false);
  assert.equal(f.status().status, "available");
  assert.equal(f.status().checking, false);
  f.autoUpdater.checkForUpdates = async () => ({ isUpdateAvailable: false });
  await f.check();
  assert.equal(f.status().status, "none");
  assert.equal(f.status().version, null);
  assert.equal(await f.install(), "retry");
});

test("startup, foreground and periodic checks stop at quit", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setInterval", "setTimeout"] });
  const f = fixture(t);
  f.app.emit("browser-window-focus");
  assert.deepEqual(f.calls, []);
  t.mock.timers.tick(5000);
  await Promise.resolve();
  f.app.emit("browser-window-focus");
  assert.deepEqual(f.calls, ["check"]);
  t.mock.timers.tick(60000);
  f.app.emit("browser-window-focus");
  await Promise.resolve();
  t.mock.timers.tick(235000);
  await Promise.resolve();
  f.app.emit("before-quit");
  t.mock.timers.tick(300000);
  f.app.emit("browser-window-focus");
  assert.deepEqual(f.calls, ["check", "check", "check"]);
});
