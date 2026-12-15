import test from "node:test";
import assert from "node:assert/strict";
import { dayLabel, entryKindLabel, journalView } from "../js/lib/journal.js";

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
