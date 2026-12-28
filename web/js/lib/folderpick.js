// The words and rules of the folder picker (dync-folder-picker).
// Pure functions only, so they can be tested with node --test.

/** How many repositories the filter lists at once. */
export const MAX_MATCHES = 40;

/**
 * Repositories whose name or path holds what was typed. A path picked from the list matches
 * all of them, so opening the list again shows the others too.
 * @param {{ path: string, name: string }[]} repos
 * @param {string} typed
 */
export function matchRepos(repos, typed) {
  const q = String(typed || "").trim().toLowerCase();
  const all = repos || [];
  const picked = all.some((r) => r.path.toLowerCase() === q);
  return all
    .filter((r) => !q || picked || r.name.toLowerCase().includes(q) || r.path.toLowerCase().includes(q))
    .slice(0, MAX_MATCHES);
}

/** Whether typed text is a path by itself, rather than a filter for repository names. */
export function looksLikePath(typed) {
  return /^(\/|~(\/|$))/.test(String(typed || "").trim());
}

/**
 * The line under the folder list.
 * @param {{ kind: string, path: string, count: number, truncated?: boolean, isRepo?: boolean,
 *   action: string, repoNote: string }} at `action` is the word on the button that takes the path
 */
export function folderStatus({ kind, path, count, truncated, isRepo, action, repoNote }) {
  const cut = truncated ? `Showing the first ${count} folders.` : "";
  if (kind === "worktree") {
    const says = !path
      ? count
        ? "Pick a root, then open a git repository."
        : "No folder roots found."
      : isRepo
        ? `Git repository. ${repoNote}`
        : count
          ? "Not a git repository. Open the folder that holds one."
          : "Not a git repository, and it has no subfolders. Go up to look elsewhere.";
    return [says, cut].filter(Boolean).join(" ");
  }
  if (!count) return path ? `No subfolders here. ${action} takes this folder.` : "No folder roots found.";
  if (cut) return cut;
  return path
    ? `Click a folder to open it. ${action} takes the path above.`
    : `Pick a root, then browse. ${action} takes the path above.`;
}

/** The line under the folder list when a folder could not be listed. */
export function folderProblem(message, action) {
  const m = String(message || "").trim() || "Could not list folders.";
  return `${/[.!?]$/.test(m) ? m : `${m}.`} You can still press ${action} with the typed path, or go up to browse.`;
}

/**
 * Where the arrow keys move in a list, or -1 when the key does not move.
 * @param {string} key
 * @param {number} index the row that has focus
 * @param {number} count
 */
export function stepRow(key, index, count) {
  if (!count) return -1;
  if (key === "ArrowDown") return Math.min(index + 1, count - 1);
  if (key === "ArrowUp") return Math.max(index - 1, 0);
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return -1;
}
