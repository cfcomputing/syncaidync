import test from "node:test";
import assert from "node:assert/strict";
import {
  MAX_MATCHES,
  folderProblem,
  folderStatus,
  looksLikePath,
  matchRepos,
  stepRow,
} from "../js/lib/folderpick.js";

const repos = [
  { name: "app", path: "/code/app" },
  { name: "site", path: "/code/site" },
  { name: "tools", path: "/work/App-tools" },
];

test("repositories match by name or path, whatever the case", () => {
  assert.deepEqual(matchRepos(repos, "APP").map((r) => r.name), ["app", "tools"]);
  assert.deepEqual(matchRepos(repos, "/code/s").map((r) => r.name), ["site"]);
  assert.deepEqual(matchRepos(repos, "nothing"), []);
  assert.deepEqual(matchRepos(undefined, ""), []);
});

test("an empty filter or a picked repository lists all of them, up to the cap", () => {
  assert.equal(matchRepos(repos, "  ").length, 3);
  assert.equal(matchRepos(repos, "/code/app").length, 3);
  const many = Array.from({ length: MAX_MATCHES + 5 }, (_, i) => ({ name: `r${i}`, path: `/r${i}` }));
  assert.equal(matchRepos(many, "").length, MAX_MATCHES);
});

test("a path is told apart from a filter", () => {
  for (const p of ["/code/app", "~", "~/code", " /x "]) assert.equal(looksLikePath(p), true, p);
  for (const p of ["app", "", "~app", "code/app", null]) assert.equal(looksLikePath(p), false, String(p));
});

test("the line under the list says what a folder is good for", () => {
  const at = { kind: "folder", path: "/code", count: 2, action: "Use", repoNote: "" };
  assert.equal(folderStatus(at), "Click a folder to open it. Use takes the path above.");
  assert.equal(folderStatus({ ...at, count: 0 }), "No subfolders here. Use takes this folder.");
  assert.equal(folderStatus({ ...at, count: 400, truncated: true }), "Showing the first 400 folders.");
  assert.equal(folderStatus({ ...at, path: "" }), "Pick a root, then browse. Use takes the path above.");
  assert.equal(folderStatus({ ...at, path: "", count: 0 }), "No folder roots found.");
});

test("for a new worktree the line says whether the folder is a repository", () => {
  const at = { kind: "worktree", path: "/code/app", count: 1, action: "Start", repoNote: "Start makes a new worktree of it." };
  assert.equal(folderStatus({ ...at, isRepo: true }), "Git repository. Start makes a new worktree of it.");
  assert.equal(folderStatus({ ...at, isRepo: false }), "Not a git repository. Open the folder that holds one.");
  assert.match(folderStatus({ ...at, isRepo: false, count: 0 }), /no subfolders/);
  assert.match(folderStatus({ ...at, isRepo: false, count: 400, truncated: true }), /Not a git repository.*first 400/);
  assert.equal(folderStatus({ ...at, path: "" }), "Pick a root, then open a git repository.");
});

test("a folder that cannot be listed says why and what still works", () => {
  assert.equal(
    folderProblem("That folder does not exist.", "Use"),
    "That folder does not exist. You can still press Use with the typed path, or go up to browse.",
  );
  assert.match(folderProblem("Permission denied (os error 13)", "Start"), /^Permission denied \(os error 13\)\. You/);
  assert.match(folderProblem("", "Start"), /^Could not list folders\. /);
});

test("arrow keys, Home and End move within a list and stop at its ends", () => {
  assert.equal(stepRow("ArrowDown", -1, 3), 0);
  assert.equal(stepRow("ArrowDown", 2, 3), 2);
  assert.equal(stepRow("ArrowUp", 0, 3), 0);
  assert.equal(stepRow("Home", 2, 3), 0);
  assert.equal(stepRow("End", 0, 3), 2);
  assert.equal(stepRow("Enter", 0, 3), -1);
  assert.equal(stepRow("ArrowDown", 0, 0), -1);
});
