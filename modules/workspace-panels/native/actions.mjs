import { pollWhileVisible } from "@app/lib/visibility.mjs";
import { bindingFor } from "@modules/shortcuts";
import {
  emptyPanelActionOrder, panelActionAvailable, PANEL_ACTION_COMMANDS, PLUS_MENU_ORDER,
} from "../renderer/panel-actions.mjs";

export function createPanelActions(rpc, post) {
  let context, stop, bindings, mode, runtime, thread;
  let hasGit = false;
  const item = (kind) => {
    const command = PANEL_ACTION_COMMANDS[kind];
    return { kind, hint: command && bindingFor(command, bindings) };
  };
  function actions() {
    return {
      empty: emptyPanelActionOrder({ mode, runtime, hasGit, hasActiveThread: !!thread }).map(item),
      menu: PLUS_MENU_ORDER.filter((kind) =>
        panelActionAvailable(kind, { runtime, hasGit, hasActiveThread: true })).map(item),
    };
  }
  return (state, patch) => {
    const open = state.ui.rightOpen && !state.ui.settingsOpen && state.ui.navView === "chats";
    const active = state.activeConversation()?.thread;
    const cwd = active?.cwd || state.cwd;
    const branch = active?.gitInfo?.branch;
    const key = open ? JSON.stringify([cwd, branch]) : null;
    if (key === context && bindings === state.ui.keybindings && mode === state.mode &&
      runtime === state.runtime && thread === state.activeThreadId) return;
    bindings = state.ui.keybindings;
    mode = state.mode;
    runtime = state.runtime;
    thread = state.activeThreadId;
    if (key !== context) {
      context = key;
      stop?.();
      stop = null;
      patch.suggested = [];
      hasGit = !!branch;
      if (open && cwd) {
        let live = true;
        rpc("fs/readDirectory", { path: cwd }).then((result) => {
          if (!live) return;
          const suggested = (result?.entries || [])
            .filter((e) => !e.isDirectory && e.fileName && !/^[.]|[\\/\0]/.test(e.fileName))
            .slice(0, 12)
            .map(({ fileName }) => ({ name: fileName, full: cwd.replace(/[\\/]+$/, "") + "/" + fileName }));
          post({ patch: { suggested } });
        }).catch(() => {});
        const cancel = !branch && pollWhileVisible(async () => {
          try {
            const value = await rpc("command/exec", {
              command: ["git", "rev-parse", "--abbrev-ref", "HEAD"], cwd, timeoutMs: 8000,
            });
            if (!live) return;
            const name = String(value?.stdout ?? value?.output ?? "").split("\n")[0].trim();
            const found = !value?.exitCode && !!name && name !== "HEAD";
            if (found !== hasGit) {
              hasGit = found;
              post({ patch: { panelActions: actions() } });
            }
          } catch {
            // Retain a successful probe through a temporary restart.
          }
        }, 10000);
        stop = () => { live = false; if (cancel) cancel(); };
      }
    }
    patch.panelActions = actions();
  };
}
