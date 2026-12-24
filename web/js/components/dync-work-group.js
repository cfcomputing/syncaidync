import { DyncElement, html, escapeText } from "../lib/element.js";
import { api, ApiError } from "../lib/api.js";
import {
  gateClassLabel,
  isDraftWork,
  nodeCounts,
  nodeNeedsRetry,
  nodeStatusLabel,
  workStatusLabel,
} from "../lib/work.js";
import { askConfirm } from "../lib/prompt.js";
import { showToast } from "../lib/toast.js";
import * as route from "../lib/route.js";
import { store } from "../lib/store.js";
import { nodeWaitLabel } from "../lib/nodewait.js";

const PATHS_SHOWN = 8;

function nodeTitle(work, id) {
  const n = (work.nodes || []).find((x) => x.id === id);
  return n?.title || id;
}

/**
 * Gate and retry rows for a work, shared by the board card and the work view.
 * @param {object} work
 * @param {{ paths?: boolean }} [opts] list each gate's changed paths
 */
export function workAlertsHtml(work, opts = {}) {
  if (isDraftWork(work)) {
    return `<div class="work-alerts"><div class="work-alert" data-kind="draft">
        <span class="work-alert-tag">Ready to start</span>
        <div class="work-alert-text">Nothing runs yet. Check the graph, then press Start.</div>
        <button type="button" class="sm" data-start-work="${escapeText(work.id)}">Start</button>
      </div></div>`;
  }
  const gates = (work.gates || [])
    .map((g) => {
      const paths = g.paths || [];
      const count = paths.length
        ? `${paths.length} path${paths.length === 1 ? "" : "s"} changed`
        : "Changed paths unknown";
      const list =
        opts.paths && paths.length
          ? `<details class="work-alert-paths"><summary>${escapeText(count)}</summary><ul>${paths
              .slice(0, PATHS_SHOWN)
              .map((p) => `<li><code>${escapeText(p)}</code></li>`)
              .join("")}${paths.length > PATHS_SHOWN ? `<li class="muted">and ${paths.length - PATHS_SHOWN} more</li>` : ""}</ul></details>`
          : `<span class="work-alert-sub">${escapeText(count)}</span>`;
      return `<div class="work-alert" data-kind="gate" data-class="${escapeText(g.class)}">
        <span class="work-alert-tag">${escapeText(gateClassLabel(g.class))}</span>
        <div class="work-alert-text"><strong>${escapeText(nodeTitle(work, g.node))}</strong>${list}</div>
        <button type="button" class="sm" data-accept="${escapeText(g.node)}">Accept</button>
      </div>`;
    })
    .join("");
  const retries = (work.nodes || [])
    .filter(nodeNeedsRetry)
    .map(
      (n) => `<div class="work-alert" data-kind="failed">
        <span class="work-alert-tag">${n.status === "failed" ? "Failed" : "Did not start"}</span>
        <div class="work-alert-text"><strong>${escapeText(n.title || n.id)}</strong></div>
        <button type="button" class="ghost sm" data-retry="${escapeText(n.id)}">Retry</button>
      </div>`,
    )
    .join("");
  if (!gates && !retries) return "";
  return `<div class="work-alerts">${gates}${retries}</div>`;
}

/** Accept a gate; a no-undo gate asks first and lists what changed. */
export async function acceptGate(work, nodeId) {
  const gate = (work.gates || []).find((g) => g.node === nodeId);
  if (gate?.class === "no_undo") {
    const paths = (gate.paths || []).slice(0, PATHS_SHOWN).join("\n");
    const ok = await askConfirm({
      title: "Accept a change with no undo?",
      message: `${nodeTitle(work, nodeId)} changed paths that are expensive or impossible to undo.${paths ? `\n\n${paths}` : ""}`,
      confirmLabel: "Accept",
      danger: true,
    });
    if (!ok) return;
  }
  try {
    await api.post(`/works/${work.id}/accept`, { node: nodeId });
  } catch (e) {
    showToast(e instanceof ApiError ? e.message : "Could not accept the gate");
  }
}

