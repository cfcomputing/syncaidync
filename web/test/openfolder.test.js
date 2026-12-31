import test from "node:test";
import assert from "node:assert/strict";
import { MAX_RECENT, folderName, nameProblem, recentFolders, sessionFor, targetPath } from "../js/lib/openfolder.js";

const shell = (id, path, more = {}) => ({
  id,
  agent: "shell",
  live: true,
  updated_at: 1,
  workspace: { kind: "folder", path },
  ...more,
});

test("a folder goes by its last part", () => {
  assert.equal(folderName("/code/app"), "app");
  assert.equal(folderName("/code/app/"), "app");
  assert.equal(folderName("/"), "/");
});

test("a new folder goes inside the picked one", () => {
  assert.equal(targetPath("/code/", ""), "/code");
  assert.equal(targetPath("/code/", "new app"), "/code/new app");
  assert.equal(targetPath("/", "x"), "/x");
  assert.equal(targetPath("", ""), "");
});

test("a new folder's name is one plain name", () => {
  for (const ok of ["", "app", "my app", ".config", "a..b"]) assert.equal(nameProblem(ok), "", ok);
  for (const bad of [".", "..", "a/b", "/a", ".git", ".GIT", "a\0"]) assert.notEqual(nameProblem(bad), "", bad);
});

test("an open folder is found again, a running session first", () => {
  const sessions = new Map(
    [
      shell("ended", "/code/app", { live: false, updated_at: 9 }),
      shell("live", "/code/app/", { updated_at: 2 }),
      shell("other", "/code"),
    ].map((s) => [s.id, s]),
  );
  assert.equal(sessionFor(sessions, "/code/app").id, "live");
  sessions.delete("live");
  assert.equal(sessionFor(sessions, "/code/app").id, "ended");
  assert.equal(sessionFor(sessions, "/code/none"), null);
});

test("agents, archived sessions, scratch folders, works and pulls are not an open folder", () => {
  const not = [
    shell("a", "/x", { agent: "claude" }),
    shell("b", "/x", { archived: true }),
    shell("c", "/x", { work: "w1" }),
    shell("d", "/x", { pull: "p1" }),
    shell("e", "/x", { workspace: { kind: "scratch", path: "/x" } }),
  ];
  assert.equal(sessionFor(not, "/x"), null);
});

test("recent folders are listed once, the last used first, up to the cap", () => {
  const sessions = [
    shell("a", "/one", { updated_at: 1 }),
    shell("b", "/two", { updated_at: 3, agent: "claude" }),
    shell("c", "/one/", { updated_at: 5 }),
    shell("d", "/s", { updated_at: 9, workspace: { kind: "scratch", path: "/s" } }),
  ];
  assert.deepEqual(recentFolders(sessions), [
    { path: "/one", name: "one" },
    { path: "/two", name: "two" },
  ]);
  const many = Array.from({ length: MAX_RECENT + 3 }, (_, i) => shell(`${i}`, `/f${i}`));
  assert.equal(recentFolders(many).length, MAX_RECENT);
  assert.deepEqual(recentFolders(undefined), []);
});
