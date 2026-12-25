// Keep the original SemVer for update requests and comparisons.
export function desktopVersion(version) {
  const match = /^v?(\d+\.\d+\.\d+)-beta\.(\d+)$/.exec(version);
  return match ? `v${match[1]} Beta ${match[2]}` : version;
}
