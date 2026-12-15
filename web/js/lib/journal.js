/** Pure helpers for the lead's journal. */

export const ENTRY_KIND_LABELS = {
  message: "You",
  reply: "Lead",
  action: "Did",
  event: "Happened",
  note: "Note",
};

export const ENTRY_KINDS = Object.keys(ENTRY_KIND_LABELS);

export function entryKindLabel(kind) {
  return ENTRY_KIND_LABELS[kind] || "Entry";
}

function startOfDay(ms) {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** "Today", "Yesterday", or a short date, for the day an entry was written. */
export function dayLabel(ms, now = Date.now()) {
  const day = startOfDay(ms);
  const today = startOfDay(now);
  if (day === today) return "Today";
  if (today - day <= 86_400_000 + 3_600_000 && today > day) return "Yesterday";
  return new Date(ms).toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: new Date(ms).getFullYear() === new Date(now).getFullYear() ? undefined : "numeric",
  });
}

/**
 * Split entries for the Journal view: pinned first (newest first), then the rest grouped by
 * day, newest day and newest entry first. `kind` filters to one kind; `text` matches
 * case-insensitively.
 * @param {Iterable<object>} entries
 * @param {{ kind?: string, text?: string, now?: number }} opts
 */
export function journalView(entries, { kind = "", text = "", now = Date.now() } = {}) {
  const needle = String(text || "").trim().toLowerCase();
  const list = [...(entries || [])]
    .filter((e) => !kind || e.kind === kind)
    .filter((e) => !needle || String(e.text || "").toLowerCase().includes(needle))
    .sort((a, b) => (b.at || 0) - (a.at || 0));
  const pinned = list.filter((e) => e.pinned);
  const days = [];
  for (const e of list) {
    if (e.pinned) continue;
    const label = dayLabel(e.at, now);
    const last = days[days.length - 1];
    if (last && last.label === label) last.entries.push(e);
    else days.push({ label, entries: [e] });
  }
  return { pinned, days, total: list.length };
}
