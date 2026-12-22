// Full-screen settings window: left section nav + right content cards.
// Overlay replaces the whole app while open (not a modal); Esc or
// "Back to app" closes it.
import React, { useEffect, useState } from "react";
import { useStore, normalizePermission, planLabel } from "@app/store.js";
import * as api from "@app/api.js";
import { cx } from "@app/lib/cx.js";
import { SUPPORTED_LANGUAGES, normalizeLanguage, useT } from "@app/i18n.jsx";
import {
  codexRateLimitSections,
  codexRateLimitWindows,
  codexRemainingPercent,
  codexResetDate,
} from "@modules/agent-runtimes";
import { basename, isPathInside } from "@app/lib/time.js";
import { archivedHistory, historyRuntime } from "@modules/projects-navigation/state";
import { RuntimeFavoriteButton } from "@modules/projects-navigation";
import {
  COMMANDS,
  bindingFor,
  eventToAccel,
  isAccelerator,
} from "@modules/shortcuts";
import { Spinner } from "@app/components/ui.jsx";
import {
  IconArchive,
  IconChevronDown,
  IconChevronLeft,
  IconFolder,
  IconGear,
  IconNavPlugins,
  IconSearch,
  IconShield,
  IconSparkle,
  LucideIcon,
} from "@app/components/icons.jsx";
import { runtimeMeta } from "@modules/agent-runtimes";
import { SortableList } from "./SortableList.jsx";
import { Card, Row, Toggle, Dropdown, Segmented, lsGet, lsSet } from "./sections/shared.jsx";
import ProfileSection from "./sections/ProfileSection.jsx";
import AppearanceSection from "./sections/AppearanceSection.jsx";
import VoiceSection from "./sections/VoiceSection.jsx";
import ConfigurationSection from "./sections/ConfigurationSection.jsx";
import PersonalizationSection from "./sections/PersonalizationSection.jsx";
import PluginsSection from "./sections/PluginsSection.jsx";
import HooksSection from "./sections/HooksSection.jsx";
import ConnectionsSection from "./sections/ConnectionsSection.jsx";


const IconUser = (p) => <LucideIcon name="UserRound" {...p} />;
const IconPalette = (p) => <LucideIcon name="Palette" {...p} />;
const IconMic = (p) => <LucideIcon name="Mic" {...p} />;
const IconSliders = (p) => <LucideIcon name="SlidersHorizontal" {...p} />;
const IconKeyboard = (p) => <LucideIcon name="Keyboard" {...p} />;
const IconCard = (p) => <LucideIcon name="CreditCard" {...p} />;
const IconHook = (p) => <LucideIcon name="Webhook" {...p} />;
const IconPlug = (p) => <LucideIcon name="Plug" {...p} />;

// ---------------------------------------------------------------------------
// Section tree (left column).
// ---------------------------------------------------------------------------
const SECTIONS = [
  {
    header: "Personal",
    items: [
      { id: "general", label: "General", icon: IconGear },
      { id: "profile", label: "Profile", icon: IconUser },
      { id: "appearance", label: "Appearance", icon: IconPalette },
      { id: "voice", label: "Voice", icon: IconMic },
      { id: "configuration", label: "Configuration", icon: IconSliders },
      { id: "personalization", label: "Personalization", icon: IconSparkle },
      { id: "shortcuts", label: "Keyboard shortcuts", icon: IconKeyboard },
      { id: "usage", label: "Usage & billing", icon: IconCard },
      { id: "account", label: "Account", icon: IconShield },
    ],
  },
  {
    header: "Integrations",
    items: [
      { id: "plugins", label: "Plugins", icon: IconNavPlugins },
    ],
  },
  {
    header: "Coding",
    items: [
      { id: "hooks", label: "Hooks", icon: IconHook },
      { id: "connections", label: "Connections", icon: IconPlug },
    ],
  },
  {
    header: "Archived",
    items: [{ id: "archived", label: "Archived chats", icon: IconArchive }],
  },
];

