// Vendor (runtime) registry — single source of truth for the sidebar history
// sources, provider settings and search.
//
// To add a new history source:
//   1. implement its history bridge and a `load<Id>Threads` action in store.js
//   2. register the supported integration in providers.json and add its icon
//      below. Omit enabledByDefault to put it in the Add provider menu.
import React from "react";
import { cx } from "@app/lib/cx.js";
import { CodexMark, IconClaude, IconKimi } from "@app/components/icons.jsx";
import { RUNTIME_IDS, runtimeLabel } from "./state.js";

export { RUNTIME_IDS };

function AntigravityIcon({ size, className }) {
  const gradient = React.useId();
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" className={className} aria-hidden="true">
      <defs>
        <linearGradient id={gradient} x1="0" x2="1" y1="0.75" y2="0.25">
          <stop stopColor="#2493ee" />
          <stop offset=".37" stopColor="#386bf4" />
          <stop offset=".68" stopColor="#965ae9" />
          <stop offset="1" stopColor="#f05459" />
        </linearGradient>
      </defs>
      <path fill={"url(#" + gradient + ")"} d="M1 19C6 17 6 4 12 4s6 13 11 15c-6 2-8-9-11-9S7 21 1 19Z" />
    </svg>
  );
}

const metadata = {
  codex: {
    icon: (size = 14, className) => <CodexMark size={size} className={cx("text-(--fg-secondary)", className)} />,
  },
  claude: {
    icon: (size = 14, className) => <IconClaude size={size} className={cx("text-[#d97757]", className)} />,
  },
  kimi: {
    icon: (size = 14, className) => <IconKimi size={size} className={className} />,
  },
  antigravity: {
    icon: (size = 14, className) => <AntigravityIcon size={size} className={className} />,
  },
};

export const RUNTIMES = RUNTIME_IDS.map((id) => ({
  id, label: runtimeLabel(id), ...metadata[id],
  ...(id !== "codex" && {
    stateKeys: {
      threads: id + "Threads",
      loading: id + "ThreadsLoading",
      error: id + "ThreadsError",
      configDir: id + "ConfigDir",
    },
    loaderName: "load" + id[0].toUpperCase() + id.slice(1) + "Threads",
  }),
}));

// Sources with their own history store slices (everything except Codex).
export const EXTERNAL_RUNTIMES = RUNTIMES.filter((r) => r.stateKeys);

export const runtimeMeta = (id) => RUNTIMES.find((r) => r.id === id);
