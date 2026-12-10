import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { edgeScrollDelta } from "../js/lib/drag.js";

const bounds = { left: 100, top: 50, right: 500, bottom: 450 };

describe("edgeScrollDelta", () => {
  it("is still in the middle of the viewport", () => {
    assert.deepEqual(edgeScrollDelta(300, 250, bounds), { dx: 0, dy: 0 });
  });

  it("is still just outside the 48px band", () => {
    assert.deepEqual(edgeScrollDelta(bounds.right - 60, 250, bounds), { dx: 0, dy: 0 });
  });

  it("scrolls toward the near edge, faster closer to it, capped at 24", () => {
    const mild = edgeScrollDelta(bounds.left + 40, 250, bounds);
    const hard = edgeScrollDelta(bounds.left + 4, 250, bounds);
    assert.ok(mild.dx < 0);
    assert.ok(hard.dx < mild.dx);
    assert.equal(mild.dy, 0);
    assert.ok(hard.dx >= -24);
  });

  it("scrolls right and down in the opposite corners", () => {
    const right = edgeScrollDelta(bounds.right - 10, 250, bounds);
    const down = edgeScrollDelta(300, bounds.bottom - 10, bounds);
    assert.ok(right.dx > 0);
    assert.ok(down.dy > 0);
  });
});
