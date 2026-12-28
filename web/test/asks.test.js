import assert from "node:assert/strict";
import test from "node:test";
import { isHeld, newAsks, openAsks, readAnswers, readySessions } from "../js/lib/asks.js";

const blocked = (id, since, extra = {}) => ({
  id, title: id, agent: "claude", state: "blocked", state_since: since,
  blocked: { kind: "question", message: `${id}?` }, ...extra,
});
const ask = (id, at, refs = {}, extra = {}) => ({ id, at, kind: "action", text: id, question: true, refs, ...extra });

test("asks come blocked first, then the lead, gates and drafts", () => {
  const works = new Map([
    ["w", { id: "w", title: "W", status: "gated", nodes: [{ id: "n1", title: "Step" }], gates: [{ node: "n1", class: "cleanup", at: 4 }] }],
    ["d", { id: "d", title: "D", status: "drafting", created_at: 1, nodes: [{}, {}] }],
  ]);
  const sessions = [blocked("b", 9), blocked("a", 5), blocked("z", 1, { snoozed: true }), { id: "r", agent: "claude", state: "ready" }];
  const asks = openAsks({ sessions, works, journal: [ask("q", 2), ask("old", 1, {}, { closed: true })] });
  assert.deepEqual(asks.map((x) => x.key), ["s:a:5", "s:b:9", "q:q", "g:w:n1:4", "d:d"]);
  assert.equal(asks[3].title, "Step");
  assert.deepEqual(readySessions(sessions).map((x) => x.id), ["r"]);
  assert.deepEqual(openAsks({}), []);
});

test("a block the lead holds is not yours, and becomes new when it lets go", () => {
  const s = blocked("a", 5);
  assert.equal(isHeld(s, new Map([["a", 5]])), true);
  assert.equal(isHeld(s, new Map([["a", 4]])), false, "an older block");
  const before = openAsks({ sessions: [s], holding: new Map([["a", 5]]) });
  assert.deepEqual(before, []);
  const after = openAsks({ sessions: [s], holding: new Map() });
  assert.deepEqual(newAsks(new Set(), after).map((x) => x.key), ["s:a:5"]);
  assert.deepEqual(newAsks(null, after), [], "nothing on the first look");
  assert.deepEqual(newAsks(new Set(["s:a:5"]), after), []);
});

test("what the lead asks about a block joins that block's card", () => {
  const journal = [ask("stale", 3, { session: "a" }), ask("Pick Lite", 6, { session: "a" })];
  const asks = openAsks({ sessions: [blocked("a", 5)], journal });
  assert.deepEqual(asks.map((x) => x.key), ["s:a:5", "q:stale"]);
  assert.equal(asks[0].says, "Pick Lite");
  const held = openAsks({ sessions: [blocked("a", 5)], journal: journal.slice(1), holding: new Map([["a", 5]]) });
  assert.deepEqual(held, [], "not before the lead lets go");
});

test("answers need every question, and words replace a single pick", () => {
  const qs = [{ multi: false }, { multi: true }];
  assert.equal(readAnswers(qs, [{ choices: [1], text: "" }, { choices: [], text: " " }]), null);
  assert.equal(readAnswers(qs, []), null);
  assert.deepEqual(readAnswers(qs, [{ choices: [1], text: " Teal " }, { choices: [0], text: "Huge" }]), [
    { choices: [], text: "Teal" },
    { choices: [0], text: "Huge" },
  ]);
});

test("a gate the lead looks at is not yours until it lets go", () => {
  const work = { id: "w", title: "W", status: "gated", nodes: [{ id: "n1", title: "One", status: "frozen" }],
    gates: [{ node: "n1", class: "cleanup", at: 7 }] };
  const gates = (holding) => openAsks({ works: [work], holding }).filter((a) => a.kind === "gate").length;
  assert.equal(gates(new Map([["gate:w:n1", 7]])), 0);
  assert.equal(gates(new Map([["gate:w:n1", 3]])), 1, "an earlier gate on the same node");
  assert.equal(gates(new Map()), 1);
});

test("a question about the folder is answered with the picker", () => {
  const q = (id, more) => ({ id, at: 1, kind: "action", text: "Where?", question: true, ...more });
  const asks = openAsks({ journal: [q("a", { folder_for: "fix it" }), q("b")] });
  assert.deepEqual(asks.map((a) => [a.entry, a.kind, a.folder]), [["a", "lead", true], ["b", "lead", false]]);
});
