/** What the command center shows beside the conversation. Pure, so it can be tested. */

import { workGlow } from "./center.js";
import { isDraftWork, isPastWork } from "./work.js";

const list = (works) => (works instanceof Map ? [...works.values()] : [...(works || [])]);

/** Works on their way, the newest first. */
export function liveWorks(works) {
  return list(works)
    .filter((w) => !isPastWork(w))
    .sort((a, b) => (b.created_at || 0) - (a.created_at || 0) || String(a.id).localeCompare(String(b.id)));
}

/**
 * Pick what to show: a work's id, "all" for the map, or "" when there is nothing.
 * A work that just appeared comes first (you asked for it a moment ago), then what is already
 * showing, so the graph never changes under you. With neither: the work that needs you, else
 * the one that changed last.
 * @param {{ works: any, sessions?: Map<string, any>, asks?: { work?: string }[],
 *   current?: string, known?: Set<string> | null, busy?: boolean }} input `known` holds the
 *   works seen before, null on the first look; `busy` means you are typing in the graph
 */
export function chooseShown({ works, sessions, asks = [], current = "", known = null, busy = false }) {
  const live = liveWorks(works);
  const has = (id) => list(works).some((w) => w.id === id && w.status !== "dropped");
  if (busy && has(current)) return current;
  const fresh = known ? live.find((w) => !known.has(w.id)) : null;
  if (fresh) return fresh.id;
  if (current === "all" || (current && has(current))) return current;
  const needs = asks.map((a) => a.work).find((id) => live.some((w) => w.id === id));
  if (needs) return needs;
  const last = [...live].sort((a, b) => (b.updated_at || 0) - (a.updated_at || 0))[0];
  if (last) return last.id;
  return list(works).length || [...(sessions?.values?.() || [])].some((s) => !s.archived) ? "all" : "";
}

/** The tabs: live works, and the shown one when it has finished since. */
export function homeTabs(works, sessions, shown) {
  const live = liveWorks(works);
  const past = list(works).find((w) => w.id === shown && isPastWork(w));
  return [...(past ? [past] : []), ...live].map((w) => {
    const nodes = (w.nodes || []).filter((n) => n.status !== "dropped");
    const frozen = nodes.filter((n) => n.status === "frozen").length;
    return {
      id: w.id,
      title: w.title || "Work",
      glow: workGlow(w, sessions),
      detail: isDraftWork(w) ? "to start" : isPastWork(w) ? "finished" : `${frozen}/${nodes.length}`,
    };
  });
}
