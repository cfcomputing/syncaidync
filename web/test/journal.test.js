import test from "node:test";
import assert from "node:assert/strict";
import {
  actionRefused,
  conversation,
  dayLabel,
  entryKindLabel,
  journalView,
  latestTurn,
  folderQuestions,
  openQuestions,
  promptHistory,
} from "../js/lib/journal.js";

const now = new Date(2026, 11, 14, 15, 0).getTime();
const at = (d, h) => new Date(2026, 11, d, h, 0).getTime();

test("kind labels use the product words", () => {
  assert.equal(entryKindLabel("message"), "You");
  assert.equal(entryKindLabel("reply"), "Lead");
  assert.equal(entryKindLabel("action"), "Did");
  assert.equal(entryKindLabel("event"), "Happened");
  assert.equal(entryKindLabel("note"), "Note");
});

test("day labels say today and yesterday", () => {
  assert.equal(dayLabel(at(14, 9), now), "Today");
  assert.equal(dayLabel(at(13, 23), now), "Yesterday");
  assert.notEqual(dayLabel(at(10, 9), now), "Yesterday");
});

test("pinned entries come first, the rest group by day, newest first", () => {
  const entries = [
    { id: "a", at: at(12, 9), kind: "event", text: "Old event" },
    { id: "b", at: at(14, 10), kind: "note", text: "Prefer worktrees", pinned: true },
    { id: "c", at: at(14, 11), kind: "message", text: "Add CSV export" },
    { id: "d", at: at(13, 8), kind: "event", text: "Node froze" },
    { id: "e", at: at(14, 12), kind: "event", text: "Gate on export" },
  ];
  const v = journalView(entries, { now });
  assert.deepEqual(v.pinned.map((e) => e.id), ["b"]);
  assert.deepEqual(v.days.map((d) => d.label).slice(0, 2), ["Today", "Yesterday"]);
  assert.deepEqual(v.days[0].entries.map((e) => e.id), ["e", "c"]);
  assert.equal(v.total, 5);

  const events = journalView(entries, { kind: "event", now });
  assert.equal(events.total, 3);
  assert.deepEqual(events.pinned, []);

  const found = journalView(entries, { text: "EXPORT", now });
  assert.deepEqual(found.days.flatMap((d) => d.entries.map((e) => e.id)), ["e", "c"]);
});

test("a lead turn stays together and reads oldest first", () => {
  const now = new Date(2026, 11, 14, 18, 0).getTime();
  const at = (m) => now - (60 - m) * 60_000;
  const entries = [
    { id: "m", at: at(1), kind: "message", text: "add tests", turn: "t1" },
    { id: "e1", at: at(2), kind: "event", text: "Node added" },
    { id: "r", at: at(3), kind: "reply", text: "On it", turn: "t1" },
    { id: "a", at: at(4), kind: "action", text: "Add node", turn: "t1" },
    { id: "p", at: at(5), kind: "note", text: "pinned", turn: "t1", pinned: true },
    { id: "e2", at: at(6), kind: "event", text: "Node started" },
  ];
  const v = journalView(entries, { now });
  assert.deepEqual(v.pinned.map((e) => e.id), ["p"]);
  const items = v.days[0].items.map((i) => i.entries.map((e) => e.id));
  assert.deepEqual(items, [["e2"], ["m", "r", "a"], ["e1"]]);
  assert.equal(v.days[0].items[1].turn, "t1");
  assert.equal(v.days[0].entries.length, 5);
});

test("entries written in the same millisecond keep journal order", () => {
  const now = new Date(2026, 11, 14, 18, 0).getTime();
  const entries = [
    { id: "m", at: now - 10, kind: "message", text: "x", turn: "t" },
    { id: "r", at: now - 5, kind: "reply", text: "x", turn: "t" },
    { id: "a", at: now - 5, kind: "action", text: "x", turn: "t" },
    { id: "b", at: now - 5, kind: "action", text: "x", turn: "t" },
  ];
  const v = journalView(entries, { now });
  assert.deepEqual(v.days[0].items[0].entries.map((e) => e.id), ["m", "r", "a", "b"]);
});

