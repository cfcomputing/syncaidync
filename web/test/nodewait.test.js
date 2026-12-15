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
