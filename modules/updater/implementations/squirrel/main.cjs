function registerUpdates({ ipcMain, autoUpdater, send }) {
  autoUpdater.on("checking-for-update", () => send({ status: "checking", message: null }));
  autoUpdater.on("update-available", (info) => send({ status: "available", version: info.version }));
  autoUpdater.on("update-not-available", () => send({ status: "none" }));
  autoUpdater.on("download-progress", (p) => send({ status: "downloading", percent: Math.round(p.percent || 0) }));
  autoUpdater.on("update-downloaded", (info) => send({ status: "downloaded", version: info.version }));
  autoUpdater.on("error", (err) => send({ status: "error", message: String((err && err.message) || err) }));

  ipcMain.handle("update:check", async () => {
    try {
      await autoUpdater.checkForUpdates();
      return true;
    } catch (err) {
      return String((err && err.message) || err);
    }
  });
  ipcMain.handle("update:install", () => {
    autoUpdater.quitAndInstall();
    return true;
  });

  // Silent check shortly after launch, then periodically.
  setTimeout(() => autoUpdater.checkForUpdates().catch(() => {}), 5000);
  setInterval(() => autoUpdater.checkForUpdates().catch(() => {}), 6 * 60 * 60 * 1000);
}

module.exports = { manualDownload: false, registerUpdates };