test("questions stay open until each is closed", () => {
  const e = (id, at, kind, extra = {}) => ({ id, at, kind, text: id, ...extra });
  const entries = [
    e("m1", 1, "message", { turn: "t1" }),
    e("q1", 2, "action", { turn: "t1", question: true }),
    e("q2", 3, "action", { turn: "t1", question: true }),
  ];
  assert.deepEqual(openQuestions(entries).map((x) => x.id), ["q1", "q2"]);
  entries.push(e("m2", 4, "message", { turn: "t2" }));
  assert.equal(openQuestions(entries).length, 2, "a message alone settles nothing");
  entries[1].closed = true;
  entries[2].closed = true;
  entries.push(e("q3", 5, "action", { turn: "t2", question: true }));
  assert.deepEqual(openQuestions(entries).map((x) => x.id), ["q3"]);
});

test("open questions about the folder are the ones that carry a request", () => {
  const q = (id, at, more) => ({ id, at, kind: "action", text: "?", question: true, ...more });
  const entries = [
    q("words", 1),
    q("later", 3, { folder_for: "fix it" }),
    q("first", 2, { folder_for: "add a page" }),
    q("done", 4, { folder_for: "ship it", closed: true }),
  ];
  assert.deepEqual(folderQuestions(entries).map((e) => e.id), ["first", "later"]);
});

test("the latest turn gathers its message, reply and actions", () => {
  assert.equal(latestTurn([{ id: "x", at: 1, kind: "event", text: "" }]), null);
  const entries = [
    { id: "m1", at: 1, kind: "message", text: "a", turn: "t1" },
    { id: "m2", at: 5, kind: "message", text: "b", turn: "t2" },
    { id: "ev", at: 6, kind: "event", text: "c" },
    { id: "r2", at: 7, kind: "reply", text: "ok", turn: "t2" },
    { id: "a2", at: 7, kind: "action", text: "Retry node n1 — not done: no", turn: "t2" },
    { id: "n2", at: 7, kind: "note", text: "kept", turn: "t2" },
  ];
  const t = latestTurn(entries);
  assert.equal(t.turn, "t2");
  assert.equal(t.message.id, "m2");
  assert.equal(t.reply.id, "r2");
  assert.deepEqual(t.actions.map((a) => a.id), ["a2", "n2"]);
  assert.equal(actionRefused(t.actions[0]), true);
  assert.equal(actionRefused(t.actions[1]), false);
});

test("the conversation runs oldest first with a line where the day changes", () => {
  const entries = [
    { id: "c", kind: "reply", text: "On it", at: at(14, 10), turn: "t2" },
    { id: "a", kind: "message", text: "Fix the build", at: at(13, 9), turn: "t1" },
    { id: "b", kind: "message", text: "Add tests", at: at(14, 9), turn: "t2" },
  ];
  const { rows, earlier } = conversation(entries, { now });
  assert.equal(earlier, 0);
  assert.deepEqual(
    rows.map((r) => (r.type === "day" ? `# ${r.label}` : r.entry.id)),
    ["# Yesterday", "a", "# Today", "b", "c"],
  );
});

test("the conversation keeps the newest entries and counts the rest", () => {
  const entries = Array.from({ length: 5 }, (_, i) => ({ id: `e${i}`, kind: "event", text: "x", at: at(14, i + 1) }));
  const { rows, earlier } = conversation(entries, { limit: 2, now });
  assert.equal(earlier, 3);
  assert.deepEqual(
    rows.filter((r) => r.type === "entry").map((r) => r.entry.id),
    ["e3", "e4"],
  );
});

test("the conversation marks questions still waiting for you", () => {
  const entries = [
    { id: "q1", kind: "action", text: "Which repo?", question: true, closed: true, at: at(14, 9) },
    { id: "m", kind: "message", text: "app", at: at(14, 10) },
    { id: "q2", kind: "action", text: "Which branch?", question: true, at: at(14, 11) },
  ];
  const open = conversation(entries, { now }).rows.filter((r) => r.open).map((r) => r.entry.id);
  assert.deepEqual(open, ["q2"]);
});

test("prompt history is newest first, each text once", () => {
  const entries = [
    { kind: "message", text: "one", at: 1 },
    { kind: "reply", text: "ok", at: 2 },
    { kind: "message", text: "two", at: 3 },
    { kind: "message", text: " one ", at: 4 },
    { kind: "message", text: "  ", at: 5 },
  ];
  assert.deepEqual(promptHistory(entries), ["one", "two"]);
  assert.deepEqual(promptHistory(entries, 1), ["one"]);
});

