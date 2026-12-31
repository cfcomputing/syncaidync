// The rules of Open folder (dync-open-folder).
// Pure functions only, so they can be tested with node --test.

/** How many recent folders the dialog offers. */
export const MAX_RECENT = 6;

function list(sessions) {
  return sessions instanceof Map ? [...sessions.values()] : [...(sessions || [])];
}

/** The last part of a path, to call a folder by. */
export function folderName(path) {
  const p = trimSlashes(path);
  return p.split("/").pop() || p || "Folder";
}

function trimSlashes(path) {
  const p = String(path || "").trim();
  return p.replace(/\/+$/, "") || (p ? "/" : "");
}

/** Why a new folder cannot have this name, or "" when it can. */
export function nameProblem(name) {
  if (name === "." || name === ".." || /[/\0]/.test(name)) return "Give the new folder a name without slashes.";
  if (name.toLowerCase() === ".git") return "A folder cannot be named .git.";
  return "";
}

/** The path to open: the folder itself, or a new folder inside it. */
export function targetPath(folder, name) {
  const at = trimSlashes(folder);
  if (!name) return at;
  return at === "/" ? `/${name}` : `${at}/${name}`;
}

/**
 * The session that already has this folder open: a plain shell in the folder itself, a running
 * one first, then the one used last.
 */
export function sessionFor(sessions, path) {
  const at = trimSlashes(path);
  return (
    list(sessions)
      .filter(
        (s) =>
          s?.agent === "shell" &&
          s.workspace?.kind === "folder" &&
          trimSlashes(s.workspace.path) === at &&
          !s.archived &&
          !s.work &&
          !s.pull,
      )
      .sort((a, b) => Number(!!b.live) - Number(!!a.live) || (b.updated_at || 0) - (a.updated_at || 0))[0] || null
  );
}

/** Folders that sessions ran in, the one used last first. */
export function recentFolders(sessions) {
  const seen = new Set();
  const out = [];
  const byUse = list(sessions)
    .filter((s) => s?.workspace?.kind === "folder" && s.workspace.path)
    .sort((a, b) => (b.updated_at || 0) - (a.updated_at || 0));
  for (const s of byUse) {
    const path = trimSlashes(s.workspace.path);
    if (seen.has(path)) continue;
    seen.add(path);
    out.push({ path, name: folderName(path) });
    if (out.length === MAX_RECENT) break;
  }
  return out;
}
