import test from "node:test";
import assert from "node:assert/strict";
import {
  choiceFromValue,
  choiceValue,
  describeWorkspace,
  normalizeChoice,
  placeName,
  placeText,
  whereHint,
  whereOptions,
  shortPath,
  workspaceFor,
} from "../js/lib/askwhere.js";

test("a bad or empty choice falls back to letting the lead decide", () => {
  assert.deepEqual(normalizeChoice(null), { mode: "auto" });
  assert.deepEqual(normalizeChoice({ mode: "worktree", path: "  " }), { mode: "auto" });
  assert.deepEqual(normalizeChoice({ mode: "elsewhere" }), { mode: "auto" });
  assert.deepEqual(normalizeChoice({ mode: "folder", path: " ~/notes " }), { mode: "folder", path: "~/notes" });
});

test("choices round-trip through the select value, paths with colons included", () => {
  for (const c of [
    { mode: "auto" },
    { mode: "scratch" },
    { mode: "worktree", path: "/code/app" },
    { mode: "folder", path: "/odd:name" },
  ]) {
    assert.deepEqual(choiceFromValue(choiceValue(c)), c);
  }
  assert.deepEqual(choiceFromValue("other"), { mode: "auto" });
});

test("only a picked choice sends a workspace", () => {
  assert.equal(workspaceFor({ mode: "auto" }), null);
  assert.deepEqual(workspaceFor({ mode: "scratch" }), { kind: "scratch" });
  assert.deepEqual(workspaceFor({ mode: "worktree", path: "/code/app" }), {
    kind: "worktree",
    repo: "/code/app",
    base: null,
  });
  assert.deepEqual(workspaceFor({ mode: "folder", path: "/notes" }), { kind: "folder", path: "/notes" });
});

test("options name the lead's default and list recent repositories once", () => {
  const repos = [
    { path: "/code/app", name: "app" },
    { path: "/code/app", name: "app" },
    { path: "/code/site", name: "site" },
  ];
  const opts = whereOptions(repos, { kind: "scratch" }, { mode: "folder", path: "/notes" });
  assert.equal(opts[0].label, "Lead decides (default: Scratch folder)");
  assert.deepEqual(
    opts.map((o) => o.value),
    ["auto", "scratch", "worktree:/code/app", "worktree:/code/site", "folder:/notes", "other"],
  );
  const kept = whereOptions([], null, { mode: "worktree", path: "/gone/repo" });
  assert.ok(kept.some((o) => o.value === "worktree:/gone/repo" && o.label === "New worktree · repo"));
  assert.equal(opts[2].label, "New worktree · app");
  assert.equal(describeWorkspace({ kind: "worktree", repo: "/code/app" }), "New worktree · app");
});

test("the hint says where work lands, with the scratch folder's real place", () => {
  assert.equal(
    whereHint({ mode: "auto" }, { kind: "scratch" }, "/Users/me/.syncaidync"),
    "Unless you name another folder, new works run in a new folder under ~/.syncaidync/scratch/",
  );
  assert.equal(
    whereHint({ mode: "worktree", path: "/code/app" }, { kind: "scratch" }, "/h"),
    "Unless you name another folder, new works run in a new worktree of /code/app",
  );
  assert.equal(whereHint({ mode: "folder", path: "/notes" }, null, ""), "Unless you name another folder, new works run in /notes");
  assert.equal(
    whereHint({ mode: "scratch" }, null, "/opt/dync"),
    "Unless you name another folder, new works run in a new folder under /opt/dync/scratch/",
  );
});

test("a work says where it runs, short and in full", () => {
  const cases = [
    [{ kind: "worktree", repo: "/code/app", base: "main" }, "app", "a new worktree of /code/app from main"],
    [{ kind: "worktree", repo: "/code/app/" , base: null }, "app", "a new worktree of /code/app/"],
    [{ kind: "folder", path: "/my notes" }, "my notes", "/my notes"],
    [{ kind: "scratch" }, "scratch", "a new scratch folder"],
    [undefined, "scratch", "a new scratch folder"],
  ];
  for (const [ws, short, full] of cases) {
    assert.equal(placeName(ws), short);
    assert.equal(placeText(ws), full);
  }
});

test("paths under a home folder read as ~/", () => {
  assert.equal(shortPath("/Users/me/.syncaidync"), "~/.syncaidync");
  assert.equal(shortPath("/home/me"), "~");
  assert.equal(shortPath("/Users/me2x/a"), "~/a");
  assert.equal(shortPath("/opt/Users/me/a"), "/opt/Users/me/a");
});

test("a new worktree keeps a picked base branch, and sends null without one", () => {
  const c = { mode: "worktree", path: "/code/app", base: " release " };
  assert.deepEqual(normalizeChoice(c), { mode: "worktree", path: "/code/app", base: "release" });
  assert.deepEqual(normalizeChoice({ ...c, base: "  " }), { mode: "worktree", path: "/code/app" });
  assert.deepEqual(normalizeChoice({ mode: "folder", path: "/x", base: "main" }), { mode: "folder", path: "/x" });
  assert.deepEqual(workspaceFor(c), { kind: "worktree", repo: "/code/app", base: "release" });
  assert.equal(workspaceFor({ mode: "worktree", path: "/code/app" }).base, null);
  assert.equal(choiceValue(c), "worktree:/code/app");
  const label = (repos) =>
    whereOptions(repos, null, c).find((o) => o.value === "worktree:/code/app").label;
  assert.equal(label([{ path: "/code/app", name: "app" }]), "New worktree · app from release");
  assert.equal(label([]), "New worktree · app from release");
  assert.equal(whereHint(c, null, ""), "Unless you name another folder, new works run in a new worktree of /code/app from release");
});
