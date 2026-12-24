/** Pure helpers for work graphs. */

const NODE_STATUS = {
  waiting: "Waiting",
  ready: "Ready",
  working: "Working",
  frozen: "Frozen",
  failed: "Failed",
  dropped: "Dropped",
};

const WORK_STATUS = {
  drafting: "Drafting",
  running: "Running",
  gated: "Gated",
  done: "Done",
  dropped: "Dropped",
};

const GATE_CLASS = {
  one_click: "One-click undo",
  cleanup: "Cleanup undo",
  no_undo: "No undo",
};

export function nodeStatusLabel(status) {
  return NODE_STATUS[status] || status || "";
}

export function workStatusLabel(status) {
  return WORK_STATUS[status] || status || "";
}

export function gateClassLabel(cls) {
  return GATE_CLASS[cls] || cls || "";
}

/** Waiting / ready / failed nodes can be removed or rewired on a live work. */
export function topologyEditable(status) {
  return status === "waiting" || status === "ready" || status === "failed";
}

export function workTopologyEditable(status) {
  return status === "drafting" || status === "running" || status === "gated" || status === "done";
}

/** Nodes that can start: waiting with every dependency frozen (or no deps). */
export function readyNodeIds(work) {
  if (!work?.nodes) return [];
  const frozen = new Set(
    work.nodes.filter((n) => n.status === "frozen").map((n) => n.id),
  );
  return work.nodes
    .filter(
      (n) =>
        n.status === "waiting" &&
        (n.depends_on || []).every((d) => frozen.has(d)),
    )
    .map((n) => n.id);
}

export function pendingGates(work) {
  return Array.isArray(work?.gates) ? work.gates.slice() : [];
}

/** When a work's oldest pending gate opened (how long it has waited for you). */
export function gateWaitingSince(work) {
  const at = pendingGates(work).map((g) => g.at ?? 0);
  return at.length ? Math.min(...at) : (work?.updated_at ?? 0);
}

/** Works that belong in Your move (pending gates), the longest-waiting first. */
export function gatedWorks(works) {
  const list = asList(works);
  return list
    .filter((w) => pendingGates(w).length > 0 && w.status !== "dropped")
    .sort((a, b) => gateWaitingSince(a) - gateWaitingSince(b));
}

/** A drafted work: its graph is saved and nothing runs until you press Start. */
export function isDraftWork(work) {
  return work?.status === "drafting";
}

/** Drafted works waiting for your Start, the oldest first. */
export function draftWorks(works) {
  return asList(works)
    .filter(isDraftWork)
    .sort((a, b) => (a.created_at ?? 0) - (b.created_at ?? 0));
}

/**
 * The change to send for one edited field of a node, or null for a field that is not one.
 * @param {string} name
 * @param {string} value
 * @param {string[]} [checked] ids ticked under "Depends on"
 */
export function editFromField(name, value, checked = []) {
  if (name === "done_when") {
    return { done_when: String(value).split("\n").map((l) => l.trim()).filter(Boolean) };
  }
  if (name === "depends_on") return { depends_on: checked };
  if (["title", "kind", "agent", "goal", "brief"].includes(name)) return { [name]: value };
  return null;
}

/** The strictest pending gate class on a work, for its Your-move label. */
export function strictestGate(work) {
  const order = ["no_undo", "cleanup", "one_click"];
  const classes = pendingGates(work).map((g) => g.class);
  return order.find((c) => classes.includes(c)) || null;
}

/** Counts of live (not dropped) nodes by status, plus the total. */
export function nodeCounts(work) {
  const out = { total: 0, waiting: 0, ready: 0, working: 0, frozen: 0, failed: 0 };
  for (const n of work?.nodes || []) {
    if (n.status === "dropped") continue;
    out.total += 1;
    if (n.status in out) out[n.status] += 1;
  }
  return out;
}

/** A node that needs Retry: it failed, or it was left ready with no session. */
export function nodeNeedsRetry(node) {
  return node?.status === "failed" || (node?.status === "ready" && !node?.session);
}

/**
 * Turn "Done when" lines into criteria, keeping each line's old id by position so checks that
 * point at it stay linked; checks whose criterion is gone are dropped.
 * @returns {{ criteria: {id:string,text:string}[], checks: object[] }}
 */
