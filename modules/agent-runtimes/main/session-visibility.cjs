// Only session metadata is authoritative. Message and tool statuses can also
// say "deleted" without indicating that the enclosing chat was removed.
function isHiddenSession(entry) {
  return Boolean(entry && (
    entry.archived === true || entry.isArchived === true || entry.archivedAt
    || entry.deleted === true || entry.isDeleted === true || entry.deletedAt
    || entry.status === "archived" || entry.status === "deleted"
  ));
}

function transcriptVersion(stat) {
  return [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(":");
}

// Head checks and linked sends never need to transfer the entire file over IPC.
function sessionResult(thread, turns, version, latestOnly) {
  if (latestOnly) {
    const count = Number.isSafeInteger(latestOnly) && latestOnly > 0 ? latestOnly : 1;
    return { thread, version, turnCount: turns.length, turns: turns.slice(-count) };
  }
  return { thread, version, turns };
}

module.exports = { isHiddenSession, transcriptVersion, sessionResult };
