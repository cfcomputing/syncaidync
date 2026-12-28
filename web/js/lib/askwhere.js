// Where new works from Ask run: the lead's default, or a workspace picked in the dialog.
// Pure functions only, so they can be tested with node --test.

/** How many recent repositories the picker lists. */
export const MAX_REPOS = 8;

/**
 * A choice kept between visits.
 * @typedef {{ mode: "auto" } | { mode: "scratch" } | { mode: "worktree", path: string, base?: string } | { mode: "folder", path: string }} WhereChoice
 */

/** @returns {WhereChoice} */
export function normalizeChoice(v) {
  if (!v || typeof v !== "object") return { mode: "auto" };
  if (v.mode === "scratch") return { mode: "scratch" };
  if ((v.mode === "worktree" || v.mode === "folder") && typeof v.path === "string" && v.path.trim()) {
    const c = { mode: v.mode, path: v.path.trim() };
    if (c.mode === "worktree" && typeof v.base === "string" && v.base.trim()) c.base = v.base.trim();
    return c;
  }
  return { mode: "auto" };
}

/** The value of a choice in the picker's select. The base branch is not part of it. */
export function choiceValue(choice) {
  const c = normalizeChoice(choice);
  return c.mode === "worktree" || c.mode === "folder" ? `${c.mode}:${c.path}` : c.mode;
}

/** Read a select value back into a choice. "other" is not a choice by itself. */
export function choiceFromValue(value) {
  const v = String(value || "");
  const at = v.indexOf(":");
  if (at > 0) return normalizeChoice({ mode: v.slice(0, at), path: v.slice(at + 1) });
  return normalizeChoice({ mode: v });
}

/**
 * The workspace sent with an ask, or null to let the lead decide. A null base starts from what
 * the repository has checked out.
 * @returns {null | { kind: "scratch" } | { kind: "worktree", repo: string, base: string | null } | { kind: "folder", path: string }}
 */
export function workspaceFor(choice) {
  const c = normalizeChoice(choice);
  if (c.mode === "scratch") return { kind: "scratch" };
  if (c.mode === "worktree") return { kind: "worktree", repo: c.path, base: c.base || null };
  if (c.mode === "folder") return { kind: "folder", path: c.path };
  return null;
}

/** The last part of a path, for short labels. */
export function baseName(path) {
  const parts = String(path || "").replace(/\/+$/, "").split("/");
  return parts[parts.length - 1] || String(path || "");
}

/** A workspace in a few words, for the picker. */
export function describeWorkspace(ws) {
  if (!ws || ws.kind === "scratch") return "Scratch folder";
  if (ws.kind === "worktree") return `New worktree · ${baseName(ws.repo)}`;
  if (ws.kind === "folder") return `Existing folder · ${baseName(ws.path)}`;
  return "Scratch folder";
}

/** The folder's name in one word, for tight spots: "app", "notes", "scratch". */
export function placeName(ws) {
  return baseName(ws?.kind === "worktree" ? ws.repo : ws?.kind === "folder" ? ws.path : "") || "scratch";
}

/** Where a work runs, with the whole path. */
export function placeText(ws) {
  if (ws?.kind === "worktree") return `a new worktree of ${ws.repo}${ws.base ? ` from ${ws.base}` : ""}`;
  if (ws?.kind === "folder") return String(ws.path || "");
  return "a new scratch folder";
}

/**
 * Options for the picker: the lead's default first, then a scratch folder, recent repositories
 * as new worktrees, and the remembered choice if it is not among them.
 * @param {{ path: string, name?: string }[]} repos
 * @param {object | null} leadDefault the lead's default workspace from Settings
 * @param {WhereChoice} current
 * @returns {{ value: string, label: string, group?: string }[]}
 */
export function whereOptions(repos, leadDefault, current) {
  const out = [
    { value: "auto", label: `Lead decides (default: ${describeWorkspace(leadDefault)})` },
    { value: "scratch", label: "Scratch folder" },
  ];
  const c = normalizeChoice(current);
  const from = (path) => (c.base && c.path === path ? ` from ${c.base}` : "");
  const seen = new Set();
  for (const r of (repos || []).slice(0, MAX_REPOS)) {
    if (!r || typeof r.path !== "string" || seen.has(r.path)) continue;
    seen.add(r.path);
    out.push({ value: `worktree:${r.path}`, label: `New worktree · ${r.name || baseName(r.path)}${from(r.path)}`, group: "Recent repositories" });
  }
  if (c.mode === "worktree" && !seen.has(c.path)) {
    out.push({ value: choiceValue(c), label: `New worktree · ${baseName(c.path)}${from(c.path)}`, group: "Recent repositories" });
  }
  if (c.mode === "folder") {
    out.push({ value: choiceValue(c), label: `Existing folder · ${baseName(c.path)}`, group: "Recent repositories" });
  }
  out.push({ value: "other", label: "Browse repositories and folders…" });
  return out;
}

/** Show a path under a home folder as ~/…, the way people type it. */
export function shortPath(path) {
  return String(path || "").replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)/, "~");
}

/**
 * The line under the picker that says where the work will land.
 * @param {WhereChoice} choice
 * @param {object | null} leadDefault
 * @param {string} home SyncAiDync's home folder
 */
export function whereHint(choice, leadDefault, home) {
  const c = normalizeChoice(choice);
  const scratchAt = home ? `${shortPath(String(home).replace(/\/+$/, ""))}/scratch/` : "the scratch folder";
  const ws = c.mode === "auto" ? leadDefault || { kind: "scratch" } : workspaceFor(c);
  // A default, whoever set it: a folder named in the message goes first.
  const lead = "Unless you name another folder, new works run in ";
  return lead + (ws.kind === "worktree" || ws.kind === "folder" ? placeText(ws) : `a new folder under ${scratchAt}`);
}