export function criteriaFromLines(text, goal) {
  const lines = String(text || "")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  const old = goal?.criteria || [];
  const used = new Set();
  const criteria = lines.map((line, i) => {
    let id = old[i]?.id;
    if (!id || used.has(id)) {
      let n = i + 1;
      while (used.has(`k${n}`) || old.some((c, j) => j !== i && c.id === `k${n}`)) n += 1;
      id = `k${n}`;
    }
    used.add(id);
    return { id, text: line };
  });
  const checks = (goal?.checks || []).filter((c) => used.has(c.criterion));
  return { criteria, checks };
}

export function queueWithGates(sessions, works) {
  const sessionItems = (sessions || []).map((s) => ({
    kind: "session",
    id: s.id,
    at: s.state_since ?? 0,
    blocked: s.state === "blocked",
    session: s,
  }));
  const workItems = gatedWorks(works).map((w) => ({
    kind: "work",
    id: w.id,
    at: gateWaitingSince(w),
    blocked: false,
    work: w,
  }));
  const draftItems = draftWorks(works).map((w) => ({
    kind: "draft",
    id: w.id,
    at: w.created_at ?? 0,
    blocked: false,
    work: w,
  }));
  return [...sessionItems, ...workItems, ...draftItems].sort((a, b) => {
    const rank = (x) => (x.kind === "session" ? (x.blocked ? 0 : 1) : x.kind === "work" ? 2 : 3);
    const r = rank(a) - rank(b);
    if (r !== 0) return r;
    return a.at - b.at;
  });
}

/**
 * Layer nodes by depends_on for a draft canvas.
 * @returns {{ positions: Record<string,{x:number,y:number}>, width: number, height: number, edges: {from:string,to:string}[] }}
 */
export function layoutDraftGraph(nodes, opts = {}) {
  const nodeW = opts.nodeW ?? 168;
  const nodeH = opts.nodeH ?? 96;
  const gapX = opts.gapX ?? 56;
  const gapY = opts.gapY ?? 40;
  const pad = opts.pad ?? 20;
  const list = Array.isArray(nodes) ? nodes : [];
  const ids = new Set(list.map((n) => n.id));
  const indeg = new Map(list.map((n) => [n.id, 0]));
  const outs = new Map(list.map((n) => [n.id, []]));
  const edges = [];
  for (const n of list) {
    for (const d of n.depends_on || []) {
      if (!ids.has(d) || d === n.id) continue;
      edges.push({ from: d, to: n.id });
      indeg.set(n.id, (indeg.get(n.id) || 0) + 1);
      outs.get(d).push(n.id);
    }
  }
  const level = new Map();
  const queue = list.filter((n) => (indeg.get(n.id) || 0) === 0).map((n) => n.id);
  for (const id of queue) level.set(id, 0);
  let qi = 0;
  while (qi < queue.length) {
    const id = queue[qi++];
    const L = level.get(id) || 0;
    for (const to of outs.get(id) || []) {
      const next = Math.max(level.get(to) || 0, L + 1);
      if (!level.has(to) || next > level.get(to)) {
        level.set(to, next);
        queue.push(to);
      }
    }
  }
  for (const n of list) {
    if (!level.has(n.id)) level.set(n.id, 0);
  }
  const byLevel = new Map();
  for (const n of list) {
    const L = level.get(n.id) || 0;
    if (!byLevel.has(L)) byLevel.set(L, []);
    byLevel.get(L).push(n.id);
  }
  const positions = {};
  let maxX = pad;
  let maxY = pad;
  const levels = [...byLevel.keys()].sort((a, b) => a - b);
  for (const L of levels) {
    const row = byLevel.get(L) || [];
    row.forEach((id, i) => {
      const x = pad + i * (nodeW + gapX);
      const y = pad + L * (nodeH + gapY);
      positions[id] = { x, y };
      maxX = Math.max(maxX, x + nodeW + pad);
      maxY = Math.max(maxY, y + nodeH + pad);
    });
  }
  return { positions, width: Math.max(maxX, pad * 2 + nodeW), height: Math.max(maxY, pad * 2 + nodeH), edges, nodeW, nodeH };
}

