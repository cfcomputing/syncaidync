/** Pure helpers for the driver: what it points at, and how that reads. */

const KEYS = ["work", "node", "session"];

/**
 * Keep only string ids, and only when there is something to point at. A node needs its work.
 * @param {any} about
 * @returns {{ work?: string, node?: string, session?: string } | null}
 */
export function normalizeAbout(about) {
  if (!about || typeof about !== "object") return null;
  const out = {};
  for (const k of KEYS) {
    const v = typeof about[k] === "string" ? about[k].trim() : "";
    if (v) out[k] = v;
  }
  if (out.node && !out.work) delete out.node;
  return Object.keys(out).length ? out : null;
}

/** True when two targets point at the same thing. */
export function sameAbout(a, b) {
  const x = normalizeAbout(a);
  const y = normalizeAbout(b);
  if (!x || !y) return !x && !y;
  return KEYS.every((k) => (x[k] || "") === (y[k] || ""));
}

/**
 * How the target reads in the prompt: the session's title, else the node's, else the work's,
 * with what holds it. Null when the target is gone from the board.
 * @param {{ work?: string, node?: string, session?: string } | null} about
 * @param {Map<string, any>} works
 * @param {Map<string, any>} sessions
 * @returns {{ name: string, within: string } | null}
 */
export function aboutLabel(about, works, sessions) {
  const a = normalizeAbout(about);
  if (!a) return null;
  const work = a.work ? works.get(a.work) : null;
  if (a.work && !work) return null;
  const node = a.node ? (work?.nodes || []).find((n) => n.id === a.node) : null;
  if (a.node && !node) return null;
  if (a.session) {
    const s = sessions.get(a.session);
    if (!s) return null;
    return { name: s.title || "Session", within: work ? work.title || "Work" : "" };
  }
  if (node) return { name: node.title || node.id, within: work.title || "Work" };
  return { name: work.title || "Work", within: "" };
}
