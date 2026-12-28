import { DyncElement, html, escapeText } from "../lib/element.js";
import { api, ApiError } from "../lib/api.js";
import { store } from "../lib/store.js";
import { stateLabel } from "../lib/labels.js";
import {
  gateClassLabel,
  isDraftWork,
  isPastWork,
  pastKind,
  pastLabel,
  layoutDraftGraph,
  neighborNode,
  nodeCounts,
  nodeNeedsRetry,
  nodeReadingOrder,
  nodeStatusLabel,
  topologyEditable,
  workStatusLabel,
  workTopologyEditable,
} from "../lib/work.js";
import { askConfirm } from "../lib/prompt.js";
import { showToast } from "../lib/toast.js";
import * as route from "../lib/route.js";
import { placeName, placeText } from "../lib/askwhere.js";
import { acceptGate, dropWork, freezeNode, removeWork, retryNode, startDraft, workAlertsHtml } from "./dync-work-group.js";
import { openAsk } from "./dync-ask.js";
import "./dync-node-editor.js";
import { absoluteTime } from "../lib/time.js";
import * as prefs from "../lib/prefs.js";
import { manualCheckNote, manualChecksLeft, nodeWaitLabel } from "../lib/nodewait.js";
import "./dync-terminal.js";

const KINDS = ["fix", "audit", "docs", "review", "other"];
const MAX_NODES = 8;
const NODE_W = 208;
const NODE_H = 88;
const ARROWS = { ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right" };
const TERM_DEFAULT = { open: true, frac: 0.42 };

/**
 * Full work surface: the graph on the left, gates and node detail on the right.
 * With `embedded` (in the command center) the graph has the room: the side opens when you pick a
 * node, and `work-pick` says which, or null once it closes.
 */
export class DyncWorkView extends DyncElement {
  static get observedAttributes() {
    return ["work-id"];
  }

  #workId = "";
  /** The work object last painted; the store swaps in a new one on every `work` event. */
  #work = null;
  #session = null;
  #selectedId = null;
  #editOpen = false;
  /** Node positions from the last graph paint, for arrow-key moves. */
  #positions = {};
  /** The terminal pane under the graph: shown or not, and its share of the height. */
  #termPrefs = { ...TERM_DEFAULT };
  #termKey = "";
  /** What each node waits on you for, as last painted on the graph. */
  #waitKey = "";

  mount() {
    this.#workId = this.getAttribute("work-id") || "";
    this.render(
      html`<div class="work-view">
        <header class="work-view-bar" data-bar></header>
        <div class="work-view-body" data-body>
          <div class="work-view-center" data-center>
            <div class="work-view-main" data-main></div>
            <section class="work-term" data-term aria-label="Selected node's terminal">
              <div class="work-term-grip" data-term-grip role="separator" aria-orientation="horizontal"
                aria-label="Resize the terminal" tabindex="0"></div>
              <header class="work-term-head">
                <span class="work-dot" data-term-dot aria-hidden="true"></span>
                <span class="work-term-title" data-term-title></span>
                <span class="muted sm" data-term-state></span>
                <span class="work-term-actions">
                  <button type="button" class="ghost sm" data-term-open hidden>Open session</button>
                  <button type="button" class="ghost sm" data-term-toggle aria-expanded="true">Hide terminal</button>
                </span>
              </header>
              <div class="work-term-body" data-term-body>
                <dync-terminal mode="edit" data-term-el></dync-terminal>
                <p class="work-term-empty muted" data-term-empty hidden></p>
              </div>
            </section>
          </div>
          <aside class="work-view-side">
            <button type="button" class="ghost sm work-side-close" data-action="unpick" title="Close (Esc)">Close</button>
            <div data-alerts></div>
            <div data-detail></div>
            <div data-edit></div>
            <div class="work-lessons" data-lessons hidden></div>
          </aside>
        </div>
        <div class="work-view-gone" data-gone hidden>
          <p>That work is gone.</p>
          <button type="button" class="sm" data-action="back">Back</button>
        </div>
      </div>`,
    );
    this.on(this, "click", (ev) => this.#onClick(ev));
    this.on(this, "keydown", (ev) => {
      if (ev.key === "Escape" && this.hasAttribute("picked") && !ev.defaultPrevented) {
        ev.preventDefault();
        return void this.#pick(null);
      }
      this.#onGraphKey(ev);
    });
    this.on(this, "change", (ev) => {
      const box = ev.target.closest?.("[data-manual-check]");
      if (box) this.#tickCheck(box);
    });
    this.#termPrefs = prefs.get("work-terminal", TERM_DEFAULT) || { ...TERM_DEFAULT };
    this.#bindTerminalPane();
    this.cleanup(store.subscribe(() => this.#sync()));
    this.#sync();
  }

  attributeChangedCallback(name, _old, value) {
    if (name !== "work-id" || value === this.#workId) return;
    this.#workId = value || "";
    this.#work = null;
    this.#selectedId = null;
    this.removeAttribute("picked");
    this.#editOpen = false;
    const lessons = this.querySelector("[data-lessons]");
    if (lessons) {
      lessons.hidden = true;
      lessons.innerHTML = "";
    }
    this.#sync();
  }

  /** A past work shows every node it had; a live one hides dropped nodes. */
  #shownNodes(work = this.#work) {
    const nodes = work?.nodes || [];
    return isPastWork(work) ? nodes : nodes.filter((n) => n.status !== "dropped");
  }

  #selected() {
    return (this.#work?.nodes || []).find((n) => n.id === this.#selectedId) || null;
  }

  /** Repaint only what changed: most store events are about other sessions. */
  #sync() {
    const work = store.works.get(this.#workId);
    const gone = this.querySelector("[data-gone]");
    const body = this.querySelector("[data-body]");
    if (!gone || !body) return;
    if (!work) {
      this.#work = null;
      gone.hidden = false;
      body.hidden = true;
      this.querySelector("[data-bar]").innerHTML = "";
      return;
    }
    gone.hidden = true;
    body.hidden = false;
    const workChanged = work !== this.#work;
    this.#work = work;
    this.querySelector(".work-view").toggleAttribute("data-draft", isDraftWork(work));
    if (workChanged) {
      const live = this.#shownNodes(work);
      if (!live.some((n) => n.id === this.#selectedId)) {
        // Open on the node that needs you, else the first one.
        const gate = (work.gates || [])[0]?.node;
        this.#selectedId = gate || live.find(nodeNeedsRetry)?.id || live[0]?.id || null;
      }
      this.#paintBar();
      this.#paintGraph();
      this.#waitKey = this.#nodeWaits();
      this.#paintAlerts();
      this.#paintEdit();
    }
    // A node session that starts or stops needing you changes the graph without a work event.
    const waits = this.#nodeWaits();
    if (!workChanged && waits !== this.#waitKey) {
      this.#waitKey = waits;
      this.#paintGraph();
    }
    const sid = this.#selected()?.session;
    const session = sid ? store.sessions.get(sid) || null : null;
    if (workChanged || session !== this.#session) {
      this.#session = session;
      this.#paintDetail();
    }
    this.#paintTerminal();
  }

  async #tickCheck(box) {
    const sid = this.#selected()?.session;
    if (!sid) return;
    box.disabled = true;
    try {
      await api.post(`/sessions/${encodeURIComponent(sid)}/goal/manual`, {
        check: box.dataset.manualCheck,
        done: box.checked,
      });
    } catch (e) {
      box.checked = !box.checked;
      showToast(e instanceof ApiError ? e.message : "Could not tick the check");
    } finally {
      box.disabled = false;
    }
  }

  #nodeWaits() {
    return (this.#work?.nodes || [])
      .map((n) => (n.session ? nodeWaitLabel(store.sessions.get(n.session)) : ""))
      .join("|");
  }

  #bindTerminalPane() {
    const pane = this.querySelector("[data-term]");
    this.on(this.querySelector("[data-term-toggle]"), "click", () => {
      this.#termPrefs = { ...this.#termPrefs, open: !this.#termPrefs.open };
      prefs.set("work-terminal", this.#termPrefs);
      this.#termKey = "";
      this.#paintTerminal();
    });
    this.on(this.querySelector("[data-term-open]"), "click", () => {
      const sid = this.#selected()?.session;
      if (sid) route.go({ name: "session", id: sid });
    });
    const grip = this.querySelector("[data-term-grip]");
    const setFrac = (frac) => {
      this.#termPrefs = { ...this.#termPrefs, frac: Math.min(0.8, Math.max(0.2, frac)) };
      pane.style.setProperty("--term-frac", String(this.#termPrefs.frac));
    };
    this.on(grip, "pointerdown", (ev) => {
      if (!this.#termPrefs.open) return;
      ev.preventDefault();
      grip.setPointerCapture(ev.pointerId);
      const center = this.querySelector("[data-center]").getBoundingClientRect();
      const move = (e) => setFrac((center.bottom - e.clientY) / center.height);
      const up = () => {
        grip.removeEventListener("pointermove", move);
        grip.removeEventListener("pointerup", up);
        grip.removeEventListener("pointercancel", up);
        prefs.set("work-terminal", this.#termPrefs);
      };
      grip.addEventListener("pointermove", move);
      grip.addEventListener("pointerup", up);
      grip.addEventListener("pointercancel", up);
    });
    this.on(grip, "keydown", (ev) => {
      if (ev.key !== "ArrowUp" && ev.key !== "ArrowDown") return;
      ev.preventDefault();
      setFrac(this.#termPrefs.frac + (ev.key === "ArrowUp" ? 0.05 : -0.05));
      prefs.set("work-terminal", this.#termPrefs);
    });
    pane.style.setProperty("--term-frac", String(this.#termPrefs.frac));
  }

  /** The selected node's session, live, under the graph. */
  #paintTerminal() {
    const pane = this.querySelector("[data-term]");
    if (!pane || this.hasAttribute("embedded")) return;
    const n = this.#selected();
    const s = n?.session ? store.sessions.get(n.session) || null : null;
    const open = this.#termPrefs.open;
    const key = `${n?.id}|${n?.title}|${n?.status}|${s?.id}|${s?.state}|${s?.live}|${open}`;
    if (key === this.#termKey) return;
    this.#termKey = key;
    pane.classList.toggle("is-closed", !open);
    const toggle = this.querySelector("[data-term-toggle]");
    toggle.textContent = open ? "Hide terminal" : "Show terminal";
    toggle.setAttribute("aria-expanded", open ? "true" : "false");
    this.querySelector("[data-term-title]").textContent = n ? n.title || n.id : "No node selected";
    this.querySelector("[data-term-dot]").dataset.status = n?.status || "waiting";
    this.querySelector("[data-term-state]").textContent = s ? stateLabel(s) : "";
    this.querySelector("[data-term-open]").hidden = !s;
    const term = this.querySelector("[data-term-el]");
    const empty = this.querySelector("[data-term-empty]");
    term.hidden = !s || !open;
    empty.hidden = !!s || !open;
    if (!s) {
      empty.textContent = !n
        ? "Pick a node to see its terminal."
        : n.status === "waiting" || n.status === "ready"
          ? "This node has not started yet. Its terminal shows here once it does."
          : "This node has no session.";
      return;
    }
    if (open && term.getAttribute("session") !== s.id) term.setAttribute("session", s.id);
  }

  #select(id) {
    if (id === this.#selectedId) return;
    this.#selectedId = id;
    const sid = this.#selected()?.session;
    this.#session = sid ? store.sessions.get(sid) || null : null;
    for (const el of this.querySelectorAll("[data-node-id]")) {
      const on = el.dataset.nodeId === id;
      el.classList.toggle("is-selected", on);
      el.tabIndex = on ? 0 : -1;
      if (on) el.setAttribute("aria-current", "true");
      else el.removeAttribute("aria-current");
    }
    this.#paintDetail();
    this.#paintTerminal();
  }

  /** Arrows move along the graph, Home/End jump to its ends, Alt+Enter opens the session. */
  #onGraphKey(ev) {
    const card = ev.target.closest?.("[data-node-id]");
    if (!card || !this.querySelector("[data-main]")?.contains(card)) return;
    if (ev.metaKey || ev.ctrlKey) return;
    const from = card.dataset.nodeId;
    if (ev.altKey) {
      if (ev.key !== "Enter") return;
      const sid = this.#work?.nodes?.find((n) => n.id === from)?.session;
      if (!sid || !store.sessions.has(sid)) return;
      ev.preventDefault();
      ev.stopPropagation();
      route.go({ name: "session", id: sid });
      return;
    }
    let to = null;
    if (ARROWS[ev.key]) {
      to = neighborNode(this.#positions, from, ARROWS[ev.key]);
    } else if (ev.key === "Home" || ev.key === "End") {
      const order = nodeReadingOrder(this.#positions);
      to = ev.key === "Home" ? order[0] : order[order.length - 1];
    } else {
      return;
    }
    ev.preventDefault();
    if (!to || to === from) return;
    this.#select(to);
    const next = this.querySelector(`[data-main] [data-node-id="${CSS.escape(to)}"]`);
    next?.focus();
    next?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  #onClick(ev) {
    const action = ev.target.closest("[data-action]")?.dataset.action;
    const w = this.#work;
    const start = ev.target.closest("[data-start-work]");
    if (start && w) return void this.#start(start);
    if (action === "ask" && w) {
      const about = this.#selectedId ? { work: w.id, node: this.#selectedId } : { work: w.id };
      return void openAsk({ about });
    }
    if (action === "back") return void route.goBack();
    if (action === "unpick") return void this.#pick(null);
    if (!w) return;
    if (action === "edit") {
      this.#editOpen = !this.#editOpen;
      if (this.#editOpen && this.#selectedId) this.#pick(this.#selectedId);
      this.#paintBar();
      this.#paintEdit();
      return;
    }
    if (action === "draft-add") return void this.#addDraftNode();
    if (action === "full") return void route.go({ name: "work", id: w.id });
    if (action === "lessons") return void this.#lessons();
    if (action === "save-lessons") return void this.#saveLessons();
    if (action === "merge") return void this.#merge();
    if (action === "remove") {
      removeWork(w).then((removed) => removed && this.#leave());
      return;
    }
    if (action === "drop") {
      dropWork(w).then((dropped) => dropped && this.#leave());
      return;
    }
    const accept = ev.target.closest("[data-accept]");
    if (accept) return void acceptGate(w, accept.dataset.accept);
    const retry = ev.target.closest("[data-retry]");
    if (retry) return void retryNode(w, retry.dataset.retry);
    const freeze = ev.target.closest("[data-freeze]");
    if (freeze) return void freezeNode(w, freeze.dataset.freeze);
    const dropNode = ev.target.closest("[data-drop-node]");
    if (dropNode) return void this.#dropNode(dropNode.dataset.dropNode);
    const saveDeps = ev.target.closest("[data-save-deps]");
    if (saveDeps) return void this.#saveDeps(saveDeps.dataset.saveDeps);
    if (ev.target.closest("[data-add-node]")) return void this.#addNode();
    const open = ev.target.closest("[data-open-session]");
    if (open) {
      route.go({ name: "session", id: open.dataset.openSession });
      return;
    }
    const pick = ev.target.closest("[data-node-id]");
    if (pick) this.#pick(pick.dataset.nodeId);
  }

  /** A node you chose, as opposed to the one the view opened on. */
  #pick(id) {
    if (id) this.#select(id);
    if (!this.hasAttribute("embedded")) return;
    this.toggleAttribute("picked", !!id);
    if (!id) this.querySelector("[data-main] .is-selected")?.focus({ preventScroll: true });
    const detail = id ? { work: this.#workId, node: id } : null;
    this.dispatchEvent(new CustomEvent("work-pick", { bubbles: true, detail }));
  }

  #leave() {
    if (!this.hasAttribute("embedded")) route.goBack();
  }

  #paintBar() {
    const bar = this.querySelector("[data-bar]");
    const w = this.#work;
    if (!bar || !w) return;
    const counts = nodeCounts(w);
    const past = isPastWork(w);
    const canEdit = !past && workTopologyEditable(w.status);
    const done = w.status === "done";
    const endedAt = w.merged_at || w.updated_at;
    const embedded = this.hasAttribute("embedded");
    const ended = past
      ? `<span class="muted sm" title="${escapeText(absoluteTime(endedAt))}">${pastKind(w) === "done" ? "Finished" : pastLabel(w)} ${escapeText(absoluteTime(endedAt))}</span>`
      : "";
    bar.innerHTML = `
      ${embedded ? "" : `<button type="button" class="ghost sm" data-action="back">← ${route.mainScreen().label}</button>`}
      <div class="work-view-heading">
        <h1 title="${escapeText(w.title || "Work")}">${escapeText(w.title || "Work")}</h1>
        <span class="work-badge" data-status="${escapeText(w.status)}">${escapeText(workStatusLabel(w.status))}</span>
        ${w.merged_at ? `<span class="work-badge" data-status="merged">Merged</span>` : ""}
        <span class="muted sm work-place" title="Runs in ${escapeText(placeText(w.workspace))}">in ${escapeText(placeName(w.workspace))}</span>
        ${isDraftWork(w) ? `<span class="muted sm">Nothing runs until you press Start</span>` : ""}
        <span class="muted sm"${isDraftWork(w) ? " hidden" : ""}>${past ? (w.nodes || []).filter((n) => n.status === "frozen").length : counts.frozen} of ${past ? (w.nodes || []).length : counts.total} frozen</span>
        ${ended}
      </div>
      <div class="work-view-actions">
        ${isDraftWork(w) ? `<button type="button" class="ghost sm" data-action="ask" title="Tell the lead what to change in this graph">Ask for changes</button>` : ""}
        ${canEdit && !isDraftWork(w) ? `<button type="button" class="ghost sm" data-action="edit" aria-pressed="${this.#editOpen}">${this.#editOpen ? "Done editing" : "Edit graph"}</button>` : ""}
        ${embedded && !isDraftWork(w) ? `<button type="button" class="ghost sm" data-action="full" title="The graph with the selected node's terminal">Open work</button>` : ""}
        ${embedded || isDraftWork(w) ? "" : `<button type="button" class="ghost sm" data-action="lessons">Compile lessons</button>`}
        ${done && !w.merged_at && w.workspace?.kind !== "scratch" ? `<button type="button" class="sm" data-action="merge">Merge into base…</button>` : ""}
        ${past ? `<button type="button" class="ghost sm" data-action="remove">Remove from history</button>` : `<button type="button" class="ghost sm" data-action="drop">Drop work</button>`}
        ${isDraftWork(w) ? `<button type="button" class="sm primary" data-start-work="${escapeText(w.id)}">Start</button>` : ""}
      </div>`;
  }

  #paintGraph() {
    const main = this.querySelector("[data-main]");
    const w = this.#work;
    if (!main || !w) return;
    const nodes = this.#shownNodes(w);
    const gated = new Set((w.gates || []).map((g) => g.node));
    const byId = Object.fromEntries(nodes.map((n) => [n.id, n]));
    const layout = layoutDraftGraph(nodes, {
      nodeW: NODE_W,
      nodeH: NODE_H,
      gapX: 40,
      gapY: 56,
      pad: 24,
    });
    this.#positions = layout.positions;
    const hadFocus = main.contains(document.activeElement);
    const tabId = nodes.some((n) => n.id === this.#selectedId) ? this.#selectedId : nodes[0]?.id;

    const edges = layout.edges
      .map((e) => {
        const a = layout.positions[e.from];
        const b = layout.positions[e.to];
        if (!a || !b) return "";
        const from = byId[e.from]?.status || "waiting";
        const x1 = a.x + NODE_W / 2;
        const y1 = a.y + NODE_H;
        const x2 = b.x + NODE_W / 2;
        const y2 = b.y;
        const mid = (y1 + y2) / 2;
        return `<g class="wg-edge" data-from="${escapeText(from)}">
          <path d="M ${x1} ${y1} C ${x1} ${mid}, ${x2} ${mid}, ${x2} ${y2 - 4}" />
          <circle cx="${x2}" cy="${y2 - 3}" r="3" />
        </g>`;
      })
      .join("");

    const cards = nodes
      .map((n) => {
        const p = layout.positions[n.id] || { x: 0, y: 0 };
        const st = n.status || "waiting";
        const gate = gated.has(n.id);
        const sel = n.id === this.#selectedId ? " is-selected" : "";
        const tab = n.id === tabId ? "0" : "-1";
        const current = n.id === this.#selectedId ? ' aria-current="true"' : "";
        const wait = !gate && n.session && !isPastWork(w) ? nodeWaitLabel(store.sessions.get(n.session)) : "";
        return `<button type="button" class="ghost wg-node${sel}" tabindex="${tab}"${current} data-node-id="${escapeText(n.id)}" data-status="${escapeText(st)}"${gate ? " data-gate" : ""}${wait ? " data-needs-you" : ""} style="left:${p.x}px;top:${p.y}px;width:${NODE_W}px;height:${NODE_H}px">
          <span class="wg-node-top">
            <span class="work-kind" data-kind="${escapeText(n.kind || "other")}">${escapeText(n.kind || "other")}</span>
            <span class="wg-node-fit">${escapeText(n.fit?.agent || "")}</span>
          </span>
          <span class="wg-node-title">${escapeText(n.title || n.id)}</span>
          <span class="wg-node-foot">
            <span class="work-dot" data-status="${escapeText(gate ? "gate" : wait ? "you" : st)}"></span>
            ${escapeText(gate ? "Waiting at a gate" : isDraftWork(w) ? ((n.depends_on || []).length ? "After the ones above" : w.workspace?.kind === "folder" ? "Takes its turn" : "Starts right away") : wait || nodeStatusLabel(st))}
          </span>
        </button>`;
      })
      .join("");

    main.innerHTML = `
      <div class="wg-canvas" role="group" aria-label="Work graph. Arrow keys move between nodes; Alt+Enter opens the node's session." style="width:${layout.width}px;height:${layout.height}px">
        <svg class="wg-svg" width="${layout.width}" height="${layout.height}" aria-hidden="true">${edges}</svg>
        ${cards}
      </div>`;
    if (hadFocus && tabId) {
      main.querySelector(`[data-node-id="${CSS.escape(tabId)}"]`)?.focus({ preventScroll: true });
    }
  }

  #paintAlerts() {
    const host = this.querySelector("[data-alerts]");
    if (!host || !this.#work) return;
    const w = this.#work;
    if (isDraftWork(w)) {
      // The bar has Start; here, what it will do.
      host.innerHTML = "";
      return;
    }
    if (!isPastWork(w)) {
      host.innerHTML = workAlertsHtml(w, { paths: true });
      return;
    }
    const kind = pastKind(w);
    const canMerge = kind === "done" && w.workspace?.kind === "worktree";
    const what = { merged: "merged", dropped: "dropped", done: "done" }[kind];
    host.innerHTML = `<p class="muted sm work-past-note">This work is ${what}. It is kept here to look back on; nothing in it runs.${canMerge ? " Its branches are not merged yet: use Merge into base… when you are ready." : ""}</p>`;
  }

  #paintDetail() {
    const host = this.querySelector("[data-detail]");
    const w = this.#work;
    if (!host || !w) return;
    const n = this.#selected();
    if (isDraftWork(w)) {
      let editor = host.querySelector("dync-node-editor");
      if (!editor) {
        host.innerHTML = `<section class="work-detail">
          <header class="node-editor-head"><h2>Node</h2><span class="work-detail-actions">
            <button type="button" class="ghost sm" data-action="draft-add">Add node</button>
            <button type="button" class="ghost sm" data-drop-node>Remove node</button>
          </span></header>
          <dync-node-editor></dync-node-editor></section>`;
        editor = host.querySelector("dync-node-editor");
      }
      const remove = host.querySelector("[data-drop-node]");
      remove.dataset.dropNode = n?.id || "";
      remove.disabled = !n || (w.nodes || []).length < 2;
      host.querySelector('[data-action="draft-add"]').disabled = (w.nodes || []).length >= MAX_NODES;
      editor.show(w, n?.id);
      return;
    }
    if (!n) {
      host.innerHTML = `<p class="muted sm">Pick a node on the graph to see its goal and session.</p>`;
      return;
    }
    const titleOf = (id) => (w.nodes || []).find((x) => x.id === id)?.title || id;
    const deps = (n.depends_on || []).map((d) => escapeText(titleOf(d))).join(", ");
    const criteria = (n.goal?.criteria || [])
      .map((c) => `<li>${escapeText(c.text || c.id)}</li>`)
      .join("");
    const gate = n.gate;
    const s = this.#session;
    const sessionLine = n.session
      ? s
        ? `<span class="sc-dot" data-state="${escapeText(s.state)}"></span> ${escapeText(stateLabel(s))}`
        : "Session removed"
      : "Not started";
    // A paused goal waiting on checks only you can tick: tick them here.
    const left = s && !isPastWork(w) && s.goal?.status === "paused" ? manualChecksLeft(s.goal) : [];
    const yourChecks = left.length
      ? `<div class="work-your-checks" role="group" aria-label="Checks for you to tick">
          <h3>Your checks</h3>
          <p class="muted sm">The agent finished its turn. Tick each check that holds. When all do, the node freezes and the next nodes start. Or press Freeze to accept it as it is.</p>
          <ul>${(s.goal.checks || [])
            .filter((c) => c.kind === "manual")
            .map(
              (c) => {
                const note = manualCheckNote(c);
                const said = note
                  ? `<p class="goal-claim-note sm" data-tone="${note.tone}">${escapeText(note.text)}</p>${note.evidence ? `<pre class="goal-claim-evidence">${escapeText(note.evidence)}</pre>` : ""}`
                  : "";
                return `<li><label><input type="checkbox" data-manual-check="${escapeText(c.id)}"${c.done ? " checked" : ""} /> <span>${escapeText(c.title || c.id)}</span></label>${said}</li>`;
              },
            )
            .join("")}</ul>
        </div>`
      : "";
    host.innerHTML = `<section class="work-detail">
      <header class="work-detail-head">
        <span class="work-kind" data-kind="${escapeText(n.kind || "other")}">${escapeText(n.kind || "other")}</span>
        <h2>${escapeText(n.title || n.id)}</h2>
      </header>
      <dl class="work-facts">
        <dt>Status</dt><dd><span class="work-dot" data-status="${escapeText(n.status)}"></span> ${escapeText(nodeStatusLabel(n.status))}</dd>
        <dt>Fit</dt><dd>${escapeText(n.fit?.agent || "")}${n.fit?.model ? ` · ${escapeText(n.fit.model)}` : ""}</dd>
        <dt>Session</dt><dd>${sessionLine}</dd>
        <dt>Depends on</dt><dd>${deps || `<span class="muted">nothing</span>`}</dd>
        ${gate ? `<dt>Gate</dt><dd>${escapeText(gateClassLabel(gate.class))}${gate.accepted ? " · accepted" : isPastWork(w) ? " · not accepted" : " · waiting for you"}</dd>` : ""}
        ${n.frozen ? `<dt>Frozen at</dt><dd><code>${escapeText(String(n.frozen.fingerprint || "").slice(0, 12))}</code></dd>` : ""}
      </dl>
      ${n.goal?.text ? `<h3>Goal</h3><p>${escapeText(n.goal.text)}</p>` : ""}
      ${criteria ? `<h3>Done when</h3><ul class="work-criteria">${criteria}</ul>` : ""}
      ${n.brief ? `<h3>Brief</h3><p class="muted">${escapeText(n.brief)}</p>` : ""}
      ${yourChecks}
      <div class="work-detail-actions">
        ${n.session && s ? `<button type="button" class="sm" data-open-session="${escapeText(n.session)}">Open session</button>` : ""}
        ${!isPastWork(w) && nodeNeedsRetry(n) ? `<button type="button" class="ghost sm" data-retry="${escapeText(n.id)}">Retry</button>` : ""}
        ${!isPastWork(w) && n.status === "working" ? `<button type="button" class="ghost sm" data-freeze="${escapeText(n.id)}" title="Mark this node done as it stands and freeze it">Freeze</button>` : ""}
        ${!isPastWork(w) && workTopologyEditable(w.status) && topologyEditable(n.status) ? `<button type="button" class="ghost sm" data-drop-node="${escapeText(n.id)}">Remove node</button>` : ""}
      </div>
    </section>`;
  }

  #paintEdit() {
    const host = this.querySelector("[data-edit]");
    const w = this.#work;
    if (!host) return;
    if (!w || !this.#editOpen || isDraftWork(w) || isPastWork(w) || !workTopologyEditable(w.status)) {
      host.innerHTML = "";
      return;
    }
    // Keep what was typed into Add node across a repaint.
    const kept = {};
    for (const el of host.querySelectorAll("[name^='add-']")) kept[el.name] = el.value;
    const keptDeps = new Set(
      [...host.querySelectorAll("[data-add-deps] input:checked")].map((el) => el.value),
    );

    const active = (w.nodes || []).filter((n) => n.status !== "dropped");
    const depBox = (owner, d, on) =>
      `<label class="work-dep"><input type="checkbox" ${owner ? `data-dep-for="${escapeText(owner)}"` : ""} value="${escapeText(d.id)}"${on ? " checked" : ""} /> ${escapeText(d.title || d.id)}</label>`;
    const rows = active
      .filter((n) => topologyEditable(n.status))
      .map((n) => {
        const deps = active
          .filter((d) => d.id !== n.id)
          .map((d) => depBox(n.id, d, (n.depends_on || []).includes(d.id)))
          .join("");
        return `<div class="work-edit-row">
          <div class="work-edit-row-head">
            <strong>${escapeText(n.title || n.id)}</strong>
            <button type="button" class="ghost sm" data-save-deps="${escapeText(n.id)}">Save edges</button>
          </div>
          <div class="work-deps">${deps || `<span class="muted sm">No other nodes</span>`}</div>
        </div>`;
      })
      .join("");
    const agents = (store.meta?.agents || []).filter((a) => a.installed && a.id !== "shell");
    const agentOpts = agents
      .map((a) => `<option value="${escapeText(a.id)}">${escapeText(a.label || a.id)}</option>`)
      .join("");
    const kindOpts = KINDS.map((k) => `<option value="${k}">${k}</option>`).join("");
    const used = new Set(active.map((n) => n.id));
    let nextId = "n1";
    for (let i = 1; i <= 64; i++) {
      if (!used.has(`n${i}`)) {
        nextId = `n${i}`;
        break;
      }
    }
    host.innerHTML = `<section class="work-edit">
      <h3>Edges</h3>
      <p class="muted sm">Only waiting, ready and failed nodes can be rewired or removed. Working and frozen nodes stay fixed.</p>
      ${rows || `<p class="muted sm">No node can be rewired right now.</p>`}
      <h3>Add node</h3>
      <div class="work-edit-grid">
        <label><span>Title</span><input name="add-title" placeholder="What this node does" autocomplete="off" /></label>
        <label><span>Kind</span><select name="add-kind">${kindOpts}</select></label>
        <label><span>Fit</span><select name="add-agent">${agentOpts || "<option value='claude'>claude</option>"}</select></label>
        <label><span>Id</span><input name="add-id" value="${escapeText(nextId)}" autocomplete="off" spellcheck="false" /></label>
      </div>
      <label class="work-edit-wide"><span>Done when</span><input name="add-goal" placeholder="One thing that must be true" autocomplete="off" /></label>
      <div class="work-deps" data-add-deps>${active.map((d) => depBox(null, d, keptDeps.has(d.id))).join("")}</div>
      <button type="button" class="sm" data-add-node>Add node</button>
    </section>`;
    for (const [name, value] of Object.entries(kept)) {
      const el = host.querySelector(`[name="${name}"]`);
      if (el && value) el.value = value;
    }
  }

  async #dropNode(node) {
    const title = this.#work?.nodes?.find((n) => n.id === node)?.title || node;
    const ok = await askConfirm({
      title: "Remove this node?",
      message: `${title} is dropped from the work. Nodes that depend on it lose that edge.`,
      confirmLabel: "Remove",
      danger: true,
    });
    if (!ok) return;
    try {
      await api.post(`/works/${this.#workId}/nodes/drop`, { node });
    } catch (e) {
      showToast(e instanceof ApiError ? e.message : "Could not remove the node");
    }
  }

  /** Save what is still being typed, then start. */
  async #start(button) {
    button.disabled = true;
    const editor = this.querySelector("dync-node-editor");
    if (editor && !(await editor.settled())) {
      button.disabled = false;
      return;
    }
    await startDraft(this.#workId, button);
  }

  async #addDraftNode() {
    const w = this.#work;
    const used = new Set((w?.nodes || []).map((n) => n.id));
    let i = used.size + 1;
    while (used.has(`n${i}`)) i += 1;
    const id = `n${i}`;
    // The new node follows the selected one, with the same agent.
    const from = this.#selected();
    const agent = from?.fit?.agent || (store.meta?.agents || []).find((a) => a.installed && a.id !== "shell")?.id;
    try {
      await this.querySelector("dync-node-editor")?.settled();
      const next = await api.post(`/works/${this.#workId}/nodes`, {
        node: {
          id,
          title: "New node",
          kind: "other",
          brief: "",
          depends_on: from ? [from.id] : [],
          fit: { agent: agent || "claude", model: null },
          goal: {
            // Left blank on purpose: Start asks for it.
            text: "",
            criteria: [{ id: "k1", text: "" }],
            checks: [],
            limits: { rounds: 3, cost_usd: null, minutes: null },
            baseline_on: false,
            reviewer: { on: false, agent: null, model: null },
          },
          status: "waiting",
        },
      });
      store.works.set(next.id, next);
      this.#selectedId = id;
      this.#sync();
      this.#pick(id);
      this.#paintGraph();
      this.#paintDetail();
      this.querySelector('dync-node-editor [name="title"]')?.select();
    } catch (e) {
      showToast(e instanceof ApiError ? e.message : "Could not add the node");
    }
  }

  async #saveDeps(node) {
    const boxes = [
      ...this.querySelectorAll(`input[data-dep-for="${CSS.escape(node)}"]:checked`),
    ];
    try {
      await api.post(`/works/${this.#workId}/nodes/deps`, {
        node,
        depends_on: boxes.map((el) => el.value),
      });
      showToast("Edges saved");
    } catch (e) {
      showToast(e instanceof ApiError ? e.message : "Could not save the edges");
    }
  }

  async #addNode() {
    const host = this.querySelector("[data-edit]");
    if (!host) return;
    const val = (name) => (host.querySelector(`[name="${name}"]`)?.value || "").trim();
    const id = val("add-id");
    const title = val("add-title");
    const goalText = val("add-goal") || title;
    if (!id || !title) {
      showToast("A new node needs a title and an id");
      return;
    }
    const depends_on = [...host.querySelectorAll("[data-add-deps] input:checked")].map(
      (el) => el.value,
    );
    try {
      await api.post(`/works/${this.#workId}/nodes`, {
        node: {
          id,
          title,
          kind: val("add-kind") || "other",
          brief: "",
          depends_on,
          fit: { agent: val("add-agent") || "claude", model: null },
          goal: {
            text: goalText,
            criteria: [{ id: "k1", text: goalText }],
            checks: [],
            limits: { rounds: 3, cost_usd: null, minutes: null },
            baseline_on: true,
            reviewer: { on: false, agent: null, model: null },
          },
          status: "waiting",
        },
      });
      for (const el of host.querySelectorAll("[name='add-title'], [name='add-goal']")) el.value = "";
      this.#selectedId = id;
      showToast(`Added ${title}`);
    } catch (e) {
      showToast(e instanceof ApiError ? e.message : "Could not add the node");
    }
  }

  async #lessons() {
    const panel = this.querySelector("[data-lessons]");
    const agents = (store.meta?.agents || []).filter((a) => a.installed && a.id !== "shell");
    const used = new Set((this.#work?.nodes || []).map((n) => n.fit?.agent));
    const agent = agents.find((a) => used.has(a.id))?.id || agents[0]?.id;
    if (!panel) return;
    if (!agent) {
      showToast("Install an agent CLI to compile lessons");
      return;
    }
    panel.hidden = false;
    panel.innerHTML = `<h3>Upgrades</h3><p class="muted sm">Compiling lessons from this work…</p>`;
    try {
      const data = await api.post(`/works/${this.#workId}/lessons/suggest`, { agent, model: null });
      const list = data.takeaways || [];
      this.#lessonList = list;
      if (!list.length) {
        panel.innerHTML = `<h3>Upgrades</h3><p class="muted sm">No upgrades suggested.</p>`;
        return;
      }
      panel.innerHTML = `<h3>Upgrades</h3>
        <p class="muted sm">Saved like session takeaways, to the scope each one names.</p>
        ${list
          .map(
            (t, i) => `<label class="work-lesson">
              <input type="checkbox" data-lesson="${i}" checked />
              <span><strong>${escapeText(t.title || "")}</strong> <span class="work-badge">${escapeText(t.scope || "project")}</span><br /><span class="muted">${escapeText(t.body || "")}</span></span>
            </label>`,
          )
          .join("")}
        <button type="button" class="sm" data-action="save-lessons">Save upgrades</button>`;
    } catch (e) {
      panel.innerHTML = `<h3>Upgrades</h3><p class="error">${escapeText(e instanceof ApiError ? e.message : "Could not compile lessons.")}</p>`;
    }
  }

  #lessonList = [];

  async #saveLessons() {
    const panel = this.querySelector("[data-lessons]");
    const selected = [...panel.querySelectorAll("[data-lesson]:checked")]
      .map((el) => this.#lessonList[Number(el.dataset.lesson)])
      .filter(Boolean);
    if (!selected.length) {
      showToast("Pick at least one upgrade");
      return;
    }
    try {
      await api.post(`/works/${this.#workId}/lessons/save`, { takeaways: selected });
      showToast(selected.length === 1 ? "Upgrade saved" : `${selected.length} upgrades saved`);
      panel.hidden = true;
      panel.innerHTML = "";
    } catch (e) {
      showToast(e instanceof ApiError ? e.message : "Could not save the upgrades");
    }
  }

  async #merge() {
    try {
      const preview = await api.get(`/works/${this.#workId}/merge`);
      if (preview.blocked) {
        showToast(preview.blocked);
        return;
      }
      const lines = (preview.branches || [])
        .map((b) => {
          const n = (b.commits || []).length;
          return `${b.branch} (${n} commit${n === 1 ? "" : "s"})`;
        })
        .join("\n");
      const ok = await askConfirm({
        title: `Merge into ${preview.base}?`,
        message: `Each frozen node's branch is merged into ${preview.base} in ${preview.repo} with a merge commit. Nothing is pushed.\n\n${lines}`,
        confirmLabel: "Merge",
      });
      if (!ok) return;
      const result = await api.post(`/works/${this.#workId}/merge`);
      const n = (result.merged || []).length;
      showToast(n === 0 ? "Nothing new to merge" : n === 1 ? "Merged 1 branch" : `Merged ${n} branches`);
    } catch (e) {
      showToast(e instanceof ApiError ? e.message : "Could not merge");
    }
  }
}

customElements.define("dync-work-view", DyncWorkView);
