import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parse, format } from "../js/lib/route.js";

const cases = [
  { hash: "#/board", route: { name: "board", id: null, tool: null, solo: false } },
  {
    hash: "#/s/abc",
    route: { name: "session", id: "abc", tool: null, solo: false },
  },
  {
    hash: "#/s/abc/terminal?solo=1",
    route: { name: "session", id: "abc", tool: "terminal", solo: true },
  },
  {
    hash: "#/s/abc/files",
    route: { name: "session", id: "abc", tool: "files", solo: false },
  },
  { hash: "#/pulls", route: { name: "pulls", id: null, tool: null, solo: false } },
  { hash: "#/journal", route: { name: "journal", id: null, tool: null, solo: false } },
  { hash: "#/", route: { name: "center", id: null, tool: null, solo: false } },
  {
    hash: "#/p/42",
    route: { name: "pull", id: "42", tool: null, solo: false },
  },
];

describe("route.parse / format", () => {
  for (const { hash, route } of cases) {
    it(`parses and formats ${hash}`, () => {
      assert.deepEqual(parse(hash), route);
      assert.equal(format(route), hash);
      assert.deepEqual(parse(format(route)), route);
    });
  }

  it("empty and bare hashes parse as the command center", () => {
    const home = { name: "center", id: null, tool: null, solo: false };
    assert.deepEqual(parse(""), home);
    assert.deepEqual(parse("#"), home);
    assert.equal(format(home), "#/");
  });

  it("junk hashes parse as the command center", () => {
    const home = { name: "center", id: null, tool: null, solo: false };
    assert.deepEqual(parse("#/nope"), home);
    assert.deepEqual(parse("#/s"), home);
    assert.deepEqual(parse("#/center"), home, "an older link");
    assert.deepEqual(parse("#/weird/path"), home);
  });
});
