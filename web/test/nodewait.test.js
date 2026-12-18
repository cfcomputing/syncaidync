import { test } from "node:test";
import assert from "node:assert/strict";
import { manualChecksLeft, nodeWaitLabel } from "../js/lib/nodewait.js";

const manual = (id, done = false) => ({ id, kind: "manual", done });

test("a paused goal with manual checks asks you to tick them", () => {
  const s = {
    state: "ready",
    agent: "claude",
    goal: { status: "paused", paused: { reason: "manual" }, checks: [manual("a"), manual("b", true), { id: "c", kind: "command" }] },
  };
  assert.deepEqual(manualChecksLeft(s.goal).map((c) => c.id), ["a"]);
  assert.equal(nodeWaitLabel(s), "Needs your check");
  s.goal.checks.push(manual("d"));
  assert.equal(nodeWaitLabel(s), "Needs your checks (2)");
});

test("other waits read plainly, and busy sessions say nothing", () => {
  assert.equal(nodeWaitLabel({ state: "ready", agent: "claude", goal: { status: "paused", paused: { reason: "rounds" }, checks: [] } }), "Paused: round limit");
  assert.equal(nodeWaitLabel({ state: "blocked", blocked: { kind: "question" } }), "Has a question");
  assert.equal(nodeWaitLabel({ state: "blocked", blocked: { kind: "approval" } }), "Needs your approval");
  assert.equal(nodeWaitLabel({ state: "ready", agent: "claude" }), "Ready for you");
  assert.equal(nodeWaitLabel({ state: "working", agent: "claude" }), "");
  assert.equal(nodeWaitLabel({ state: "ready", agent: "claude", goal: { status: "checking", checks: [] } }), "");
  assert.equal(nodeWaitLabel(null), "");
});

import { manualCheckNote } from "../js/lib/nodewait.js";

test("manualCheckNote says who ticked a manual check, or what the agent and keeper said", () => {
  assert.equal(manualCheckNote(null), null);
  assert.equal(manualCheckNote({ kind: "command", done: true }), null);
  assert.equal(manualCheckNote({ kind: "manual", done: false }), null);
  assert.deepEqual(manualCheckNote({ kind: "manual", done: true, ticked_by: "person" }), {
    tone: "ok",
    text: "Ticked by you",
  });
  assert.deepEqual(
    manualCheckNote({ kind: "manual", done: true, ticked_by: "keeper", claim: { evidence: "200 OK" } }),
    { tone: "ok", text: "Ticked by the keeper", evidence: "200 OK" },
  );
  assert.equal(manualCheckNote({ kind: "manual", done: false, claim: { evidence: "x" } }).tone, "info");
  const no = manualCheckNote({ kind: "manual", done: false, claim: { evidence: "x", rejected: "No output." } });
  assert.equal(no.tone, "warn");
  assert.match(no.text, /No output\.$/);
  assert.equal(manualCheckNote({ kind: "manual", done: true, claim: { evidence: 5 } }), null);
});
