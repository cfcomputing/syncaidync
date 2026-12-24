import test from "node:test";
import assert from "node:assert/strict";
import {
  criteriaFromLines,
  draftWorks,
  editFromField,
  gateClassLabel,
  gateWaitingSince,
  nodeCounts,
  neighborNode,
  nodeNeedsRetry,
  nodeReadingOrder,
  isPastWork,
  pastLabel,
  pastWorks,
  workEndedAt,
  strictestGate,
  gatedWorks,
  layoutDraftGraph,
  queueWithGates,
  readyNodeIds,
  topologyEditable,
  validateDraftNodes,
  workStatusLabel,
  workTopologyEditable,
} from "../js/lib/work.js";

test("labels", () => {
  assert.equal(workStatusLabel("gated"), "Gated");
  assert.equal(gateClassLabel("no_undo"), "No undo");
  assert.equal(topologyEditable("ready"), true);
  assert.equal(topologyEditable("frozen"), false);
  assert.equal(workTopologyEditable("running"), true);
  assert.equal(workTopologyEditable("drafting"), true);
  assert.equal(workTopologyEditable("dropped"), false);
});

test("readyNodeIds after freeze", () => {
  const work = {
    nodes: [
      { id: "n1", status: "frozen", depends_on: [] },
      { id: "n2", status: "waiting", depends_on: ["n1"] },
      { id: "n3", status: "waiting", depends_on: ["n2"] },
    ],
  };
  assert.deepEqual(readyNodeIds(work), ["n2"]);
});

test("gatedWorks and queue merge", () => {
  const works = [
    {
      id: "w1",
      status: "gated",
      updated_at: 10,
      gates: [{ node: "n1", class: "cleanup", paths: [], at: 10 }],
    },
  ];
  assert.equal(gatedWorks(works).length, 1);
  const q = queueWithGates(
    [{ id: "s1", state: "blocked", state_since: 5 }],
    works,
  );
  assert.equal(q[0].kind, "session");
  assert.equal(q[1].kind, "work");
});

test("validateDraftNodes", () => {
  assert.match(validateDraftNodes([]), /1 and 8/);
  assert.equal(
    validateDraftNodes([
      {
        id: "n1",
        title: "Fix",
        depends_on: [],
        goal: { criteria: [{ id: "k1", text: "c" }] },
      },
    ]),
    null,
  );
});

test("layoutDraftGraph layers by depends_on", () => {
  const { positions, edges } = layoutDraftGraph([
    { id: "n1", depends_on: [] },
    { id: "n2", depends_on: ["n1"] },
    { id: "n3", depends_on: [] },
  ]);
  assert.equal(positions.n1.y, positions.n3.y);
  assert.ok(positions.n2.y > positions.n1.y);
  assert.equal(edges.length, 1);
});

test("gates queue by how long they have waited", () => {
  const older = { id: "a", status: "gated", updated_at: 50, gates: [{ node: "n1", class: "cleanup", at: 5 }] };
  const newer = { id: "b", status: "gated", updated_at: 1, gates: [{ node: "n1", class: "no_undo", at: 9 }] };
  assert.equal(gateWaitingSince(older), 5);
  assert.deepEqual(gatedWorks([newer, older]).map((w) => w.id), ["a", "b"]);
  assert.equal(strictestGate({ gates: [{ class: "cleanup" }, { class: "no_undo" }] }), "no_undo");
  assert.equal(strictestGate({ gates: [] }), null);
});

test("nodeCounts skips dropped nodes and nodeNeedsRetry spots stuck ones", () => {
  const c = nodeCounts({
    nodes: [
      { id: "n1", status: "frozen" },
      { id: "n2", status: "working" },
      { id: "n3", status: "dropped" },
    ],
  });
  assert.equal(c.total, 2);
  assert.equal(c.frozen, 1);
  assert.equal(nodeNeedsRetry({ status: "failed" }), true);
  assert.equal(nodeNeedsRetry({ status: "ready", session: null }), true);
  assert.equal(nodeNeedsRetry({ status: "ready", session: "s1" }), false);
});

