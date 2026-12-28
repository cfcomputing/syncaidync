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
 * Questions the lead asked that are still open: not answered, dismissed or out of date.
 * Oldest first.
 * @param {Iterable<object>} entries journal entries in journal order
 */
export function openQuestions(entries) {
  return inOrder(entries).filter((e) => e.question && !e.closed);
}

/** The open questions that ask which folder to work in, oldest first. */
export function folderQuestions(entries) {
  return openQuestions(entries).filter((e) => e.folder_for);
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

/** Work statuses that keep a work in the driver's Now view. */
const LIVE_WORK = new Set(["drafting", "running", "gated"]);

/**
 * The driver's Now view: today only. What you said, what the lead replied and today's entries
 * of each work, folded into one task where its newest entry is. Live works with nothing new
 * today come first, under "Still going", as a task with no lines; open questions stay whatever
 * their day. Everything else is in History.
 * @param {Iterable<object>} entries
 * @param {Map<string, object>} works
 * @returns {{rows: Array<{type:"day",label:string}|{type:"entry",entry:object,open:boolean}|{type:"task",work:object,entries:object[],at:number}>, earlier: number, finished: number}}
 */
export function nowView(entries, works, { limit = 120, now = Date.now() } = {}) {
  const list = inOrder(entries);
  const open = new Set(openQuestions(list));
  const today = startOfDay(now);
  const tasks = new Map();
  const items = [];
  const finished = new Set();
  let earlier = 0;
  for (const entry of list) {
    const at = entry.at || 0;
    const isOpen = open.has(entry);
    if (at < today && !isOpen) {
      earlier++;
      continue;
    }
    const work = entry.refs?.work ? works?.get?.(entry.refs.work) : null;
    const talk = entry.kind === "message" || entry.kind === "reply" || isOpen;
    if (!work || talk) {
      items.push({ at, row: { type: "entry", entry, open: isOpen } });
      continue;
    }
    let task = tasks.get(work.id);
    if (!task) {
      task = { type: "task", work, entries: [], at: 0 };
      tasks.set(work.id, task);
      items.push({ row: task });
    }
    task.entries.push(entry);
    task.at = at;
  }
  for (const item of items) if (item.row.type === "task") item.at = item.row.at;
  items.sort((a, b) => a.at - b.at);
  const keep = Math.max(0, Math.floor(limit));
  const shown = keep ? items.slice(-keep) : [];
  earlier += items.length - shown.length;

  const going = [...(works?.values?.() || [])]
    .filter((w) => LIVE_WORK.has(w.status) && !tasks.has(w.id))
    .sort((a, b) => (b.updated_at || 0) - (a.updated_at || 0))
    .map((work) => ({ type: "task", work, entries: [], at: work.updated_at || 0 }));
  for (const w of works?.values?.() || []) {
    if (!LIVE_WORK.has(w.status) && !tasks.has(w.id)) finished.add(w.id);
  }

  const rows = [];
  if (going.length) rows.push({ type: "day", label: "Still going" }, ...going);
  const before = shown.filter((i) => i.at < today);
  const todays = shown.filter((i) => i.at >= today);
  if (before.length) rows.push({ type: "day", label: "Waiting on you" }, ...before.map((i) => i.row));
  if (todays.length && rows.length) rows.push({ type: "day", label: "Today" });
  rows.push(...todays.map((i) => i.row));
  return { rows, earlier, finished: finished.size };
}

/** Monday 00:00 of the week `ms` falls in, local time. */
export function startOfWeek(ms) {
  const d = new Date(startOfDay(ms));
  const back = (d.getDay() + 6) % 7;
  d.setDate(d.getDate() - back);
  return d.getTime();
}

/** The start of the day `n` days after the day `ms` is in (clock changes included). */
export function addDays(ms, n) {
  const d = new Date(startOfDay(ms));
  d.setDate(d.getDate() + n);
  return d.getTime();
}

/**
 * Seven days of history from `weekStart` (a Monday): for each day, the works that had journal
 * entries that day (newest first) and how many messages you sent.
 * @returns {Array<{start:number, label:string, today:boolean, future:boolean, said:number, count:number, tasks:Array<{id:string,title:string,status:string}>}>}
 */
export function weekView(entries, works, weekStart, now = Date.now()) {
  const days = [];
  for (let i = 0; i < 7; i++) {
    const start = addDays(weekStart, i);
    days.push({
      start,
      end: addDays(weekStart, i + 1),
      label: new Date(start).toLocaleDateString(undefined, { weekday: "short", day: "numeric" }),
      today: start === startOfDay(now),
      future: start > now,
      said: 0,
      count: 0,
      tasks: [],
      seen: new Set(),
    });
  }
  const list = inOrder(entries).reverse();
  for (const e of list) {
    const at = e.at || 0;
    const day = days.find((d) => at >= d.start && at < d.end);
    if (!day) continue;
    day.count++;
    if (e.kind === "message") day.said++;
    const id = e.refs?.work;
    if (!id || day.seen.has(id)) continue;
    day.seen.add(id);
    const w = works?.get?.(id);
    day.tasks.push({ id, title: w?.title || "Removed work", status: w?.status || "gone" });
  }
  return days.map(({ seen, end, ...d }) => d);
}

/** A week's label, such as "Dec 14 – 20" or "Dec 28 – Jan 3". */
export function weekLabel(weekStart) {
  const a = new Date(weekStart);
  const b = new Date(addDays(weekStart, 6));
  const month = (d) => d.toLocaleDateString(undefined, { month: "short" });
  const tail = a.getMonth() === b.getMonth() ? `${b.getDate()}` : `${month(b)} ${b.getDate()}`;
  const year = b.getFullYear() !== new Date().getFullYear() ? `, ${b.getFullYear()}` : "";
  return `${month(a)} ${a.getDate()} – ${tail}${year}`;
}

/** Every entry written on the day starting at `dayStart`, as conversation rows. */
export function dayRows(entries, dayStart, now = Date.now()) {
  const end = addDays(dayStart, 1);
  const list = inOrder(entries).filter((e) => (e.at || 0) >= dayStart && (e.at || 0) < end);
  return conversation(list, { limit: 500, now }).rows.filter((r) => r.type === "entry");
}