export function validateDraftNodes(nodes) {
  if (!Array.isArray(nodes) || nodes.length < 1 || nodes.length > 8) {
    return "A work needs between 1 and 8 nodes.";
  }
  const ids = new Set();
  for (const n of nodes) {
    if (!n?.id || !String(n.title || "").trim()) {
      return "Every node needs an id and a title.";
    }
    if (ids.has(n.id)) return `Duplicate node id ${n.id}.`;
    ids.add(n.id);
    if (!n.goal?.criteria?.length) {
      return `Node ${n.id} needs at least one criterion.`;
    }
  }
  for (const n of nodes) {
    for (const d of n.depends_on || []) {
      if (!ids.has(d)) return `Node ${n.id} depends on unknown node ${d}.`;
      if (d === n.id) return `Node ${n.id} cannot depend on itself.`;
    }
  }
  const cycle = findCycle(nodes);
  if (cycle) return `These nodes depend on each other in a loop: ${cycle.join(" → ")}.`;
  return null;
}

/** A dependency loop as a list of node titles (first repeated at the end), or null. */
function findCycle(nodes) {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const state = new Map();
  const stack = [];
  const visit = (id) => {
    state.set(id, 1);
    stack.push(id);
    for (const d of byId.get(id)?.depends_on || []) {
      if (!byId.has(d)) continue;
      if (state.get(d) === 1) {
        const loop = stack.slice(stack.indexOf(d)).concat(d);
        return loop.map((x) => byId.get(x)?.title || x);
      }
      if (!state.has(d)) {
        const found = visit(d);
        if (found) return found;
      }
    }
    stack.pop();
    state.set(id, 2);
    return null;
  };
  for (const n of nodes) {
    if (!state.has(n.id)) {
      const found = visit(n.id);
      if (found) return found;
    }
  }
  return null;
}

function asList(works) {
  if (Array.isArray(works)) return works.slice();
  if (works instanceof Map) return [...works.values()];
  return Object.values(works || {});
}

/**
 * The node to move to from `fromId` with an arrow key, by layout position.
 * Left and right move along the row; up and down go to the nearest node in the
 * next row that way. Returns null when nothing lies that way.
 * @param {Record<string, {x:number,y:number}>} positions
 * @param {string} fromId
 * @param {"up"|"down"|"left"|"right"} dir
 */
export function neighborNode(positions, fromId, dir) {
  const from = positions?.[fromId];
  if (!from) return null;
  const vertical = dir === "up" || dir === "down";
  const sign = dir === "down" || dir === "right" ? 1 : -1;
  let best = null;
  let bestScore = Infinity;
  for (const [id, p] of Object.entries(positions)) {
    if (id === fromId) continue;
    const ahead = (vertical ? p.y - from.y : p.x - from.x) * sign;
    const side = Math.abs(vertical ? p.x - from.x : p.y - from.y);
    if (ahead <= 0) continue;
    // Left and right stay on the same row; up and down cross rows.
    if (!vertical && side > 0) continue;
    const score = ahead + side * 2;
    if (score < bestScore) {
      bestScore = score;
      best = id;
    }
  }
  return best;
}

/** Node ids in reading order: top to bottom, then left to right. */
export function nodeReadingOrder(positions) {
  return Object.entries(positions || {})
    .sort(([, a], [, b]) => a.y - b.y || a.x - b.x)
    .map(([id]) => id);
}

/** A finished (done), merged, or dropped work: it leaves the board for the history list. */
export function isPastWork(work) {
  return !!work && (work.status === "dropped" || work.status === "done" || !!work.merged_at);
}

/** How a past work ended: "merged", "dropped", or "done". */
export function pastKind(work) {
  if (work?.merged_at) return "merged";
  return work?.status === "dropped" ? "dropped" : "done";
}

const PAST_LABELS = { merged: "Merged", dropped: "Dropped", done: "Done" };

export function pastLabel(work) {
  return PAST_LABELS[pastKind(work)];
}

/** When a past work ended: its merge, else its last change. */
export function workEndedAt(work) {
  return work?.merged_at || work?.updated_at || work?.created_at || 0;
}

/** Past works, most recently ended first. */
export function pastWorks(works) {
  return [...(works?.values?.() || works || [])]
    .filter(isPastWork)
    .sort((a, b) => workEndedAt(b) - workEndedAt(a));
}
