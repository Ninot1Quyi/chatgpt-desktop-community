import React from "react";
import { useStore } from "@app/store.js";
import { useT } from "@app/i18n.jsx";
import { LucideIcon } from "@app/components/icons.jsx";
import { cx } from "@app/lib/cx.js";
import { runtimeMeta } from "@modules/agent-runtimes";

export default function RuntimeFavoriteButton({ runtime, compact = false }) {
  const t = useT();
  const favorite = useStore((s) => s.favoriteRuntimeIds.includes(runtime));
  const toggle = useStore((s) => s.toggleFavoriteRuntime);
  const label = t(favorite ? "Remove {provider} from favorites" : "Mark {provider} as a favorite", {
    provider: runtimeMeta(runtime).label,
  });
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={favorite}
      onClick={() => toggle(runtime)}
      className={cx(
        "flex shrink-0 cursor-pointer items-center justify-center rounded-md hover:bg-(--surface-active)",
        compact ? "h-5 w-5" : "ml-auto h-7 w-7",
        favorite ? "text-(--accent)" : "text-(--fg-tertiary) hover:text-(--fg)",
        compact && !favorite && "opacity-0 transition-opacity group-hover/runtime:opacity-100 focus-visible:opacity-100",
      )}
    >
      <LucideIcon name="Star" size={compact ? 13 : 15} className={favorite ? "fill-current" : undefined} />
    </button>
  );
}
