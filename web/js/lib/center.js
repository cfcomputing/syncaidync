// The command center: the lead at the core, each work an arm with its nodes clustered at the
// end, finished works on a dim outer ring, and plain sessions orbiting close to the core.
// Pure functions only (no DOM), so layout and state can be tested with node --test.

import { isDraftWork, isPastWork, nodeStatusLabel, pastLabel, workEndedAt, workStatusLabel } from "./work.js";
import { nodeWaitLabel } from "./nodewait.js";
import { needsYou } from "./queue.js";
import { stateLabel } from "./labels.js";

/** Rings, in world units. The camera scales them to the screen. */
export const RING = { sessions: 150, works: 420, past: 780 };
/** At most this many finished works sit on the outer ring, newest first. */
export const MAX_PAST = 24;
const NODE_STEP = 64;
const NODE_SPREAD = 54;

/**
 * How a thing on the map glows.
 * - `you`: needs you (blocked, ready for you, checks to tick, a gate)
 * - `working`: an agent is in a turn
 * - `failed`: a node failed
 * - `done`: frozen node, finished work, ended session
 * - `idle`: waiting to start, or launching
 * @typedef {"you"|"working"|"failed"|"done"|"idle"} Glow
 */

/** The glow of a work node, from its status and its session. */
export function nodeGlow(node, session) {
  if (!node) return "idle";
  if (node.status === "failed") return "failed";
  if (node.status === "frozen" || node.status === "dropped") return "done";
  if (session && nodeWaitLabel(session)) return "you";
  if (node.status === "working") return session?.state === "ended" ? "idle" : "working";
  return "idle";
}

/** The glow of a session that belongs to no work. */
export function sessionGlow(session) {
  if (!session) return "idle";
  if (session.state === "ended") return "done";
  if (!session.snoozed && needsYou(session)) return "you";
  if (session.state === "working") return "working";
  return "idle";
}

const GLOW_RANK = { you: 4, failed: 3, working: 2, idle: 1, done: 0 };

/** The strongest glow among a work's nodes, with a pending gate counting as needing you. */
export function workGlow(work, sessions) {
  if (!work) return "idle";
  if (isPastWork(work)) return "done";
  if (isDraftWork(work) || (work.gates || []).length) return "you";
  const glows = (work.nodes || [])
    .filter((n) => n.status !== "dropped")
    .map((n) => nodeGlow(n, n.session ? sessions?.get?.(n.session) : null));
  if (!glows.length) return "idle";
  // Every node frozen: the work is as good as done.
  if (glows.every((g) => g === "done")) return "done";
  return glows.reduce((best, g) => (GLOW_RANK[g] > GLOW_RANK[best] ? g : best), "idle");
}

/** Depth of each node from the work's roots, following depends_on. Loops count once. */
export function nodeDepths(nodes) {
  const byId = new Map((nodes || []).map((n) => [n.id, n]));
  const depth = new Map();
  const visiting = new Set();
  const walk = (id) => {
    if (depth.has(id)) return depth.get(id);
    if (visiting.has(id)) return 0;
    visiting.add(id);
    const deps = (byId.get(id)?.depends_on || []).filter((d) => byId.has(d));
    const d = deps.length ? Math.max(...deps.map(walk)) + 1 : 0;
    visiting.delete(id);
    depth.set(id, d);
    return d;
  };
  for (const n of nodes || []) walk(n.id);
  return depth;
}

const polar = (r, a) => ({ x: Math.cos(a) * r, y: Math.sin(a) * r });

/** Evenly spaced angles starting at the top, going clockwise. */
function angles(count, offset = 0) {
  return Array.from({ length: count }, (_, i) => -Math.PI / 2 + offset + (i * 2 * Math.PI) / Math.max(count, 1));
}

/**
 * @typedef {{
 *   id: string, kind: "core"|"work"|"node"|"session"|"past",
 *   x: number, y: number, r: number, glow: Glow, label: string, detail: string,
 *   href: string|null, work?: string, draft?: boolean, angle?: number,
 *   about?: { work?: string, node?: string, session?: string },
 * }} Item
 * @typedef {{ from: string, to: string, kind: "arm"|"dep"|"orbit"|"past" }} Link
 */

