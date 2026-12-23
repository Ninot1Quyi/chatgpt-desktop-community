// Vendor (runtime) registry — single source of truth for the sidebar history
// sources (Codex, Claude Code, Kimi Code), provider settings and search.
//
// To add a new history source:
//   1. add its store slices (`<id>Threads`, `<id>ThreadsLoading`,
//      `<id>ThreadsError`, `<id>ConfigDir`) plus a `load<Id>Threads` action
//      in store.js;
//   2. register the supported integration in providers.json and add its icon
//      below. Omit enabledByDefault to put it in the Add provider menu.
import React from "react";
import { cx } from "@app/lib/cx.js";
import { CodexMark, IconClaude, IconKimi } from "@app/components/icons.jsx";
import { RUNTIME_IDS, runtimeLabel } from "./state.js";

export { RUNTIME_IDS };

const metadata = {
  codex: {
    icon: (size = 14, className) => <CodexMark size={size} className={cx("text-(--fg-secondary)", className)} />,
  },
  claude: {
    icon: (size = 14, className) => <IconClaude size={size} className={cx("text-[#d97757]", className)} />,
    // store slices backing this source (see store.js)
    stateKeys: {
      threads: "claudeThreads",
      loading: "claudeThreadsLoading",
      error: "claudeThreadsError",
      configDir: "claudeConfigDir",
    },
    loaderName: "loadClaudeThreads",
  },
  kimi: {
    icon: (size = 14, className) => <IconKimi size={size} className={className} />,
    stateKeys: {
      threads: "kimiThreads",
      loading: "kimiThreadsLoading",
      error: "kimiThreadsError",
      configDir: "kimiConfigDir",
    },
    loaderName: "loadKimiThreads",
  },
};

export const RUNTIMES = RUNTIME_IDS.map((id) => ({ id, label: runtimeLabel(id), ...metadata[id] }));

// Sources with their own history store slices (everything except Codex).
export const EXTERNAL_RUNTIMES = RUNTIMES.filter((r) => r.stateKeys);

export const runtimeMeta = (id) => RUNTIMES.find((r) => r.id === id);
