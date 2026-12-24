const MINUTE = 60_000;

// Only a release selected by electron-updater can be installed. The renderer
// echoes the displayed version, never an installer path, URL or checksum.
function registerUpdates({ app, ipcMain, autoUpdater, send, status, busy }) {
  let lastCheck = Date.now();

  async function check() {
    const previous = status();
    if (previous.checking || ["downloading", "downloaded", "installing"].includes(previous.status)) return false;
    lastCheck = Date.now();
    send({ checking: true });
    try {
      const result = await autoUpdater.checkForUpdates();
      if (!result) throw new Error("Update service unavailable");
      const version = result.isUpdateAvailable ? result.updateInfo.version : null;
      send({ status: version ? "available" : "none", version, checking: false, checkFailed: false });
      return true;
    } catch {
      // A temporary network failure must not hide an already discovered release.
      send({ status: previous.version ? previous.status : "error", checking: false, checkFailed: true });
      return false;
    }
  }

  autoUpdater.on("download-progress", ({ percent }) => {
    if (status().status !== "downloading") return;
    const next = Math.max(0, Math.min(100, Math.round(percent || 0)));
    if (next !== status().percent) send({ percent: next });
  });
  // Checks and downloads also reject their promises. Installer launch failures
  // are reported only via the event, sometimes synchronously in quitAndInstall.
  autoUpdater.on("error", () => {
    if (status().status === "installing") send({ status: "failed" });
  });

  async function install(_event, version) {
    const current = status();
    if (!version || version !== current.version || current.checking
      || !["available", "downloaded", "failed"].includes(current.status)) return "retry";
    if (busy()) return "busy";
    try {
      if (current.status !== "downloaded") {
        send({ status: "downloading", percent: 0, checkFailed: false });
        // Resolves only after the installer is downloaded and verified.
        await autoUpdater.downloadUpdate();
        if (busy()) {
          send({ status: "downloaded" });
          return "busy";
        }
      }
      send({ status: "installing" });
      autoUpdater.quitAndInstall();
      return status().status === "failed" ? "failed" : "ok";
    } catch {
      send({ status: "failed" });
      return "failed";
    }
  }

  ipcMain.handle("update:check", check);
  ipcMain.handle("update:install", install);
  const startup = setTimeout(check, 5000);
  const periodic = setInterval(check, 5 * MINUTE);
  const onFocus = () => {
    if (Date.now() - lastCheck >= MINUTE) check();
  };
  app.on("browser-window-focus", onFocus);
  app.once("before-quit", () => {
    clearTimeout(startup);
    clearInterval(periodic);
    app.removeListener("browser-window-focus", onFocus);
  });
}

module.exports = { manualDownload: true, registerUpdates };