test("criteriaFromLines keeps ids by position and drops orphaned checks", () => {
  const goal = {
    criteria: [
      { id: "k1", text: "a" },
      { id: "k2", text: "b" },
    ],
    checks: [
      { id: "c1", criterion: "k1" },
      { id: "c2", criterion: "k2" },
    ],
  };
  const one = criteriaFromLines("A again\n\n", goal);
  assert.deepEqual(one.criteria, [{ id: "k1", text: "A again" }]);
  assert.deepEqual(one.checks.map((c) => c.id), ["c1"]);
  const three = criteriaFromLines("a\nb\nc", goal);
  assert.deepEqual(three.criteria.map((c) => c.id), ["k1", "k2", "k3"]);
  assert.equal(three.checks.length, 2);
});

test("validateDraftNodes names a dependency loop", () => {
  const goal = { criteria: [{ id: "k1", text: "c" }] };
  const msg = validateDraftNodes([
    { id: "n1", title: "A", depends_on: ["n2"], goal },
    { id: "n2", title: "B", depends_on: ["n1"], goal },
  ]);
  assert.match(msg, /loop: A → B → A/);
});

test("arrow keys move to the nearest node that way, by layout", () => {
  // n1  n2
  //   n3
  // n4
  const layout = layoutDraftGraph(
    [
      { id: "n1", depends_on: [] },
      { id: "n2", depends_on: [] },
      { id: "n3", depends_on: ["n1", "n2"] },
      { id: "n4", depends_on: ["n3"] },
    ],
    { nodeW: 100, nodeH: 50, gapX: 20, gapY: 20, pad: 0 },
  );
  const p = layout.positions;
  assert.equal(neighborNode(p, "n1", "right"), "n2");
  assert.equal(neighborNode(p, "n2", "left"), "n1");
  assert.equal(neighborNode(p, "n1", "down"), "n3");
  assert.equal(neighborNode(p, "n2", "down"), "n3");
  assert.equal(neighborNode(p, "n3", "down"), "n4");
  assert.equal(neighborNode(p, "n4", "up"), "n3");
  assert.equal(neighborNode(p, "n1", "up"), null);
  assert.equal(neighborNode(p, "n3", "right"), null);
  assert.equal(neighborNode(p, "missing", "down"), null);
  assert.deepEqual(nodeReadingOrder(p), ["n1", "n2", "n3", "n4"]);
});

test("done, merged, and dropped works go to history, newest first", () => {
  const works = new Map([
    ["a", { id: "a", status: "running", updated_at: 50 }],
    ["b", { id: "b", status: "dropped", updated_at: 20 }],
    ["c", { id: "c", status: "done", merged_at: 30, updated_at: 30 }],
    ["d", { id: "d", status: "done", merged_at: null, updated_at: 40 }],
  ]);
  assert.equal(isPastWork(works.get("a")), false);
  assert.equal(isPastWork(works.get("d")), true);
  assert.equal(pastLabel(works.get("b")), "Dropped");
  assert.equal(pastLabel(works.get("c")), "Merged");
  assert.equal(pastLabel(works.get("d")), "Done");
  assert.equal(isPastWork(works.get("b")), true);
  assert.equal(workEndedAt(works.get("c")), 30);
  assert.deepEqual(pastWorks(works).map((w) => w.id), ["d", "c", "b"]);
  assert.deepEqual(pastWorks([]), []);
});

test("drafted works queue after gates, oldest first", () => {
  const works = [
    { id: "new", status: "drafting", created_at: 9 },
    { id: "old", status: "drafting", created_at: 2 },
    { id: "g", status: "gated", gates: [{ node: "n1", class: "cleanup", at: 50 }] },
    { id: "r", status: "running" },
  ];
  assert.deepEqual(draftWorks(works).map((w) => w.id), ["old", "new"]);
  const q = queueWithGates([], works);
  assert.deepEqual(q.map((i) => `${i.kind}:${i.id}`), ["work:g", "draft:old", "draft:new"]);
});

test("one edited field becomes one change", () => {
  assert.deepEqual(editFromField("title", "New"), { title: "New" });
  assert.deepEqual(editFromField("done_when", " a \n\n b"), { done_when: ["a", "b"] });
  assert.deepEqual(editFromField("depends_on", "n1", ["n1", "n3"]), { depends_on: ["n1", "n3"] });
  assert.equal(editFromField("status", "frozen"), null);
});