/**
 * Start a drafted work. The button is held while its first sessions are set up, so a second
 * press cannot ask twice.
 * @returns {Promise<boolean>} true when it started
 */
export async function startDraft(workId, button) {
  if (button) button.disabled = true;
  try {
    const work = await api.post(`/works/${encodeURIComponent(workId)}/start`);
    const failed = (work?.nodes || []).filter((n) => n.status === "failed").length;
    showToast(failed ? `Work started, but ${failed} node${failed === 1 ? "" : "s"} could not` : "Work started");
    return true;
  } catch (e) {
    showToast(e instanceof ApiError ? e.message : "Could not start the work");
    return false;
  } finally {
    if (button) button.disabled = false;
  }
}

/** Freeze a working node because you say it is done. */
export async function freezeNode(work, nodeId) {
  const node = (work.nodes || []).find((n) => n.id === nodeId);
  const ok = await askConfirm({
    title: "Freeze this node?",
    message: `${node?.title || nodeId} is marked done as it stands now. Nodes that wait on it start next.`,
    confirmLabel: "Freeze",
  });
  if (!ok) return;
  try {
    await api.post(`/works/${work.id}/freeze`, { node: nodeId });
  } catch (e) {
    showToast(e instanceof ApiError ? e.message : "Could not freeze the node");
  }
}

/** "Make it a work": a plain session becomes a one-node work. Opens the work. */
export async function adoptSession(sessionId) {
  try {
    const work = await api.post(`/sessions/${encodeURIComponent(sessionId)}/adopt`);
    showToast("Now a work with one node");
    if (work?.id) route.go({ name: "work", id: work.id });
  } catch (e) {
    showToast(e instanceof ApiError ? e.message : "Could not make it a work");
  }
}

export async function retryNode(work, nodeId) {
  try {
    await api.post(`/works/${work.id}/retry`, { node: nodeId });
    showToast("Node started again");
  } catch (e) {
    showToast(e instanceof ApiError ? e.message : "Could not retry the node");
  }
}

/** @returns {Promise<boolean>} true when the work was dropped */
export async function dropWork(work) {
  const ok = await askConfirm({
    title: "Drop this work?",
    message: isDraftWork(work)
      ? "Nothing has run. The drafted graph moves to History."
      : "Unfinished nodes are dropped and their goals stop. Frozen nodes and their sessions stay as they are.",
    confirmLabel: "Drop work",
    danger: true,
  });
  if (!ok) return false;
  try {
    await api.post(`/works/${work.id}/drop`);
    return true;
  } catch (e) {
    showToast(e instanceof ApiError ? e.message : "Could not drop the work");
    return false;
  }
}

/** @returns {Promise<boolean>} true when the work record was removed */
export async function removeWork(work) {
  const ok = await askConfirm({
    title: "Remove from history?",
    message: `${work.title || "This work"} leaves the history list. Its sessions, branches, and files stay as they are.`,
    confirmLabel: "Remove",
    danger: true,
  });
  if (!ok) return false;
  try {
    await api.del(`/works/${work.id}`);
    return true;
  } catch (e) {
    showToast(e instanceof ApiError ? e.message : "Could not remove the work");
    return false;
  }
}

/** Compact work card on the board; Open (or the title) goes to the full work view. */
export class DyncWorkGroup extends DyncElement {
  #work = null;

  #key = "";

