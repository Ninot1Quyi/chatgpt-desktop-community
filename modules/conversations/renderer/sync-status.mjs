import { translate } from "@app/lib/i18n.mjs";

export function historyStatus(chat, language) {
  if (!chat || chat.activeTurnId) return null;
  const t = (key) => translate(language, key);
  if (chat.pendingReceipt) {
    const text = chat.pendingReceipt.kind
      ? "Previous sync unconfirmed. Check both chats to avoid importing messages twice."
      : "Previous send unconfirmed. Check the agent history and files before sending again.";
    return { text: t(text), operation: chat.pendingReceipt.operation };
  }
  if (!chat.syncError) return null;
  const owner = chat.writerBusy;
  let reason = t(chat.syncError);
  if (owner) {
    const name = owner.desktop ? t("Codex desktop") : "codex";
    reason = owner.pid
      ? t("{app} (PID {pid}) is using this chat. Close it there, then retry.")
        .replace("{app}", name).replace("{pid}", owner.pid)
      : t("Another Codex process is using this chat. Close it there, then retry.");
  }
  return { text: t("Sync paused") + " · " + reason, retry: !!chat.syncRetry };
}
