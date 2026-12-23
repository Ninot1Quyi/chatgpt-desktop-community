import React from "react";
import { useStore } from "@app/store.js";
import { useT } from "@app/i18n.jsx";
import { LucideIcon } from "@app/components/icons.jsx";
import { cx } from "@app/lib/cx.js";

export default function ProjectFavoriteButton({ project }) {
  const t = useT();
  const { favorite } = project;
  const toggle = useStore((s) => s.toggleFavoriteProject);
  const label = t(favorite ? "Remove {project} from favorites" : "Mark {project} as a favorite", {
    project: project.name,
  });
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={favorite}
      onClick={(event) => { event.stopPropagation(); toggle(project.id); }}
      className={cx(
        "flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded-md hover:bg-(--surface-active)",
        favorite ? "text-(--accent)" : "text-(--fg-tertiary) hover:text-(--fg)",
        !favorite && "hidden group-hover/proj:flex group-focus-within/proj:flex",
      )}
    >
      <LucideIcon name="Star" size={13} className={favorite ? "fill-current" : undefined} />
    </button>
  );
}