import { nowView, startOfWeek, addDays, weekView, weekLabel, dayRows } from "../js/lib/journal.js";

test("the driver's Now view and week of history", async (t) => {
  const it = (name, fn) => t.test(name, fn);
  const now = new Date(2026, 11, 17, 15, 0).getTime(); // Thu Dec 17 2026
  const h = 3_600_000;
  const works = new Map([
    ["w1", { id: "w1", title: "Deploy", status: "running", updated_at: now - h }],
    ["w2", { id: "w2", title: "Old fix", status: "done", updated_at: now - 3 * 24 * h }],
    ["w3", { id: "w3", title: "Done today", status: "done", updated_at: now - 2 * h }],
  ]);
  const E = (id, kind, at, refs = {}, extra = {}) => ({ id, kind, text: id, at, refs, ...extra });
  const entries = [
    E("m1", "message", now - 5 * h),
    E("a1", "action", now - 5 * h + 1, { work: "w1" }),
    E("e1", "event", now - 4 * h, { work: "w1", node: "n1" }),
    E("old", "event", now - 3 * 24 * h, { work: "w2" }),
    E("q1", "action", now - 3 * h, { work: "w1" }, { question: true }),
    E("t1", "event", now - 2 * h, { work: "w3" }),
    E("e2", "event", now - h, { work: "w1" }),
    E("gone", "event", now - 30 * 60_000, { work: "w9" }),
  ];

  it("shows today only: live works first, then today's talk and tasks", () => {
    const quiet = new Map([...works, ["w6", { id: "w6", title: "Quiet", status: "running", updated_at: now - 2 * 24 * h }]]);
    const older = [E("y1", "message", now - 30 * h), E("yq", "action", now - 29 * h, {}, { question: true, closed: true }), ...entries];
    const { rows, finished, earlier } = nowView(older, quiet, { now });
    const shape = rows.map((r) => (r.type === "task" ? `task:${r.work.id}:${r.entries.map((e) => e.id).join(",")}` : r.type === "day" ? `day:${r.label}` : r.entry.id));
    assert.deepEqual(shape, [
      "day:Still going", "task:w6:",
      "day:Today", "m1", "q1", "task:w3:t1", "task:w1:a1,e1,e2", "gone",
    ]);
    assert.equal(earlier, 3, "yesterday's message, its old question and the old event");
    assert.equal(finished, 1, "the old fix; w3 finished today and still shows");
  });

  it("keeps an unanswered question from an earlier day", () => {
    const list = [E("old-q", "action", now - 30 * h, {}, { question: true })];
    const { rows } = nowView(list, new Map(), { now });
    assert.deepEqual(rows.map((r) => r.type === "day" ? r.label : r.entry.id), ["Waiting on you", "old-q"]);
  });

  it("limits Now to the newest rows", () => {
    const { rows, earlier } = nowView(entries, works, { now, limit: 2 });
    assert.equal(earlier, 4);
    assert.equal(rows.filter((r) => r.type === "entry" || (r.type === "task" && r.entries.length)).length, 2);
  });

  it("starts weeks on Monday and steps days", () => {
    const monday = startOfWeek(now);
    assert.equal(new Date(monday).getDay(), 1);
    assert.equal(new Date(monday).getDate(), 14);
    assert.equal(new Date(addDays(monday, 6)).getDate(), 20);
    assert.equal(startOfWeek(monday), monday);
    assert.match(weekLabel(monday), /14 – 20/);
    assert.match(weekLabel(startOfWeek(new Date(2026, 11, 30).getTime())), /28 – Jan 3/);
  });

  it("lists each day's works, newest first, and what you said", () => {
    const days = weekView(entries, works, startOfWeek(now), now);
    assert.equal(days.length, 7);
    const thu = days[3];
    assert.equal(thu.today, true);
    assert.deepEqual(thu.tasks.map((t) => t.id), ["w9", "w1", "w3"]);
    assert.equal(thu.tasks[0].title, "Removed work");
    assert.equal(thu.said, 1);
    assert.equal(days[0].tasks[0].id, "w2", "Monday had the old fix");
    assert.equal(days[4].future, true);
  });

  it("gives a day's entries as rows", () => {
    const monday = startOfWeek(now);
    assert.deepEqual(dayRows(entries, monday, now).map((r) => r.entry.id), ["old"]);
    assert.equal(dayRows(entries, addDays(monday, 3), now).length, 7);
  });
});
