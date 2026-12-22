// Only session metadata is authoritative. Message and tool statuses can also
// say "deleted" without indicating that the enclosing chat was removed.
function isHiddenSession(entry) {
  return Boolean(entry && (
    entry.archived === true || entry.isArchived === true || entry.archivedAt
    || entry.deleted === true || entry.isDeleted === true || entry.deletedAt
    || entry.status === "archived" || entry.status === "deleted"
  ));
}

module.exports = { isHiddenSession };
