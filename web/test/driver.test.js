import test from "node:test";
import assert from "node:assert/strict";
import { aboutLabel, normalizeAbout, sameAbout } from "../js/lib/driver.js";

const works = new Map([["w1", { id: "w1", title: "Add CSV export", nodes: [{ id: "n2", title: "API endpoint" }] }]]);
const sessions = new Map([["s1", { id: "s1", title: "api tests" }]]);

test("a target keeps only string ids, and a node needs its work", () => {
  assert.equal(normalizeAbout(null), null);
  assert.equal(normalizeAbout({}), null);
  assert.equal(normalizeAbout({ work: "  " }), null);
  assert.deepEqual(normalizeAbout({ work: "w1", node: "n2", extra: 1 }), { work: "w1", node: "n2" });
  assert.equal(normalizeAbout({ node: "n2" }), null);
  assert.deepEqual(normalizeAbout({ session: "s1", work: 3 }), { session: "s1" });
});

test("targets compare by their ids", () => {
  assert.ok(sameAbout(null, {}));
  assert.ok(sameAbout({ work: "w1" }, { work: "w1", junk: 1 }));
  assert.ok(!sameAbout({ work: "w1" }, { work: "w1", node: "n2" }));
  assert.ok(!sameAbout({ work: "w1" }, null));
});

test("a target reads as the session, the node or the work", () => {
  assert.deepEqual(aboutLabel({ work: "w1", node: "n2", session: "s1" }, works, sessions), {
    name: "api tests",
    within: "Add CSV export",
  });
  assert.deepEqual(aboutLabel({ work: "w1", node: "n2" }, works, sessions), {
    name: "API endpoint",
    within: "Add CSV export",
  });
  assert.deepEqual(aboutLabel({ work: "w1" }, works, sessions), { name: "Add CSV export", within: "" });
  assert.deepEqual(aboutLabel({ session: "s1" }, works, sessions), { name: "api tests", within: "" });
});

test("a target that left the board reads as nothing", () => {
  assert.equal(aboutLabel({ session: "gone" }, works, sessions), null);
  assert.equal(aboutLabel({ work: "gone" }, works, sessions), null);
  assert.equal(aboutLabel({ work: "w1", node: "gone" }, works, sessions), null);
  assert.equal(aboutLabel(null, works, sessions), null);
});
