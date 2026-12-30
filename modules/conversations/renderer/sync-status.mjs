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
  if (!chat.syncError || !chat.handoffTarget) return null;
  return { text: t("Sync paused") + " · " + t(chat.syncError) };
}
