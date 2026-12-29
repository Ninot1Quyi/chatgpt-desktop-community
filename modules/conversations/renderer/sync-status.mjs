import { translate } from "@app/lib/i18n.mjs";
import { runtimeLabel } from "@modules/agent-runtimes/state";

export function historyStatus(chat, language) {
  if (!chat || chat.activeTurnId) return null;
  const { syncing, lastSync, syncError, handoffTarget, handoffPhase, syncCount } = chat;
  const runtime = syncing || handoffTarget || lastSync?.runtime;
  if (!runtime) return null;
  const kind = syncing ? handoffPhase : lastSync?.kind;
  const count = syncing ? syncCount : lastSync?.count;
  const t = (key) => translate(language, key, { agent: runtimeLabel(runtime), count });
  let text;
  if (syncError) text = t("Sync paused") + " · " + t(syncError);
  else if (syncing && kind === "fork") text = t("Fork · Creating local history for {agent}…");
  else if (syncing && kind === "pull") text = t("Pull · Updating the existing {agent} chat…");
  else if (!lastSync) text = t("Checking local history for {agent}…");
  else if (!count) text = t("{agent} is up to date");
  else if (kind === "fork") text = t(count === 1 ? "Fork · Imported 1 turn into {agent}" : "Fork · Imported {count} turns into {agent}");
  else text = t(count === 1 ? "Pull · Added 1 turn to the existing {agent} chat" : "Pull · Added {count} turns to the existing {agent} chat");
  return { text, runtime, busy: !!(syncing || handoffTarget) && !syncError, error: !!syncError };
}
