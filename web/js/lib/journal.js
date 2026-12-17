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
 * day, newest day and newest entry first. Each day's `items` keeps one lead turn together,
 * oldest entry first, placed where its newest entry falls. `kind` filters to one kind; `text` matches
 * case-insensitively.
 * @param {Iterable<object>} entries
 * @param {{ kind?: string, text?: string, now?: number }} opts
 */
export function journalView(entries, { kind = "", text = "", now = Date.now() } = {}) {
  const needle = String(text || "").trim().toLowerCase();
  // Entries come in journal order; that order breaks ties between entries written in the
  // same millisecond.
  const order = new Map([...(entries || [])].map((e, i) => [e, i]));
  const list = [...order.keys()]
    .filter((e) => !kind || e.kind === kind)
    .filter((e) => !needle || String(e.text || "").toLowerCase().includes(needle))
    .sort((a, b) => (b.at || 0) - (a.at || 0) || order.get(b) - order.get(a));
  const pinned = list.filter((e) => e.pinned);
  const days = [];
  /** @type {Map<string, { turn: string, entries: object[] }>} */
  const turns = new Map();
  for (const e of list) {
    if (e.pinned) continue;
    const group = e.turn ? turns.get(e.turn) : null;
    if (group) {
      group.entries.push(e);
      continue;
    }
    const label = dayLabel(e.at, now);
    let day = days[days.length - 1];
    if (!day || day.label !== label) {
      day = { label, entries: [], items: [] };
      days.push(day);
    }
    day.entries.push(e);
    const item = { turn: e.turn || null, entries: [e] };
    if (e.turn) turns.set(e.turn, item);
    day.items.push(item);
  }
  // A turn reads in order: your message, the lead's reply, then what it did.
  for (const t of turns.values()) {
    t.entries.reverse();
    const day = days.find((d) => d.items.includes(t));
    for (const e of t.entries) if (!day.entries.includes(e)) day.entries.push(e);
  }
  return { pinned, days, total: list.length };
}

function inOrder(entries) {
  const list = [...(entries || [])];
  const order = new Map(list.map((e, i) => [e, i]));
  return list.sort((a, b) => (a.at || 0) - (b.at || 0) || order.get(a) - order.get(b));
}

/**
 * Questions the lead asked that you have not answered: question entries with no message to
 * the lead after them. Oldest first.
 * @param {Iterable<object>} entries journal entries in journal order
 */
export function openQuestions(entries) {
  const list = inOrder(entries);
  let lastMessage = -1;
  list.forEach((e, i) => {
    if (e.kind === "message") lastMessage = i;
  });
  return list.filter((e, i) => e.question && i > lastMessage);
}

/** True when an action entry records something the lead tried that did not happen. */
export function actionRefused(entry) {
  return entry?.kind === "action" && String(entry.text || "").includes(" — not done: ");
}

/**
 * The newest lead turn: your message, the lead's reply, and its actions, each oldest first.
 * Null when there has been no turn.
 * @param {Iterable<object>} entries
 */
export function latestTurn(entries) {
  const list = inOrder(entries);
  let turn = null;
  for (let i = list.length - 1; i >= 0; i--) {
    if (list[i].turn && list[i].kind === "message") {
      turn = list[i].turn;
      break;
    }
  }
  if (!turn) return null;
  const mine = list.filter((e) => e.turn === turn);
  return {
    turn,
    message: mine.find((e) => e.kind === "message") || null,
    reply: mine.find((e) => e.kind === "reply") || null,
    actions: mine.filter((e) => e.kind === "action" || e.kind === "note"),
  };
}

/**
 * The journal as one running conversation for the console, oldest first: a day line where
 * the day changes, then each entry. Only the newest `limit` entries are kept; `earlier` says how
 * many older ones the Journal holds.
 * @param {Iterable<object>} entries
 * @param {{ limit?: number, now?: number }} [opts]
 * @returns {{ rows: Array<{ type: "day", label: string } | { type: "entry", entry: object, open: boolean }>, earlier: number }}
 */
export function conversation(entries, { limit = 120, now = Date.now() } = {}) {
  const list = inOrder(entries);
  const open = new Set(openQuestions(list));
  const keep = Math.max(0, Math.floor(limit));
  const shown = keep ? list.slice(-keep) : [];
  const rows = [];
  let day = "";
  for (const entry of shown) {
    const label = dayLabel(entry.at || 0, now);
    if (label !== day) {
      day = label;
      rows.push({ type: "day", label });
    }
    rows.push({ type: "entry", entry, open: open.has(entry) });
  }
  return { rows, earlier: list.length - shown.length };
}

/**
 * What you said to the lead, newest first, each text once: for walking back through earlier
 * prompts with the arrow keys.
 * @param {Iterable<object>} entries
 * @param {number} [limit]
 */
export function promptHistory(entries, limit = 200) {
  const seen = new Set();
  const out = [];
  const list = inOrder(entries);
  for (let i = list.length - 1; i >= 0 && out.length < limit; i--) {
    const e = list[i];
    if (e.kind !== "message") continue;
    const text = String(e.text || "").trim();
    if (!text || seen.has(text)) continue;
    seen.add(text);
    out.push(text);
  }
  return out;
}
