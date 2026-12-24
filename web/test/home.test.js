import assert from "node:assert/strict";
import test from "node:test";
import { chooseShown, homeTabs, liveWorks } from "../js/lib/home.js";

const w = (id, extra = {}) => ({ id, title: id, status: "running", created_at: 1, updated_at: 1, nodes: [], ...extra });

test("the graph shown does not change under you", () => {
  const works = [w("a", { created_at: 1, updated_at: 9 }), w("b", { created_at: 2, updated_at: 3 })];
  const known = new Set(["a", "b"]);
  assert.equal(chooseShown({ works }), "a", "the one that changed last");
  assert.equal(chooseShown({ works, asks: [{ work: "gone" }, { work: "b" }] }), "b", "the one that needs you");
  assert.equal(chooseShown({ works, current: "b", known, asks: [{ work: "a" }] }), "b");
  assert.equal(chooseShown({ works, current: "all", known }), "all");
  const done = [w("a", { status: "done", merged_at: 5 }), works[1]];
  assert.equal(chooseShown({ works: done, current: "a", known }), "a", "stays when it finishes");
  assert.equal(chooseShown({ works: [w("a", { status: "dropped" }), works[1]], current: "a", known }), "b");
});

test("a work that just appeared is shown, unless you are typing in the graph", () => {
  const works = [w("a"), w("new", { status: "drafting", created_at: 5 })];
  const known = new Set(["a"]);
  assert.equal(chooseShown({ works, current: "a", known }), "new");
  assert.equal(chooseShown({ works, current: "all", known }), "new");
  assert.equal(chooseShown({ works, current: "a", known, busy: true }), "a");
  assert.equal(chooseShown({ works, current: "a", known: null }), "a", "nothing is new on the first look");
});

test("with no work on its way there is the map, or nothing", () => {
  assert.equal(chooseShown({ works: [] }), "");
  assert.equal(chooseShown({ works: [], sessions: new Map([["s", { id: "s" }]]) }), "all");
  assert.equal(chooseShown({ works: [], sessions: new Map([["s", { id: "s", archived: true }]]) }), "");
  assert.equal(chooseShown({ works: [w("a", { status: "done", merged_at: 5 })] }), "all");
});

test("tabs list works on their way, newest first, and the one you watched finish", () => {
  const nodes = [{ id: "n1", status: "frozen" }, { id: "n2", status: "waiting" }, { id: "n3", status: "dropped" }];
  const works = new Map([w("a", { nodes }), w("d", { status: "drafting", created_at: 4 }), w("z", { status: "done", merged_at: 5 })].map((x) => [x.id, x]));
  assert.deepEqual(liveWorks(works).map((x) => x.id), ["d", "a"]);
  const tabs = homeTabs(works, new Map(), "z");
  assert.deepEqual(tabs.map((t) => [t.id, t.detail]), [["z", "finished"], ["d", "to start"], ["a", "1/2"]]);
  assert.equal(tabs[1].glow, "you");
  assert.equal(homeTabs(works, new Map(), "a").length, 2);
});
