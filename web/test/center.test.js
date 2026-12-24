import test from "node:test";
import assert from "node:assert/strict";
import {
  MAX_PAST,
  RING,
  boundsOf,
  centerCounts,
  fitCamera,
  hitTest,
  layoutCenter,
  nearestInDirection,
  nodeDepths,
  nodeGlow,
  sessionGlow,
  workCluster,
  workGlow,
} from "../js/lib/center.js";

const node = (id, status, extra = {}) => ({ id, title: id.toUpperCase(), status, depends_on: [], ...extra });
const work = (id, nodes, extra = {}) => ({ id, title: `Work ${id}`, status: "running", nodes, gates: [], created_at: 1, ...extra });

test("a node glows by its status, and by its session when that needs you", () => {
  assert.equal(nodeGlow(node("n1", "failed")), "failed");
  assert.equal(nodeGlow(node("n1", "frozen")), "done");
  assert.equal(nodeGlow(node("n1", "waiting")), "idle");
  assert.equal(nodeGlow(node("n1", "working"), { state: "working" }), "working");
  assert.equal(nodeGlow(node("n1", "working"), { state: "blocked", blocked: { kind: "question" } }), "you");
  assert.equal(nodeGlow(node("n1", "working"), { state: "ended" }), "idle");
});

test("plain sessions glow when they need you, unless snoozed", () => {
  assert.equal(sessionGlow({ state: "ready", agent: "claude" }), "you");
  assert.equal(sessionGlow({ state: "ready", agent: "claude", snoozed: true }), "idle");
  assert.equal(sessionGlow({ state: "working" }), "working");
  assert.equal(sessionGlow({ state: "ended" }), "done");
});

test("a work takes the strongest glow of its nodes, and a gate means it needs you", () => {
  const sessions = new Map([["s1", { id: "s1", state: "working" }]]);
  assert.equal(workGlow(work("a", [node("n1", "working", { session: "s1" }), node("n2", "failed")]), sessions), "failed");
  assert.equal(workGlow(work("a", [node("n1", "frozen")], { gates: [{}] }), sessions), "you");
  assert.equal(workGlow(work("a", [node("n1", "frozen"), node("n2", "dropped")]), sessions), "done");
  assert.equal(workGlow(work("a", [], { status: "done" }), sessions), "done");
});

test("node depth follows dependencies and survives a loop", () => {
  const d = nodeDepths([
    node("a", "frozen"),
    node("b", "working", { depends_on: ["a"] }),
    node("c", "waiting", { depends_on: ["a", "b"] }),
  ]);
  assert.deepEqual([d.get("a"), d.get("b"), d.get("c")], [0, 1, 2]);
  const loop = nodeDepths([node("x", "waiting", { depends_on: ["y"] }), node("y", "waiting", { depends_on: ["x"] })]);
  assert.ok(loop.has("x") && loop.has("y"));
});

test("the layout puts the lead at the core, works on a ring, nodes outward along their arm", () => {
  const sessions = new Map([
    ["s1", { id: "s1", state: "working", work: "a", node: "n1" }],
    ["s9", { id: "s9", state: "ready", agent: "claude", title: "Loose" }],
  ]);
  const works = new Map([
    ["a", work("a", [node("n1", "working", { session: "s1" }), node("n2", "waiting", { depends_on: ["n1"] })])],
    ["b", work("b", [node("n1", "waiting")], { created_at: 2 })],
    ["old", work("old", [], { status: "done", updated_at: 5 })],
    ["draft", work("draft", [], { status: "drafting" })],
  ]);
  const { items, links } = layoutCenter({ works, sessions, thinking: true });
  const by = Object.fromEntries(items.map((i) => [i.id, i]));
  assert.equal(by.core.glow, "working");
  assert.equal(by["w:draft"].glow, "you", "a drafted work waits for your Start");
  assert.equal(by["w:draft"].draft, true);
  // First work at the top of the ring.
  assert.ok(Math.abs(by["w:a"].x) < 1e-6 && Math.abs(by["w:a"].y + RING.works) < 1e-6);
  // Its nodes lie beyond it, the dependent one further out.
  const r = (it) => Math.hypot(it.x, it.y);
  assert.ok(r(by["n:a:n1"]) > RING.works && r(by["n:a:n2"]) > r(by["n:a:n1"]));
  assert.equal(by["n:a:n1"].href, "#/s/s1");
  assert.equal(by["n:a:n2"].href, "#/w/a");
  // What the driver points at when each is selected.
  assert.deepEqual(by["w:a"].about, { work: "a" });
  assert.deepEqual(by["n:a:n1"].about, { work: "a", node: "n1", session: "s1" });
  assert.deepEqual(by["n:a:n2"].about, { work: "a", node: "n2" });
  assert.deepEqual(by["s:s9"].about, { session: "s9" });
  assert.deepEqual(by["p:old"].about, { work: "old" });
  assert.equal(by.core.about, undefined);
  assert.equal(by["s:s9"].glow, "you");
  assert.ok(Math.abs(r(by["s:s9"]) - RING.sessions) < 1e-6);
  assert.equal(by["p:old"].kind, "past");
  assert.ok(Math.abs(r(by["p:old"]) - RING.past) < 1e-6);
  assert.ok(links.some((l) => l.from === "n:a:n1" && l.to === "n:a:n2" && l.kind === "dep"));
  assert.ok(links.some((l) => l.from === "core" && l.to === "w:b" && l.kind === "arm"));
  const counts = centerCounts(items);
  assert.deepEqual(counts, { works: 3, you: 2, working: 1, failed: 0, past: 1 });
  assert.deepEqual(workCluster(items, "a").map((i) => i.id).sort(), ["n:a:n1", "n:a:n2", "w:a"]);
});

test("only the newest finished works stay on the outer ring", () => {
  const works = Array.from({ length: MAX_PAST + 5 }, (_, i) => work(`p${i}`, [], { status: "done", updated_at: i }));
  const { items } = layoutCenter({ works, sessions: new Map() });
  const past = items.filter((i) => i.kind === "past");
  assert.equal(past.length, MAX_PAST);
  assert.ok(!past.some((p) => p.id === "p:p0"));
});

test("hits prefer the smallest item, cameras fit the box, arrows find neighbours", () => {
  const items = [
    { id: "big", x: 0, y: 0, r: 30 },
    { id: "small", x: 10, y: 0, r: 8 },
    { id: "east", x: 200, y: 10, r: 8 },
    { id: "north", x: 0, y: -200, r: 8 },
  ];
  assert.equal(hitTest(items, 10, 0).id, "small");
  assert.equal(hitTest(items, 500, 500), null);
  const cam = fitCamera(boundsOf(items, 0), 400, 400);
  assert.ok(cam.zoom > 0 && cam.zoom <= 2.4);
  assert.equal(nearestInDirection(items, "big", "right"), "small");
  assert.equal(nearestInDirection(items, "small", "right"), "east");
  assert.equal(nearestInDirection(items, "big", "up"), "north");
  assert.equal(nearestInDirection(items, "north", "up"), null);
});