  /** Repaints when the work or one of its node sessions changed. */
  setWork(work) {
    const sessions = (work?.nodes || [])
      .map((n) => {
        const s = n.session ? store.sessions.get(n.session) : null;
        return s ? `${s.id}:${s.state}:${s.snoozed ? 1 : 0}:${s.goal?.status || ""}` : "";
      })
      .join("|");
    const key = `${work?.id}|${work?.updated_at}|${sessions}`;
    if (work === this.#work && key === this.#key) return;
    this.#work = work;
    this.#key = key;
    this.#paint();
  }

  mount() {
    this.render(html`<section class="work-card card" data-root></section>`);
    this.on(this, "click", (ev) => {
      const w = this.#work;
      if (!w) return;
      const start = ev.target.closest("[data-start-work]");
      if (start) {
        startDraft(w.id, start);
        return;
      }
      const accept = ev.target.closest("[data-accept]");
      if (accept) {
        acceptGate(w, accept.dataset.accept);
        return;
      }
      const retry = ev.target.closest("[data-retry]");
      if (retry) {
        retryNode(w, retry.dataset.retry);
        return;
      }
      if (ev.target.closest("[data-drop]")) {
        dropWork(w);
        return;
      }
      const open = ev.target.closest("[data-open-session]");
      if (open) {
        route.go({ name: "session", id: open.dataset.openSession });
        return;
      }
      if (ev.target.closest("[data-open-work]")) {
        route.go({ name: "work", id: w.id });
      }
    });
    this.#paint();
  }

  #paint() {
    const root = this.querySelector("[data-root]");
    if (!root) return;
    const w = this.#work;
    if (!w) {
      root.innerHTML = "";
      return;
    }
    root.dataset.status = w.status || "";
    const counts = nodeCounts(w);
    const pct = counts.total ? Math.round((counts.frozen / counts.total) * 100) : 0;
    const nodes = (w.nodes || [])
      .filter((n) => n.status !== "dropped")
      .map((n) => {
        const st = n.status || "waiting";
        const gate = (w.gates || []).some((g) => g.node === n.id);
        const session = n.session ? store.sessions.get(n.session) : null;
        const waitLabel = st === "working" ? nodeWaitLabel(session) : "";
        const waiting = !!waitLabel;
        const hint = `${n.title || n.id} · ${waitLabel || nodeStatusLabel(st)}${gate ? " · gate" : ""}${session ? " · open its session" : ""}`;
        const inner = `<span class="work-dot" data-status="${escapeText(gate ? "gate" : st)}"></span>
          <span class="wc-node-title">${escapeText(n.title || n.id)}</span>
          ${waiting ? `<span class="wc-node-you" aria-hidden="true"></span>` : ""}`;
        return `<li class="wc-node" data-status="${escapeText(st)}"${gate ? " data-gate" : ""}${waiting ? " data-needs-you" : ""}>${
          session
            ? `<button type="button" class="wc-node-btn" data-open-session="${escapeText(session.id)}" title="${escapeText(hint)}" aria-label="${escapeText(hint)}">${inner}</button>`
            : `<span class="wc-node-btn" title="${escapeText(hint)}">${inner}</span>`
        }</li>`;
      })
      .join("");
    root.innerHTML = `
      <header class="wc-head">
        <button type="button" class="ghost wc-title" data-open-work title="Open this work">${escapeText(w.title || "Work")}</button>
        <span class="work-badge" data-status="${escapeText(w.status || "")}">${escapeText(workStatusLabel(w.status))}</span>
        ${w.merged_at ? `<span class="work-badge" data-status="merged">Merged</span>` : ""}
        <span class="wc-progress" title="${counts.frozen} of ${counts.total} nodes frozen">
          <span class="wc-bar" aria-hidden="true"><i style="width:${pct}%"></i></span>
          <span>${counts.frozen}/${counts.total}</span>
        </span>
        <span class="wc-actions">
          <button type="button" class="ghost sm" data-drop>Drop</button>
          <button type="button" class="sm" data-open-work>Open</button>
        </span>
      </header>
      <ol class="wc-nodes" data-open-work>${nodes}</ol>
      ${workAlertsHtml(w)}`;
  }
}

customElements.define("dync-work-group", DyncWorkGroup);
