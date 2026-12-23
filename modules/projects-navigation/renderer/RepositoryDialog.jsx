import React from "react";
import { useStore } from "@app/store.js";
import { pickDirectory } from "@app/api.js";
import { useT } from "@app/i18n.jsx";
import { Dialog } from "@app/components/ui.jsx";
import { IconFolder, IconPlus } from "@app/components/icons.jsx";
import { rootKey } from "./sidebar-projects.mjs";

export default function RepositoryDialog({ project, onChoose, onClose }) {
  const t = useT();
  const add = async () => {
    const state = useStore.getState();
    try {
      const path = await pickDirectory(project.path);
      if (path && !state.linkRepository(project.id, path)) state.toast(t("Repository already linked"));
    } catch (error) {
      state.toast(error.message, "error");
    }
  };
  return (
    <Dialog open title={onChoose ? "Select repository" : "Manage repositories"} onClose={onClose}>
      <div className="mb-2 truncate text-[0.875rem] font-medium">{project.name}</div>
      <div className="max-h-[45vh] overflow-y-auto">
        {project.rootPaths.map((path) => {
          const link = project.links.find((entry) => rootKey(entry.to) === rootKey(path));
          const label = (
            <>
              <IconFolder size={15} className="shrink-0 text-(--fg-tertiary)" />
              <span className="min-w-0 flex-1 break-all">{path}</span>
            </>
          );
          const row = "flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-[0.8125rem]";
          return onChoose ? (
            <button type="button" key={path} className={row + " hover:bg-(--surface-hover)"}
              onClick={() => { onChoose(path); onClose(); }}>{label}</button>
          ) : (
            <div key={path} className={row}>
              {label}
              {link && (
                <button type="button" className="shrink-0 rounded-lg px-2 py-1 text-(--fg-secondary) hover:bg-(--surface-hover)"
                  onClick={() => useStore.getState().unlinkRepository(link)}>
                  {t("Unlink")}
                </button>
              )}
            </div>
          );
        })}
      </div>
      {!onChoose && (
        <button type="button" onClick={add}
          className="mt-2 flex w-full items-center gap-2 rounded-lg px-2 py-2 text-[0.8125rem] hover:bg-(--surface-hover)">
          <IconPlus size={15} />{t("Link repository…")}
        </button>
      )}
    </Dialog>
  );
}