// ---------------------------------------------------------------------------
// Settings window
// ---------------------------------------------------------------------------
export default function Settings() {
  const t = useT();
  const open = useStore((s) => s.ui.settingsOpen);
  const setUi = useStore((s) => s.setUi);
  const [section, setSection] = useState("general");
  const [query, setQuery] = useState("");

  useEffect(() => {
    if (open) {
      // Deep links (e.g. the Plugins page gear → Plugins section) win over the
      // default landing section.
      const wanted = useStore.getState().ui.settingsSection;
      setSection(wanted && SECTIONS.some((g) => g.items.some((it) => it.id === wanted)) ? wanted : "general");
      if (wanted) setUi({ settingsSection: null });
      setQuery("");
    }
  }, [open]);

  // Esc closes. Bubble phase on purpose: the keybinding-capture listener in
  // ShortcutsSection runs in the capture phase and stops propagation, so Esc
  // cancels a capture instead of closing the window.
  useEffect(() => {
    if (!open) return;
    const onKey = (e) => {
      if (e.key === "Escape" && !useStore.getState().pendingChatRemoval) setUi({ settingsOpen: false });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, setUi]);

  if (!open) return null;

  const close = () => setUi({ settingsOpen: false });
  const q = query.trim().toLowerCase();
  const groups = SECTIONS.map((g) => ({
    ...g,
    items: g.items.filter((it) =>
      !q
      || it.label.toLowerCase().includes(q)
      || t(it.label).toLowerCase().includes(q)),
  })).filter((g) => g.items.length > 0);
  const active = SECTIONS.flatMap((g) => g.items).find((it) => it.id === section);

  return (
    <div className="fade-in absolute inset-0 z-50 flex bg-(--surface)">
      {/* left nav column */}
      <div className="flex w-[14.375rem] shrink-0 flex-col border-r border-(--border-light) bg-(--surface-under)">
        <div className="app-drag h-[2.875rem] shrink-0" />
        <button
          className="mx-2 mb-1 flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-2 text-[0.8125rem] text-(--fg-secondary) hover:bg-(--surface-hover) hover:text-(--fg)"
          onClick={close}
        >
          <IconChevronLeft size={14} />
          {t("Back to app")}
        </button>
        <div className="shrink-0 px-3 pb-2">
          <div className="relative">
            <IconSearch size={12} className="absolute top-1/2 left-2.5 -translate-y-1/2 text-(--fg-faint)" />
            <input
              autoFocus
              className="h-7 w-full rounded-full border border-(--border-light) bg-(--surface) pr-3 pl-7 text-[0.75rem] outline-none placeholder:text-(--fg-faint) focus:border-(--accent)"
              placeholder={t("Search settings…")}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
        </div>
        <nav className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
          {groups.map((g) => (
            <div key={g.header}>
              <div className="px-2 pt-3 pb-1 text-[0.6875rem] font-medium text-(--fg-tertiary)">{t(g.header)}</div>
              {g.items.map((it) => (
                <button
                  key={it.id}
                  className={cx(
                    "flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[0.8125rem]",
                    section === it.id
                      ? "bg-(--surface-active) font-medium"
                      : "text-(--fg-secondary) hover:bg-(--surface-hover)"
                  )}
                  onClick={() => {
                    // Account links out to the web account page (reference behavior).
                    if (it.id === "account") {
                      api.openExternal("https://chatgpt.com/#settings");
                      return;
                    }
                    setSection(it.id);
                  }}
                >
                  <it.icon size={15} className="shrink-0 text-(--fg-tertiary)" />
                  <span className="min-w-0 flex-1">{t(it.label)}</span>
                  {it.id === "account" && <span className="shrink-0 text-(--fg-faint)">↗</span>}
                </button>
              ))}
            </div>
          ))}
          {groups.length === 0 && (
            <div className="px-2 pt-4 text-[0.75rem] text-(--fg-faint)">{t("No matching settings")}</div>
          )}
        </nav>
      </div>

      {/* right content */}
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="app-drag h-[2.875rem] shrink-0" />
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto max-w-[40rem] px-8 pt-2 pb-16">
            <h1 className="mb-5 text-[1.375rem] font-semibold">{active ? t(active.label) : ""}</h1>
            <SectionContent id={section} />
          </div>
        </div>
      </div>
    </div>
  );
}

function SectionContent({ id }) {
  switch (id) {
    case "general":
      return <GeneralSection />;
    case "profile":
      return <ProfileSection />;
    case "appearance":
      return <AppearanceSection />;
    case "voice":
      return <VoiceSection />;
    case "configuration":
      return <ConfigurationSection />;
    case "personalization":
      return <PersonalizationSection />;
    case "shortcuts":
      return <ShortcutsSection />;
    case "usage":
      return <UsageSection />;
    case "plugins":
      return <PluginsSection />;
    case "hooks":
      return <HooksSection />;
    case "connections":
      return <ConnectionsSection />;
    case "archived":
      return <ArchivedSection />;
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// General: permission presets + app prefs.
// ---------------------------------------------------------------------------
const PERMISSION_ROWS = [
  {
    id: "ask",
    title: "Default permissions",
    desc: "ChatGPT can read and edit files in its workspace, and asks for approval before running commands or accessing anything outside the workspace.",
  },
  {
    id: "approve",
    title: "Auto-review",
    desc: "ChatGPT automatically reviews requests for additional access and approves low-risk ones for you. Auto-review can make mistakes. Learn more about elevated risks.",
  },
  {
    id: "full",
    title: "Full access",
    desc: "ChatGPT gets unrestricted access to read, edit, and run commands without asking first. This significantly increases the risk of unintended changes or data loss.",
  },
];

function GeneralSection() {
  const permission = useStore((s) => normalizePermission(s.permission));
  const setPermission = useStore((s) => s.setPermission);
  const bottomOpen = useStore((s) => s.ui.bottomOpen);
  const language = useStore((s) => s.ui.language);
  const setUi = useStore((s) => s.setUi);

  return (
    <>
      <Card title="Permissions">
        {PERMISSION_ROWS.map((r) => (
          <Row key={r.id} title={r.title} desc={r.desc}>
            {/* radio-like: exactly one on; clicking selects that preset */}
            <Toggle on={permission === r.id} onChange={() => setPermission(r.id)} />
          </Row>
        ))}
      </Card>
      <Card title="General">
        <Row title="Language" desc="Language for the app UI">
          <Dropdown
            value={normalizeLanguage(language)}
            options={SUPPORTED_LANGUAGES}
            onChange={(value) => setUi({ language: value })}
          />
        </Row>
        <Row title="Bottom panel" desc="Show the terminal below the chat">
          <Toggle on={bottomOpen} onChange={(v) => setUi({ bottomOpen: v })} />
        </Row>
        <Row title="Default terminal location" desc="Choose where the terminal shortcut and environment actions open terminal tabs">
          <Segmented
            value={useStore((s) => s.ui.terminalLocation) || "bottom"}
            options={[
              ["bottom", "Bottom"],
              ["right", "Right"],
            ]}
            onChange={(v) => setUi({ terminalLocation: v })}
          />
        </Row>
        <Row title="Prevent sleep while running" desc="Keep your computer awake while ChatGPT is running a task">
          <PreventSleepToggle />
        </Row>
        <Row title="Speed" desc="Choose how quickly ChatGPT runs across chats, subagents, and compaction">
          <Dropdown
            value={useStore((s) => s.serviceTier) ? "fast" : "standard"}
            options={[
              { id: "standard", label: "Standard" },
              { id: "fast", label: "Fast" },
            ]}
            onChange={(v) => useStore.getState().setServiceTier(v === "fast" ? "priority" : null)}
          />
        </Row>
        <Row title="Suggested prompts" desc="Show suggested prompts in new chats">
          <Toggle
            on={useStore((s) => s.ui.suggestedPrompts !== false)}
            onChange={(v) => setUi({ suggestedPrompts: v })}
          />
        </Row>
      </Card>
      <RuntimeOrderCard />
      <DiagnosticsCard />
      <Card title="Updates">
        <UpdateRow />
      </Card>
    </>
  );
}

function DiagnosticsCard() {
  const t = useT();
  const [info, setInfo] = useState(null);
  const [openError, setOpenError] = useState("");

  useEffect(() => {
    let live = true;
    api.getDiagnosticsInfo()
      .then((value) => live && setInfo(value))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);

  const openLogs = async () => {
    setOpenError("");
    try {
      const error = await api.openDiagnosticsLogs();
      if (error) setOpenError(error);
    } catch (error) {
      setOpenError(error?.message || String(error));
    }
  };

  const buttonClass =
    "flex h-7 shrink-0 items-center rounded-full border border-(--border) px-3 text-sm hover:bg-(--surface-hover)";

  return (
    <Card title="Diagnostics">
      <Row
        title="Application logs"
        desc={openError || info?.logFile || "Startup and renderer errors are recorded automatically"}
      >
        <button className={buttonClass} onClick={openLogs}>
          {t("Open logs folder")}
        </button>
      </Row>
    </Card>
  );
}

// Drag-to-reorder card for sidebar vendor sections; the row data and visuals
// come from the runtime registry, the drag behavior from SortableList.
function RuntimeOrderCard() {
  const runtimeOrder = useStore((s) => s.runtimeOrder);
  const setRuntimeOrder = useStore((s) => s.setRuntimeOrder);
  const items = runtimeOrder.map((id) => {
    const meta = runtimeMeta(id);
    return { id, label: meta.label, icon: meta.icon(14), action: <RuntimeFavoriteButton runtime={id} /> };
  });
  return (
    <Card title="Sidebar">
      <Row title="Agent order and favorites" desc="Drag to set the order. Starred agents appear first and expand by default in the sidebar." />
      <SortableList items={items} onChange={setRuntimeOrder} />
    </Card>
  );
}

// App update row: version + check / download progress / restart-to-update.
// Status comes from the main process (electron-updater, packaged builds only).
function UpdateRow() {
  const t = useT();
  const version = useStore((s) => s.appInfo?.version);
  const st = useStore((s) => s.updateStatus);
  const status = st?.status || "idle";
  const desc =
    status === "dev" ? t("Updates are only available in packaged builds") :
    status === "disabled" ? t("Updates are disabled in this portable build") :
    status === "checking" ? t("Checking for updates…") :
    status === "available" ? t("Version {version} found, downloading…", { version: st.version }) :
    status === "downloading" ? t("Downloading update — {percent}%", { percent: st.percent ?? 0 }) :
    status === "downloaded" ? t("Version {version} is ready to install", { version: st.version }) :
    status === "none" ? t("You're up to date") :
    status === "error" ? t("Update check failed: {message}", { message: st.message || t("unknown error") }) :
    t("Current version {version}", { version: version || t("unknown") });
  const busy = status === "checking" || status === "available" || status === "downloading";
  const btnCls = "flex h-7 shrink-0 items-center rounded-full border border-(--border) px-3 text-sm hover:bg-(--surface-hover) disabled:opacity-50";
  return (
    <Row title="App updates" desc={desc}>
      {status === "downloaded" ? (
        <button className={btnCls} onClick={() => api.installUpdate()}>{t("Restart to update")}</button>
      ) : (
        <button
          className={btnCls}
          disabled={busy || status === "dev" || status === "disabled"}
          onClick={() => api.checkForUpdates()}
        >
          {t(busy ? "Working…" : "Check for updates")}
        </button>
      )}
    </Row>
  );
}

// Prevent-sleep toggle (powerSaveBlocker in the main process).
function PreventSleepToggle() {
  const [on, setOn] = useState(() => lsGet("settings.preventSleep", false));
  return (
    <Toggle
      on={on}
      onChange={(v) => {
        setOn(v);
        lsSet("settings.preventSleep", v);
        api.togglePreventSleep?.(v);
      }}
    />
  );
}

// ---------------------------------------------------------------------------
// Keyboard shortcuts (remappable, moved unchanged from the old dialog).
// ---------------------------------------------------------------------------
function ShortcutsSection() {
  const keybindings = useStore((s) => s.ui.keybindings);
  const setKeybinding = useStore((s) => s.setKeybinding);
  const [capturing, setCapturing] = useState(null);
  const [query, setQuery] = useState("");

  useEffect(() => {
    if (!capturing) return;
    const onKey = (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") {
        setCapturing(null);
        return;
      }
      const accel = eventToAccel(e);
      if (accel) {
        setKeybinding(capturing, accel);
        setCapturing(null);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [capturing]);

  const q = query.trim().toLowerCase();
  const rows = COMMANDS.filter(([, label, , desc]) => !q || label.toLowerCase().includes(q) || (desc || "").toLowerCase().includes(q));

  return (
    <>
      <div className="mb-4 flex items-center justify-between gap-3">
        <div className="flex h-8 flex-1 items-center gap-2 rounded-full border border-(--border-light) bg-(--input-bg) px-2.5">
          <IconSearch size={13} className="shrink-0 text-(--fg-faint)" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search keyboard shortcuts"
            spellCheck={false}
            className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-(--fg-faint)"
          />
        </div>
        <button
          className="flex h-7 shrink-0 items-center rounded-full border border-(--border) px-3 text-[0.8125rem] hover:bg-(--surface-hover)"
          onClick={() => {
            for (const [id] of COMMANDS) setKeybinding(id, null);
            useStore.getState().toast("Shortcuts reset to defaults");
          }}
        >
          Reset all to defaults
        </button>
      </div>
      <Card>
        {rows.map(([id, label, def, desc, extras]) => {
          const current = bindingFor(id, keybindings);
          const isCustom = !!keybindings[id] && isAccelerator(keybindings[id]);
          const chips = [...(current ? [current] : []), ...(extras || [])];
          return (
            <div key={id} className="flex items-center justify-between gap-4 px-4 py-2.5">
              <div className="min-w-0">
                <div className="text-[0.8125rem]">{label}</div>
                {desc && <div className="mt-0.5 text-[0.75rem] text-(--fg-tertiary)">{desc}</div>}
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {chips.length === 0 && !isCustom && <span className="text-[0.75rem] text-(--fg-faint)">Unassigned</span>}
                {chips.map((chip, ci) => (
                  <button
                    key={chip + ci}
                    className={cx(
                      "rounded-md border px-1.5 py-0.5 font-mono text-xs",
                      capturing === id && ci === 0
                        ? "border-(--accent) bg-(--accent-soft) text-(--accent)"
                        : "border-(--border) bg-(--surface-hover) text-(--fg-secondary)"
                    )}
                    title={ci === 0 ? (capturing === id ? "Press new keys (Esc to cancel)" : "Click to remap") : "Default binding"}
                    onClick={() => ci === 0 && setCapturing(capturing === id ? null : id)}
                  >
                    {capturing === id && ci === 0 ? "press keys…" : chip}
                  </button>
                ))}
                {isCustom && (
                  <button
                    className="rounded px-1 text-xs text-(--fg-faint) hover:text-(--danger)"
                    title="Reset to default"
                    onClick={() => setKeybinding(id, null)}
                  >
                    ↺
                  </button>
                )}
              </div>
            </div>
          );
        })}
        {rows.length === 0 && <div className="px-4 py-3 text-[0.75rem] text-(--fg-faint)">No matching shortcuts</div>}
      </Card>
      <div className="px-1 text-[0.6875rem] text-(--fg-faint)">
        Click a shortcut to remap it. Non-editable: Enter (send), Shift+Enter (new line), Ctrl+Shift+Space (hotkey window), Ctrl+Alt+N (quick chat).
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// Usage & billing — plan, credits, weekly limits, reset credits (reference
// layout, data from account/rateLimits/read).
// ---------------------------------------------------------------------------
function UsageSection() {
  const account = useStore((s) => s.account);
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [resetMsg, setResetMsg] = useState(null);
  const load = () => {
    setError(null);
    api
      .rpc("account/rateLimits/read", {})
      .then((r) => setData(r))
      .catch((e) => setError(e.message));
  };
  useEffect(() => { load(); }, []);

  const main = data?.rateLimits;
  const sections = codexRateLimitSections(data);
  const resetSummary = data?.rateLimitResetCredits;
  const resets = Array.isArray(resetSummary?.credits) ? resetSummary.credits : [];
  const resetCount = Number(resetSummary?.availableCount || 0);
  const credits = main?.credits;
  const individualLimit = main?.individualLimit;
  const plan = planLabel(main?.planType || account?.planType);
  const creditBalance = credits?.unlimited
    ? "Unlimited"
    : credits?.hasCredits
      ? credits.balance || "Available"
      : "Not available";

  const useReset = (id) => {
    setResetMsg(null);
    api
      .rpc("account/rateLimitResetCredit/consume", {
        creditId: id,
        idempotencyKey: globalThis.crypto.randomUUID(),
      })
      .then(() => { setResetMsg("Rate limits reset"); load(); })
      .catch((e) => setResetMsg(`Reset failed: ${e.message}`));
  };

  return (
    <div className="flex flex-col gap-3">
      {error && <div className="text-[0.8125rem] text-(--fg-tertiary)">Usage data is not available: {error}</div>}
      {!data && !error && (
        <div className="flex justify-center py-6 text-(--fg-tertiary)"><Spinner /></div>
      )}

      {data && (
        <>
          <Card title="Your plan">
            <Row title={plan ? `${plan} plan` : "Plan unavailable"}>
              <button className="rounded-full border border-(--border) px-3 py-1 text-xs hover:bg-(--surface-hover)" onClick={() => api.openExternal("https://chatgpt.com/pricing")}>
                View plans
              </button>
            </Row>
          </Card>

          {(credits || individualLimit || main?.spendControlReached) && (
            <Card title="Credits and spend control">
              {credits && (
                <Row
                  title="Credits balance"
                  desc={credits.unlimited
                    ? "The account reports unlimited credits."
                    : credits.hasCredits
                      ? "Current backend-reported credit balance."
                      : "No separate credit balance is available for this account."}
                >
                  <span className="text-[0.8125rem] text-(--fg-secondary)">{creditBalance}</span>
                </Row>
              )}
              {individualLimit && (
                <Row
                  title="Monthly usage limit"
                  desc={`Resets ${codexResetDate(individualLimit.resetsAt, true) || "on the next billing cycle"}`}
                >
                  <span className="text-[0.8125rem] text-(--fg-secondary)">
                    {individualLimit.used} / {individualLimit.limit} · {individualLimit.remainingPercent}% left
                  </span>
                </Row>
              )}
              {main?.spendControlReached && (
                <Row
                  title="Spend control reached"
                  desc="This account has reached its configured spending limit."
                />
              )}
            </Card>
          )}

          {sections.map((section) => {
            const windows = codexRateLimitWindows(section.snapshot);
            if (!windows.length) return null;
            return (
              <Card key={section.id} title={section.title}>
                {windows.map(({ id, label, window }) => (
                  <LimitRow
                    key={id}
                    label={label}
                    pctLeft={codexRemainingPercent(window)}
                    reset={codexResetDate(window.resetsAt, true)}
                  />
                ))}
                {section.snapshot.rateLimitReachedType && (
                  <Row
                    title="Limit reached"
                    desc={String(section.snapshot.rateLimitReachedType).replaceAll("_", " ")}
                  />
                )}
              </Card>
            );
          })}

          {resetSummary && (
            <Card title="Usage limit resets">
              <Row
                title="Available resets"
                desc={resets.length < resetCount
                  ? `${resets.length} of ${resetCount} reset details are currently available.`
                  : "Earned resets that can restore eligible usage windows."}
              >
                <span className="text-[0.8125rem] text-(--fg-secondary)">{resetCount}</span>
              </Row>
              {resets.map((credit) => (
                <Row
                  key={credit.id}
                  title={credit.title || "Full reset"}
                  desc={[
                    credit.description,
                    credit.expiresAt ? `Expires ${codexResetDate(credit.expiresAt, true)}` : "No expiry reported",
                  ].filter(Boolean).join(" · ")}
                >
                  {credit.status === "available" ? (
                    <button
                      className="rounded-full border border-(--border) px-3 py-1 text-xs hover:bg-(--surface-hover)"
                      onClick={() => useReset(credit.id)}
                    >
                      Use reset
                    </button>
                  ) : (
                    <span className="text-xs capitalize text-(--fg-tertiary)">{credit.status}</span>
                  )}
                </Row>
              ))}
              {resetMsg && <div className="px-4 pb-3 text-xs text-(--fg-tertiary)">{resetMsg}</div>}
            </Card>
          )}
        </>
      )}

      <Card title="Cancel plan">
        <Row
          title={
            <span>
              Your subscription is managed through ChatGPT.{" "}
              <button className="underline" onClick={() => api.openExternal("https://chatgpt.com/billing")}>Go to billing</button>
              {" "}to cancel your plan
            </span>
          }
        />
      </Card>
    </div>
  );
}

function LimitRow({ label, pctLeft, reset }) {
  const pct = Math.round(pctLeft);
  return (
    <div className="px-4 py-3">
      <div className="flex items-baseline justify-between">
        <span className="text-[0.8125rem]">{label}</span>
        <span className="text-xs text-(--fg-tertiary)">
          {reset && <>Resets {reset} · </>}{pct}% left
        </span>
      </div>
      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-(--surface-active)">
        <div
          className={cx("h-full rounded-full", pct <= 15 ? "bg-(--danger)" : pct <= 40 ? "bg-(--warning)" : "bg-(--success)")}
          style={{ width: `${Math.max(2, pct)}%` }}
        />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Archived chats
// ---------------------------------------------------------------------------
function ArchivedSection() {
  const gs = useStore((s) => s.gs);
  const language = useStore((s) => s.ui.language);
  const [threads, setThreads] = useState(null);
  const [query, setQuery] = useState("");
  const [project, setProject] = useState("all");

  const translate = useT();
  const visibility = useStore((s) => s.chatVisibility);
  const [revision, reload] = React.useReducer((value) => value + 1, 0);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    window.addEventListener("focus", reload);
    return () => window.removeEventListener("focus", reload);
  }, []);
  useEffect(() => {
    let live = true;
    archivedHistory(api, visibility).then(({ rows, failed }) => {
      if (!live) return;
      setFailed(failed);
      setThreads(rows.map((row) => ({
        id: row.id,
        title: row.name || (row.preview || "").split("\n")[0].trim() || translate("New chat"),
        provider: runtimeMeta(historyRuntime(row.id)).label,
        nativeArchive: row.nativeArchive,
        updatedAtMs: (row.updatedAt || 0) * 1000,
        cwd: row.cwd || "",
      })));
    });
    return () => { live = false; };
  }, [visibility, revision, translate]);

  const restore = async (thread) => {
    const state = useStore.getState();
    if (thread.nativeArchive) {
      try {
        await api.rpc("thread/unarchive", { threadId: thread.id });
      } catch (error) {
        state.toast(error.message, "error");
        return;
      }
      state.refreshHistory("codex");
      reload();
    }
    if (visibility[thread.id] === "archived") state.unarchiveThread(thread.id);
  };

  const projectName = (cwd) => {
    const local = gs["local-projects"] || {};
    // exact root, or nested under a project root
    for (const p of Object.values(local)) {
      for (const rp of p.rootPaths || []) {
        if (isPathInside(cwd, rp)) return p.name || basename(cwd);
      }
    }
    // codex worktrees map back to the project whose root basename matches
    const m = cwd.match(/[\\/]\.codex[\\/]worktrees[\\/](?:[^\\/]+[\\/])?([^\\/]+)$/);
    const leaf = m ? m[1] : null;
    if (leaf) {
      for (const p of Object.values(local)) {
        for (const rp of p.rootPaths || []) {
          const base = basename(rp);
          if (base && (leaf === base || leaf.startsWith(base))) return p.name || base;
        }
      }
      return leaf;
    }
    return basename(cwd) || translate("Other");
  };

  const q = query.trim().toLowerCase();
  const filtered = (threads || []).filter(
    (t) => (project === "all" || projectName(t.cwd) === project)
      && (!q || `${t.provider} ${t.title}`.toLowerCase().includes(q))
  );
  const projects = [...new Set((threads || []).map((t) => projectName(t.cwd)))];
  const groups = [...filtered.reduce((m, t) => {
    const name = projectName(t.cwd);
    if (!m.has(name)) m.set(name, []);
    m.get(name).push(t);
    return m;
  }, new Map()).entries()];

  const fmtDate = (ms) =>
    new Date(ms).toLocaleString(language, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });

  return (
    <>
      <div className="mb-3 flex h-8 items-center gap-2 rounded-full border border-(--border-light) bg-(--input-bg) px-2.5">
        <IconSearch size={13} className="shrink-0 text-(--fg-faint)" />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={translate("Search archived chats")}
          spellCheck={false}
          className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-(--fg-faint)"
        />
      </div>
      <div className="mb-4 flex items-center gap-2">
        <span className="relative flex h-7 items-center gap-1.5 rounded-full border border-(--border) pl-3 pr-2 text-[0.8125rem]">
          <IconFolder size={13} className="text-(--fg-tertiary)" />
          <select
            value={project}
            onChange={(e) => setProject(e.target.value)}
            className="appearance-none bg-transparent pr-4 text-[0.8125rem] outline-none"
          >
            <option value="all">{translate("All projects")}</option>
            {projects.map((p) => (
              <option key={p} value={p}>{p}</option>
            ))}
          </select>
          <IconChevronDown size={12} className="pointer-events-none absolute right-2 text-(--fg-tertiary)" />
        </span>
      </div>
      {failed && (
        <button className="mb-2 text-[0.8125rem] text-(--danger)" onClick={reload}>
          {translate("Some archives could not be loaded. Retry")}
        </button>
      )}
      {threads === null ? (
        <div className="flex justify-center py-6 text-(--fg-tertiary)"><Spinner /></div>
      ) : groups.length === 0 ? (
        !failed && <div className="px-1 text-[0.8125rem] text-(--fg-tertiary)">{translate("No archived chats")}</div>
      ) : (
        groups.map(([name, list]) => (
          <div key={name} className="mb-6">
            <div className="mb-2 flex items-center justify-between px-1">
              <span className="flex items-center gap-1.5 text-[0.8125rem] font-medium text-(--fg-secondary)">
                <IconFolder size={13} className="text-(--fg-tertiary)" />
                {name}
              </span>
                <span className="text-[0.75rem] text-(--fg-tertiary)">
                  {translate(list.length === 1 ? "{count} chat" : "{count} chats", { count: list.length })}
                </span>
            </div>
            <div className="divide-y divide-(--border-light) rounded-2xl border border-(--border-light) bg-(--surface-under)">
              {list.map((t) => (
                <div key={t.id} className="flex items-center justify-between gap-4 px-4 py-2.5">
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[0.8125rem]">{t.title}</div>
                    <div className="mt-0.5 text-[0.6875rem] text-(--fg-faint)">{t.provider} · {fmtDate(t.updatedAtMs)}</div>
                  </div>
                  <button
                    className="shrink-0 rounded-lg border border-(--border) px-2.5 py-1 text-[0.75rem] hover:bg-(--surface-hover)"
                    onClick={() => restore(t)}
                  >
                    {translate(t.nativeArchive ? "Restore in Codex" : "Unarchive")}
                  </button>
                  <button
                    className="shrink-0 text-[0.75rem] text-(--danger) hover:underline"
                    onClick={() => useStore.getState().requestChatRemoval(t)}
                  >
                    {translate("Remove from this app")}
                  </button>
                </div>
              ))}
            </div>
          </div>
        ))
      )}
    </>
  );
}