/**
 * Lay out the whole center.
 * @param {{ works: Map<string, any>|any[], sessions: Map<string, any>, thinking?: boolean }} input
 * @returns {{ items: Item[], links: Link[] }}
 */
export function layoutCenter({ works, sessions, thinking = false }) {
  const all = [...(works?.values?.() || works || [])];
  const sess = sessions instanceof Map ? sessions : new Map();
  const live = all
    .filter((w) => !isPastWork(w))
    .sort((a, b) => (a.created_at || 0) - (b.created_at || 0) || String(a.id).localeCompare(String(b.id)));
  const past = all
    .filter(isPastWork)
    .sort((a, b) => workEndedAt(b) - workEndedAt(a))
    .slice(0, MAX_PAST);
  const plain = [...sess.values()]
    .filter((s) => !s.work && !s.archived)
    .sort((a, b) => (a.created_at || 0) - (b.created_at || 0) || String(a.id).localeCompare(String(b.id)));

  /** @type {Item[]} */
  const items = [
    {
      id: "core",
      kind: "core",
      x: 0,
      y: 0,
      r: 46,
      glow: thinking ? "working" : "idle",
      label: "Lead",
      detail: thinking ? "Thinking…" : "Click to ask the lead",
      href: null,
    },
  ];
  /** @type {Link[]} */
  const links = [];

  angles(live.length).forEach((a, i) => {
    const w = live[i];
    const wid = `w:${w.id}`;
    const at = polar(RING.works, a);
    const nodes = (w.nodes || []).filter((n) => n.status !== "dropped");
    const glow = workGlow(w, sess);
    const frozen = nodes.filter((n) => n.status === "frozen").length;
    items.push({
      id: wid,
      kind: "work",
      ...at,
      r: 26,
      glow,
      label: w.title || "Work",
      detail: isDraftWork(w)
        ? `Waits for your Start · ${nodes.length} node${nodes.length === 1 ? "" : "s"}`
        : `${workStatusLabel(w.status)} · ${frozen}/${nodes.length} frozen`,
      href: `#/w/${encodeURIComponent(w.id)}`,
      work: w.id,
      about: { work: w.id },
      draft: isDraftWork(w),
      angle: a,
    });
    links.push({ from: "core", to: wid, kind: "arm" });

    // Nodes fan out past the work along its arm: depth moves outward, siblings spread sideways.
    const depth = nodeDepths(nodes);
    const layers = new Map();
    for (const n of nodes) {
      const d = depth.get(n.id) || 0;
      if (!layers.has(d)) layers.set(d, []);
      layers.get(d).push(n);
    }
    const out = { x: Math.cos(a), y: Math.sin(a) };
    const side = { x: -out.y, y: out.x };
    for (const [d, layer] of layers) {
      layer.forEach((n, j) => {
        const along = 70 + d * NODE_STEP;
        const across = (j - (layer.length - 1) / 2) * NODE_SPREAD;
        const s = n.session ? sess.get(n.session) : null;
        const nid = `n:${w.id}:${n.id}`;
        items.push({
          id: nid,
          kind: "node",
          x: at.x + out.x * along + side.x * across,
          y: at.y + out.y * along + side.y * across,
          r: 11,
          glow: nodeGlow(n, s),
          label: n.title || n.id,
          detail: (s && nodeWaitLabel(s)) || nodeStatusLabel(n.status),
          href: s && !s.archived ? `#/s/${encodeURIComponent(s.id)}` : `#/w/${encodeURIComponent(w.id)}`,
          work: w.id,
          about: s ? { work: w.id, node: n.id, session: s.id } : { work: w.id, node: n.id },
        });
        const deps = (n.depends_on || []).filter((dep) => nodes.some((m) => m.id === dep));
        if (deps.length) for (const dep of deps) links.push({ from: `n:${w.id}:${dep}`, to: nid, kind: "dep" });
        else links.push({ from: wid, to: nid, kind: "dep" });
      });
    }
  });

  angles(plain.length, Math.PI / Math.max(plain.length, 1)).forEach((a, i) => {
    const s = plain[i];
    const sid = `s:${s.id}`;
    items.push({
      id: sid,
      kind: "session",
      ...polar(RING.sessions, a),
      r: 9,
      glow: sessionGlow(s),
      label: s.title || "Session",
      detail: stateLabel(s),
      href: `#/s/${encodeURIComponent(s.id)}`,
      about: { session: s.id },
    });
    links.push({ from: "core", to: sid, kind: "orbit" });
  });

  angles(past.length, Math.PI / 12).forEach((a, i) => {
    const w = past[i];
    const pid = `p:${w.id}`;
    items.push({
      id: pid,
      kind: "past",
      ...polar(RING.past, a),
      r: 8,
      glow: "done",
      label: w.title || "Work",
      detail: pastLabel(w),
      href: `#/w/${encodeURIComponent(w.id)}`,
      work: w.id,
      about: { work: w.id },
    });
    links.push({ from: "core", to: pid, kind: "past" });
  });

  return { items, links };
}

