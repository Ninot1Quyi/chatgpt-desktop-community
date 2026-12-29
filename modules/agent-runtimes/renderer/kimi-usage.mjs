export function prettyValue(value) {
  if (!value) return null;
  const words = String(value)
    .replace(/^(LEVEL|REGION|TYPE|DOMAIN|METHOD|SCOPE|FEATURE|STATUS)_/, "")
    .toLowerCase()
    .split("_")
    .filter(Boolean);
  if (words.length === 1 && words[0] === "oauth") return "OAuth";
  return words.map((word) => word[0]?.toUpperCase() + word.slice(1)).join(" ");
}

export function remainingPercent(row) {
  const { limit, remaining } = row || {};
  if (!Number.isFinite(limit) || limit <= 0 || !Number.isFinite(remaining)) return null;
  return Math.max(0, Math.min(100, (remaining / limit) * 100));
}

export function formatReset(row) {
  if (row?.resetAt) {
    const date = new Date(row.resetAt);
    if (!Number.isNaN(date.getTime())) {
      return `${date.getMonth() + 1}/${date.getDate()} ${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
    }
  }
  const seconds = Number(row?.resetInSeconds || 0);
  if (seconds <= 0) return null;
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return [hours && `${hours}h`, minutes && `${minutes}m`].filter(Boolean).join(" ") || "<1m";
}

export function formatQuotaNumber(value) {
  return Number.isFinite(value) ? value.toLocaleString() : "—";
}

export function formatMoney(money) {
  if (!Number.isFinite(money?.cents)) return "—";
  const currency = money.currency || "CNY";
  try {
    return new Intl.NumberFormat(undefined, {
      style: "currency",
      currency,
      maximumFractionDigits: 2,
    }).format(Number(money.cents) / 100);
  } catch {
    return `${currency} ${(Number(money.cents) / 100).toFixed(2)}`;
  }
}

export function quotaDetails(value, prefix = "") {
  if (value == null) return [];
  if (Array.isArray(value)) {
    return value.flatMap((item, index) => quotaDetails(item, `${prefix}${prefix ? " · " : ""}${index + 1}`));
  }
  if (typeof value !== "object") return prefix ? [[prefix, String(value)]] : [];
  return Object.entries(value).flatMap(([key, item]) => {
    const label = prettyValue(key) || key;
    return quotaDetails(item, `${prefix}${prefix ? " · " : ""}${label}`);
  });
}

export function kimiDetails(account) {
  if (!account) return null;
  const { profile, usage } = account;
  const metadata = usage?.metadata;
  const wallet = usage?.boosterWallet;
  const balance = wallet?.balance;
  const money = (cents) => formatMoney({ cents, currency: balance?.currency });
  const details = quotaDetails(usage?.totalQuota);
  const extra = [];
  if (wallet) {
    if (balance?.remainingCents != null) extra.push(["Booster balance", money(balance.remainingCents)]);
    if (balance?.totalCents != null) extra.push(["Booster total", money(balance.totalCents)]);
    extra.push(
      ["Monthly used", formatMoney(wallet.monthlyUsed)],
      ["Monthly charge limit", wallet.monthlyChargeLimitEnabled ? formatMoney(wallet.monthlyChargeLimit) : "Disabled"],
      ["Top-up limit", formatMoney(wallet.topupLimit)],
      ["Auto-refill charge", formatMoney(wallet.autoRefillCharge)],
      ["Auto-refill threshold", formatMoney(wallet.autoRefillThreshold)],
      ["Top-up allowed", wallet.allowTopup == null ? "—" : wallet.allowTopup ? "Yes" : "No"],
    );
  }
  return {
    line: profile?.usernameSource === "service" ?
      [profile.membershipLevel, profile.region].map(prettyValue).filter(Boolean).join(" · ") : profile?.id,
    windows: [usage?.summary, ...(usage?.limits || [])].filter((row) => remainingPercent(row) != null).map((row) => ({
      label: row.label, remaining: remainingPercent(row), reset: formatReset(row),
    })),
    details, extra, status: prettyValue(wallet?.status),
    meta: [...new Set([metadata?.subType, metadata?.domain, metadata?.authenticationMethod, metadata?.authenticationScope]
      .map(prettyValue).filter(Boolean))].join(" · "),
  };
}
