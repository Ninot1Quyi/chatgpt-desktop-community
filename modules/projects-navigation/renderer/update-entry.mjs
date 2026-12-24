const VISIBLE_UPDATE_STATUSES = new Set([
  "available",
  "downloading",
  "downloaded",
  "installing",
  "failed",
]);

export function shouldShowUpdateEntry(updateStatus) {
  return VISIBLE_UPDATE_STATUSES.has(updateStatus?.status);
}

export function updateLabels(status, providers, desktopLabel) {
  const labels = providers.map(({ label }) => label);
  if (status?.manualDownload && shouldShowUpdateEntry(status)) labels.unshift(desktopLabel);
  return labels;
}