/** Counts for the heads-up line. */
export function centerCounts(items) {
  const out = { works: 0, you: 0, working: 0, failed: 0, past: 0 };
  for (const it of items || []) {
    if (it.kind === "work") out.works += 1;
    if (it.kind === "past") out.past += 1;
    if (it.kind === "work" && it.draft) out.you += 1;
    if (it.kind === "node" || it.kind === "session") {
      if (it.glow === "you") out.you += 1;
      if (it.glow === "working") out.working += 1;
      if (it.glow === "failed") out.failed += 1;
    }
  }
  return out;
}

/** The smallest box holding a set of items, padded. */
export function boundsOf(items, pad = 60) {
  if (!items?.length) return { x: -pad, y: -pad, w: pad * 2, h: pad * 2 };
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const it of items) {
    x0 = Math.min(x0, it.x - it.r);
    y0 = Math.min(y0, it.y - it.r);
    x1 = Math.max(x1, it.x + it.r);
    y1 = Math.max(y1, it.y + it.r);
  }
  return { x: x0 - pad, y: y0 - pad, w: x1 - x0 + pad * 2, h: y1 - y0 + pad * 2 };
}

/** The camera that fits a box into a viewport: center and zoom, zoom capped. */
export function fitCamera(box, width, height, maxZoom = 2.4) {
  const zoom = Math.min(maxZoom, Math.max(0.15, Math.min(width / box.w, height / box.h)));
  return { x: box.x + box.w / 2, y: box.y + box.h / 2, zoom };
}

/** The item under a world point, smallest first so nodes win over their work. */
export function hitTest(items, x, y, slop = 6) {
  let best = null;
  for (const it of items || []) {
    const d = Math.hypot(it.x - x, it.y - y);
    if (d <= it.r + slop && (!best || it.r < best.r)) best = it;
  }
  return best;
}

/** Items of one work: the work and its nodes. */
export function workCluster(items, workId) {
  return (items || []).filter((it) => it.work === workId && (it.kind === "work" || it.kind === "node"));
}

/**
 * The item to move to with an arrow key: the nearest one whose direction from here lies within
 * 60 degrees of the arrow.
 */
export function nearestInDirection(items, fromId, dir) {
  const from = (items || []).find((it) => it.id === fromId);
  if (!from) return null;
  const want = { right: 0, down: Math.PI / 2, left: Math.PI, up: -Math.PI / 2 }[dir];
  if (want === undefined) return null;
  let best = null;
  let bestScore = Infinity;
  for (const it of items) {
    if (it.id === fromId) continue;
    const dx = it.x - from.x;
    const dy = it.y - from.y;
    const dist = Math.hypot(dx, dy);
    if (!dist) continue;
    let off = Math.abs(Math.atan2(dy, dx) - want);
    if (off > Math.PI) off = 2 * Math.PI - off;
    if (off > Math.PI / 3) continue;
    const score = dist * (1 + off * 2);
    if (score < bestScore) {
      bestScore = score;
      best = it.id;
    }
  }
  return best;
}
