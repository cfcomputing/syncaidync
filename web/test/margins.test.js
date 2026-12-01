import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  byStartLine,
  quoteLines,
  relocateMargin,
  relocateAll,
  placeMarginsOnSourceLines,
  groupMarginPlacements,
} from "../js/lib/margins.js";

describe("byStartLine", () => {
  it("groups by start", () => {
    const map = byStartLine([
      { id: "a", start: 3 },
      { id: "b", start: 3 },
      { id: "c", start: 10 },
    ]);
    assert.equal(map.get(3).length, 2);
    assert.equal(map.get(10).length, 1);
  });
});

describe("quoteLines", () => {
  it("takes inclusive 1-based range capped at 6 lines", () => {
    const text = ["a", "b", "c", "d", "e", "f", "g", "h"].join("\n");
    assert.equal(quoteLines(text, 2, 4), "b\nc\nd");
    assert.equal(quoteLines(text, 1, 20).split("\n").length, 6);
  });
});

describe("relocateMargin", () => {
  const text = ["keep", "fn foo() {", "  return 1;", "}", "end"].join("\n");

  it("stays ok when quote still at the same lines", () => {
    const r = relocateMargin(text, {
      start: 2,
      end: 3,
      quote: "fn foo() {\n  return 1;",
    });
    assert.equal(r.status, "ok");
    assert.equal(r.start, 2);
  });

  it("moves when the quote slid down", () => {
    const moved = ["intro", "keep", "fn foo() {", "  return 1;", "}", "end"].join(
      "\n",
    );
    const r = relocateMargin(moved, {
      start: 2,
      end: 3,
      quote: "fn foo() {\n  return 1;",
    });
    assert.equal(r.status, "moved");
    assert.equal(r.start, 3);
    assert.equal(r.end, 4);
  });

  it("marks outdated when the quote is gone", () => {
    const r = relocateMargin("nothing here\n", {
      start: 2,
      end: 3,
      quote: "fn foo() {\n  return 1;",
    });
    assert.equal(r.status, "outdated");
  });

  it("moves when only whitespace drifted", () => {
    const spaced = ["keep", "fn foo() {", "\treturn 1;", "}", "end"].join("\n");
    const r = relocateMargin(spaced, {
      start: 2,
      end: 3,
      quote: "fn foo() {\n  return 1;",
    });
    assert.equal(r.status, "ok");
    assert.equal(r.start, 2);
  });

  it("fuzzy-moves when a line was lightly edited", () => {
    const edited = ["keep", "fn foo() {", "  return 2;", "}", "end"].join("\n");
    const r = relocateMargin(edited, {
      start: 2,
      end: 3,
      quote: "fn foo() {\n  return 1;",
    });
    assert.equal(r.status, "moved");
    assert.equal(r.start, 2);
    assert.equal(r.end, 3);
  });

  it("stays outdated when two fuzzy hits tie", () => {
    const dup = [
      "fn foo() {",
      "  return 1;",
      "}",
      "fn foo() {",
      "  return 1;",
      "}",
    ].join("\n");
    const r = relocateMargin(dup, {
      start: 10,
      end: 11,
      quote: "fn foo() {\n  return 9;",
    });
    assert.equal(r.status, "outdated");
  });
});

describe("relocateMargin on long margins", () => {
  const text = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join("\n");
  const margin = {
    start: 8,
    end: 18,
    quote: quoteLines(text, 8, 18),
  };

  it("keeps the full range when the 6-line quote matches in place", () => {
    const r = relocateMargin(text, margin);
    assert.equal(r.status, "ok");
    assert.equal(r.start, 8);
    assert.equal(r.end, 18);
  });

  it("keeps the full range when the quote moves", () => {
    const shifted = `new 1\nnew 2\n${text}`;
    const r = relocateMargin(shifted, margin);
    assert.equal(r.status, "moved");
    assert.equal(r.start, 10);
    assert.equal(r.end, 20);
  });
});

describe("relocateAll", () => {
  it("collects moved entries", () => {
    const text = ["x", "target", "y"].join("\n");
    const { margins, moved } = relocateAll(text, [
      { id: "a", start: 1, end: 1, quote: "target" },
    ]);
    assert.equal(moved.length, 1);
    assert.equal(margins[0].start, 2);
    assert.equal(margins[0].status, "moved");
  });
});

describe("placeMarginsOnSourceLines", () => {
  it("covers blocks inside the margin range", () => {
    const placed = placeMarginsOnSourceLines([1, 5, 9, 14], [
      { id: "a", title: "A", start: 5, end: 10 },
    ]);
    assert.equal(placed.length, 1);
    assert.equal(placed[0].coverFrom, 5);
    assert.equal(placed[0].coverTo, 9);
  });

  it("falls back to the nearest prior block", () => {
    const placed = placeMarginsOnSourceLines([1, 8, 20], [
      { id: "b", title: "B", start: 12, end: 14 },
    ]);
    assert.equal(placed[0].coverFrom, 8);
    assert.equal(placed[0].coverTo, 8);
  });
});

describe("groupMarginPlacements", () => {
  it("stacks margins that share coverFrom", () => {
    const groups = groupMarginPlacements([
      { id: "a", coverFrom: 3, coverTo: 3 },
      { id: "b", coverFrom: 3, coverTo: 7 },
      { id: "c", coverFrom: 9, coverTo: 9 },
    ]);
    assert.equal(groups.length, 2);
    assert.equal(groups[0].coverTo, 7);
    assert.equal(groups[0].entries.length, 2);
  });
});
