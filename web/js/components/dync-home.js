import { DyncElement, html, escapeText } from "../lib/element.js";
import { stateLabel } from "../lib/labels.js";
import { nodeStatusLabel } from "../lib/work.js";
import { store } from "../lib/store.js";
import { askLabel, openAsks } from "../lib/asks.js";
import { openAskCard } from "../lib/alerts.js";
import { chooseShown, homeTabs, nodePanel } from "../lib/home.js";
import * as prefs from "../lib/prefs.js";
import * as route from "../lib/route.js";
import "./dync-driver.js";
import "./dync-terminal.js";
import "./dync-center.js";
import "./dync-work-view.js";

const ASKS_SHOWN = 3;
const MIN_TALK = 320;
const MIN_STAGE = 420;

/** What was showing and which works were seen, kept while you visit other screens. */
let lastShown = "";
let known = null;

/**
 * The command center: the conversation with the lead, and beside it the graph that matters now.
 * Works are tabs; Everything is the map of all of them. What needs you sits above the graph.
 */
export class DyncHome extends DyncElement {
  #shown = null;
  #target = null;
  #fixed = "";
  #open = false;
  #tabsKey = "";
  #asksKey = "";

  mount() {
    this.#fixed = this.getAttribute("work-id") || "";
    this.render(
      html`<section class="home" aria-label="Command center">
        <aside class="home-talk">
          <header class="home-panel-head">
            <strong data-heading></strong>
            <span class="muted sm" data-panel-state></span>
            <button type="button" class="ghost sm" data-panel-session title="Open its terminal, files and changes" hidden>Open session</button>
            <button type="button" class="ghost sm" data-close-panel title="Close (Esc)">Close</button>
          </header>
          <div class="home-preview" data-preview role="region" aria-label="Terminal output. Messages go through the lead." hidden></div>
          <dync-driver></dync-driver>
        </aside>
        <div class="home-split" role="separator" tabindex="0" aria-orientation="vertical"
          aria-label="Resize the conversation" title="Drag to resize; double-click resets"></div>
        <div class="home-stage">
          <div class="home-tabs" role="group" aria-label="Works" data-tabs></div>
          <div class="home-planning" data-planning role="status" hidden></div>
          <div class="home-asks" data-asks aria-label="Needs you" role="region" hidden></div>
          <div class="home-view" data-view-host></div>
        </div>
      </section>`,
    );
    this.on(this, "click", (ev) => {
      if (ev.target.closest("[data-close-panel]")) return void this.#close();
      const session = ev.target.closest("[data-panel-session]");
      if (session) return void route.go({ name: "session", id: session.dataset.panelSession });
      if (ev.target.closest("[data-preview]")) return void this.ask();
      if (ev.detail && ev.target.closest(".wg-node") && this.#target?.node) return void this.ask();
      if (this.#fixed) return;
      const tab = ev.target.closest("[data-show]");
      if (tab) return void this.show(tab.dataset.show);
      const ask = ev.target.closest("[data-ask]");
      if (ask) return void openAskCard(ask.dataset.ask);
      // A work named in the conversation opens beside it.
      const link = ev.target.closest('dync-driver a[href^="#/w/"]');
      if (!link || ev.metaKey || ev.ctrlKey || ev.shiftKey) return;
      const id = decodeURIComponent(link.hash.slice(4));
      if (!store.works.has(id)) return;
      ev.preventDefault();
      this.show(id);
    });
    // A node picked on the graph is what the next message is about.
    this.on(this, "work-pick", (ev) => this.#point(ev.detail));
    this.on(this, "driver-clear", () => this.#close());
    this.on(this, "keydown", (ev) => {
      if (ev.key !== "Escape" || ev.defaultPrevented || !this.#open || ev.isComposing) return;
      if (ev.target.closest("textarea, input, select") && ev.target.value) return;
      ev.preventDefault();
      this.#close();
    });
    this.on(this, "center-open-work", (ev) => {
      ev.preventDefault();
      this.show(ev.detail.work);
    });
    this.#mountSplit();
    this.cleanup(store.subscribe(() => this.#sync()));
    this.#sync();
  }

  ask(opts = {}) {
    if ("about" in opts) this.#point(opts.about);
    else if (this.#fixed && !this.#target) this.#point({ work: this.#fixed });
    this.#open = true;
    this.#panel();
    this.querySelector("dync-driver").focusPrompt({ text: opts.text });
  }

  #close() {
    const view = this.querySelector("[data-view-host] > *");
    if (view?.clearSelection) view.clearSelection();
    else this.#point(null);
  }

  #point(about) {
    this.#target = about;
    this.#open = !!about;
    this.#panel();
  }

  #panel() {
    const node = nodePanel(this.#target, store.works, store.sessions);
    if (this.#target?.node && !node) {
      this.#target = null;
      this.#open = false;
    }
    const visible = this.#open || !this.#shown;
    this.toggleAttribute("node-active", !!node);
    this.toggleAttribute("talking", visible);
    this.querySelector("[data-heading]").textContent = node?.title || "Ask the lead";
    this.querySelector("[data-close-panel]").hidden = !this.#shown;
    // An archived session has no terminal here, but its files and changes still open.
    const own = node && store.works.get(node.about.work).nodes.find((n) => n.id === node.about.node).session;
    const open = this.querySelector("[data-panel-session]");
    open.hidden = !own || !store.sessions.has(own);
    open.dataset.panelSession = own || "";
    const preview = this.querySelector("[data-preview]");
    const sid = node?.session;
    this.querySelector("[data-panel-state]").textContent = sid
      ? stateLabel(store.sessions.get(sid))
      : node ? nodeStatusLabel(node.status) : "";
    if ((preview.firstElementChild?.sessionId || null) !== (sid || null)) {
      preview.replaceChildren();
      if (sid) {
        const term = document.createElement("dync-terminal");
        term.setAttribute("readonly", "");
        term.setAttribute("mode", "view");
        term.setAttribute("session", sid);
        preview.append(term);
      }
    }
    preview.hidden = !sid;
    this.querySelector("dync-driver").pointAt(node?.about || this.#target);
  }

  /** Show a work's graph, or "all" for the map. */
  show(id) {
    if (id === this.#shown) return;
    lastShown = id;
    this.#sync();
  }

  #sync() {
    if (!store.hasSessionSnapshot) return;
    if (this.#fixed) {
      this.#paintView(this.#fixed);
      this.#panel();
      return;
    }
    const asks = openAsks(store);
    const busy = !!this.#target || !!this.querySelector("dync-driver textarea")?.value ||
      !!this.querySelector("dync-work-view .work-view-side")?.contains(document.activeElement);
    lastShown = chooseShown({ works: store.works, sessions: store.sessions, asks, current: lastShown, known, busy });
    known = new Set(store.works.keys());
    this.#paintView(lastShown);
    this.#panel();
    this.#paintTabs();
    this.#paintAsks(asks);
    this.#paintPlanning();
  }

  /** Graphs on their way, before there is a work to show. */
  #paintPlanning() {
    const host = this.querySelector("[data-planning]");
    const names = store.planning.map((p) => `“${p.title}”${p.place ? ` in ${p.place}` : ""}`).join(", ");
    const text = names ? `The lead is drawing a graph for ${names}` : "";
    host.hidden = !text;
    if (host.textContent !== text) host.textContent = text;
  }

  #paintView(id) {
    if (this.#shown === id) return;
    this.#shown = id;
    this.#open = false;
    this.#target = null;
    const host = this.querySelector("[data-view-host]");
    const view = host.querySelector("dync-work-view");
    if (id && id !== "all") {
      if (view) return void view.setAttribute("work-id", id);
      const el = document.createElement("dync-work-view");
      if (!this.#fixed) el.setAttribute("embedded", "");
      el.setAttribute("work-id", id);
      host.replaceChildren(el);
      return;
    }
    if (id === "all") return void host.replaceChildren(document.createElement("dync-center"));
    host.innerHTML = `<div class="home-empty">
      <h2>What do you want done?</h2>
      <p>Tell the lead. It draws the graph here, and you can change any node before you press Start.</p>
    </div>`;
  }

  #paintTabs() {
    const tabs = homeTabs(store.works, store.sessions, lastShown);
    const key = JSON.stringify([tabs, lastShown, store.works.size + store.sessions.size > 0]);
    if (key === this.#tabsKey) return;
    this.#tabsKey = key;
    const host = this.querySelector("[data-tabs]");
    const focused = host.contains(document.activeElement) ? document.activeElement.dataset.show : null;
    const button = (id, body, title) =>
      `<button type="button" class="ghost home-tab" data-show="${escapeText(id)}" aria-pressed="${id === lastShown}" title="${escapeText(title)}">${body}</button>`;
    host.hidden = !tabs.length && lastShown !== "all";
    host.innerHTML =
      button("all", "Everything", "The map of every work and session") +
      tabs
        .map((t) =>
          button(
            t.id,
            `<span class="home-dot" data-glow="${t.glow}" aria-hidden="true"></span><span class="home-tab-title">${escapeText(t.title)}</span><span class="home-tab-detail">${escapeText(t.detail)}</span>`,
            t.title,
          ),
        )
        .join("");
    if (focused) host.querySelector(`[data-show="${CSS.escape(focused)}"]`)?.focus();
  }

  #paintAsks(asks) {
    // The graph on screen already has its own Start and Accept.
    const list = asks.filter((a) => !((a.kind === "draft" || a.kind === "gate") && a.work === lastShown));
    const key = JSON.stringify(list.map((a) => [a.key, a.title, a.line]));
    if (key === this.#asksKey) return;
    this.#asksKey = key;
    const host = this.querySelector("[data-asks]");
    host.hidden = !list.length;
    host.innerHTML = list
      .slice(0, ASKS_SHOWN)
      .map(
        (a) => `<div class="home-ask">
          <span class="ask-kind" data-kind="${a.kind}">${escapeText(askLabel(a.kind))}</span>
          <strong>${escapeText(a.title)}</strong>
          <span class="home-ask-line">${escapeText(a.line)}</span>
          <button type="button" class="sm" data-ask="${escapeText(a.key)}">${a.kind === "draft" || a.kind === "gate" ? "Look" : "Answer"}</button>
        </div>`,
      )
      .join("") +
      (list.length > ASKS_SHOWN
        ? `<button type="button" class="ghost sm home-more" data-ask="${escapeText(list[ASKS_SHOWN].key)}">${list.length - ASKS_SHOWN} more</button>`
        : "");
  }

  // ---- the divider ----

  #mountSplit() {
    const split = this.querySelector(".home-split");
    const talk = this.querySelector(".home-talk");
    const home = this.querySelector(".home");
    const apply = (w) => {
      if (!w) return void home.style.removeProperty("--home-talk");
      const max = Math.max(MIN_TALK, home.clientWidth - MIN_STAGE);
      home.style.setProperty("--home-talk", `${Math.round(Math.min(max, Math.max(MIN_TALK, w)))}px`);
    };
    const save = () => prefs.set("home-talk", Math.round(talk.getBoundingClientRect().width));
    apply(prefs.get("home-talk", null));
    let from = null;
    this.on(split, "pointerdown", (ev) => {
      if (ev.button !== 0) return;
      ev.preventDefault();
      split.setPointerCapture(ev.pointerId);
      from = { x: ev.clientX, w: talk.getBoundingClientRect().width };
    });
    this.on(split, "pointermove", (ev) => from && apply(from.w + ev.clientX - from.x));
    const end = () => {
      if (!from) return;
      from = null;
      save();
    };
    this.on(split, "pointerup", end);
    this.on(split, "pointercancel", end);
    this.on(split, "dblclick", () => {
      apply(null);
      prefs.set("home-talk", null);
    });
    this.on(split, "keydown", (ev) => {
      const step = { ArrowLeft: -24, ArrowRight: 24 }[ev.key];
      if (!step) return;
      ev.preventDefault();
      apply(talk.getBoundingClientRect().width + step);
      save();
    });
    this.on(window, "resize", () => apply(prefs.get("home-talk", null)));
  }
}

if (typeof customElements !== "undefined" && !customElements.get("dync-home")) {
  customElements.define("dync-home", DyncHome);
}
