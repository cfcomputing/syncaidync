import { DyncElement, escapeText } from "../lib/element.js";
import { store } from "../lib/store.js";
import { nodeWaitLabel } from "../lib/nodewait.js";
import {
  isPastWork,
  layoutDraftGraph,
  nodeReadingOrder,
  nodeStatusLabel,
  workStatusLabel,
} from "../lib/work.js";
import { entryKindLabel } from "../lib/journal.js";
import { relativeTime } from "../lib/time.js";
import * as route from "../lib/route.js";
import { acceptGate, freezeNode, retryNode, workAlertsHtml } from "./dync-work-group.js";
import { openAsk } from "./dync-ask.js";

const ENTRIES_SHOWN = 6;

/**
 * The work around a node session: its sibling nodes, gates and retries, and the lead's journal
 * for that work. Lives in the Session tool of a session that belongs to a work.
 */
export class DyncNodeGraph extends DyncElement {
  static get observedAttributes() {
    return ["session"];
  }

  #key = "";

  mount() {
    this.classList.add("node-graph");
    this.cleanup(store.subscribe(() => this.#paint()));
    this.on(this, "click", (ev) => this.#onClick(ev));
    this.#paint(true);
  }

  attributeChangedCallback() {
    if (this.isConnected) this.#paint(true);
  }

  #session() {
    const id = this.getAttribute("session");
    return id ? store.sessions.get(id) : null;
  }

  #work() {
    const s = this.#session();
    return s?.work ? store.works.get(s.work) : null;
  }

  #onClick(ev) {
    const w = this.#work();
    if (!w) return;
    const accept = ev.target.closest("[data-accept]");
    if (accept) return void acceptGate(w, accept.dataset.accept);
    const retry = ev.target.closest("[data-retry]");
    if (retry) return void retryNode(w, retry.dataset.retry);
    const freeze = ev.target.closest("[data-freeze]");
    if (freeze) return void freezeNode(w, freeze.dataset.freeze);
    const open = ev.target.closest("[data-open-session]");
    if (open) return void route.go({ name: "session", id: open.dataset.openSession });
    if (ev.target.closest("[data-open-work]")) return void route.go({ name: "work", id: w.id });
    if (ev.target.closest("[data-ask-work]")) openAsk({ text: `About “${w.title || "this work"}”: ` });
  }

  #paint(force = false) {
    const s = this.#session();
    const w = this.#work();
    const sessions = (w?.nodes || [])
      .map((n) => {
        const ns = n.session ? store.sessions.get(n.session) : null;
        return ns ? `${ns.id}:${ns.state}:${nodeWaitLabel(ns)}` : "";
      })
      .join("|");
    const key = `${s?.id}|${w?.id}|${w?.updated_at}|${store.journalRev}|${sessions}`;
    if (!force && key === this.#key) return;
    this.#key = key;
    if (!s || !w) {
      this.innerHTML = s?.work
        ? `<p class="muted sm">This session's work was removed.</p>`
        : "";
      return;
    }

    const past = isPastWork(w);
    // Dependencies first, the same order the graph reads in.
    const byId = new Map((w.nodes || []).map((n) => [n.id, n]));
    const order = nodeReadingOrder(layoutDraftGraph(w.nodes || []).positions)
      .map((id) => byId.get(id))
      .filter(Boolean);
    const gated = new Set((w.gates || []).map((g) => g.node));
    const rows = order
      .filter((n) => n.status !== "dropped")
      .map((n) => {
        const mine = n.id === s.node;
        const ns = n.session ? store.sessions.get(n.session) : null;
        const waitLabel = n.status === "working" ? nodeWaitLabel(ns) : "";
        const waiting = !!waitLabel;
        const deps = (n.depends_on || []).length
          ? `<span class="ng-deps muted">after ${(n.depends_on || [])
              .map((d) => escapeText((w.nodes || []).find((x) => x.id === d)?.title || d))
              .join(", ")}</span>`
          : "";
        const status = `${waitLabel || nodeStatusLabel(n.status)}${gated.has(n.id) ? " · gate" : ""}`;
        const title = escapeText(n.title || n.id);
        return `<li class="ng-node" data-status="${escapeText(n.status)}"${mine ? ' aria-current="true"' : ""}${waiting ? " data-needs-you" : ""}>
          <span class="work-dot" data-status="${escapeText(gated.has(n.id) ? "gate" : n.status)}" aria-hidden="true"></span>
          <span class="ng-main">
            ${
              ns && !mine
                ? `<button type="button" class="ghost ng-title" data-open-session="${escapeText(ns.id)}" title="Open its session">${title}</button>`
                : `<span class="ng-title">${title}${mine ? ' <span class="muted">(this session)</span>' : ""}</span>`
            }
            <span class="ng-status muted">${escapeText(status)}</span>
            ${deps}
          </span>
          ${!past && mine && n.status === "working" ? `<button type="button" class="ghost sm" data-freeze="${escapeText(n.id)}" title="Mark this node done as it stands and freeze it">Freeze</button>` : ""}
        </li>`;
      })
      .join("");

    const entries = [...store.journal.values()]
      .filter((e) => e.refs?.work === w.id)
      .sort((a, b) => (b.at || 0) - (a.at || 0))
      .slice(0, ENTRIES_SHOWN)
      .map(
        (e) => `<li>
          <span class="jr-kind" data-kind="${escapeText(e.question ? "question" : e.kind)}">${escapeText(e.question ? "Asks you" : entryKindLabel(e.kind))}</span>
          <span class="ng-entry-text">${escapeText(e.text)}</span>
          <time class="muted" datetime="${new Date(e.at).toISOString()}">${escapeText(relativeTime(e.at))}</time>
        </li>`,
      )
      .join("");

    this.innerHTML = `
      <div class="ng-head">
        <button type="button" class="ghost ng-work" data-open-work title="Open the work graph">${escapeText(w.title || "Work")}</button>
        <span class="work-badge" data-status="${escapeText(w.status || "")}">${escapeText(workStatusLabel(w.status))}</span>
      </div>
      <ol class="ng-nodes">${rows}</ol>
      ${past ? "" : workAlertsHtml(w)}
      <div class="ng-journal">
        <div class="ng-journal-head">
          <span class="ng-label">Journal</span>
          ${past ? "" : `<button type="button" class="ghost sm" data-ask-work>Ask the lead about this work</button>`}
        </div>
        ${entries ? `<ul class="ng-entries">${entries}</ul>` : `<p class="muted sm">Nothing yet.</p>`}
      </div>`;
  }
}

if (typeof customElements !== "undefined" && !customElements.get("dync-node-graph")) {
  customElements.define("dync-node-graph", DyncNodeGraph);
}
