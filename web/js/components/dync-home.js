import { DyncElement, html, escapeText } from "../lib/element.js";
import { store } from "../lib/store.js";
import { askLabel, openAsks } from "../lib/asks.js";
import { openAskCard } from "../lib/alerts.js";
import { chooseShown, homeTabs } from "../lib/home.js";
import * as prefs from "../lib/prefs.js";
import "./dync-driver.js";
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
  #tabsKey = "";
  #asksKey = "";

  mount() {
    this.render(
      html`<section class="home" aria-label="Command center">
        <dync-driver class="home-talk"></dync-driver>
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
    this.on(this, "work-pick", (ev) => this.querySelector("dync-driver").pointAt(ev.detail));
    this.on(this, "center-open-work", (ev) => {
      ev.preventDefault();
      this.show(ev.detail.work);
    });
    this.#mountSplit();
    this.cleanup(store.subscribe(() => this.#sync()));
    this.#sync();
  }

  /** Show a work's graph, or "all" for the map. */
  show(id) {
    lastShown = id;
    this.querySelector("dync-driver").pointAt(null);
    this.#sync();
  }

  #sync() {
    if (!store.hasSessionSnapshot) return;
    const asks = openAsks(store);
    const busy = !!this.querySelector("dync-node-editor")?.contains(document.activeElement);
    lastShown = chooseShown({ works: store.works, sessions: store.sessions, asks, current: lastShown, known, busy });
    known = new Set(store.works.keys());
    this.#paintView();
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

  #paintView() {
    if (this.#shown === lastShown) return;
    this.#shown = lastShown;
    const host = this.querySelector("[data-view-host]");
    const view = host.querySelector("dync-work-view");
    if (lastShown && lastShown !== "all") {
      if (view) return void view.setAttribute("work-id", lastShown);
      const el = document.createElement("dync-work-view");
      el.setAttribute("embedded", "");
      el.setAttribute("work-id", lastShown);
      host.replaceChildren(el);
      return;
    }
    if (lastShown === "all") return void host.replaceChildren(document.createElement("dync-center"));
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
