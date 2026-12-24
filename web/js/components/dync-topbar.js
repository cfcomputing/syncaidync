import { DyncElement, html, raw } from "../lib/element.js";
import { brandMark, wordmark } from "../lib/brand.js";
import { icon } from "../lib/icons.js";
import * as themes from "../lib/themes.js";
import * as prefs from "../lib/prefs.js";
import { openAsk, questionsCount } from "./dync-ask.js";
import { openQuestions } from "../lib/journal.js";
import { nodeWaitLabel } from "../lib/nodewait.js";
import { openImport } from "./dync-import.js";
import { openSettings } from "./dync-settings.js";
import { store } from "../lib/store.js";
import { queueCounts, queueSessions } from "../lib/queue.js";
import { draftWorks, gateClassLabel, gatedWorks, queueWithGates, strictestGate } from "../lib/work.js";
import { openMenuBelow, closeMenu } from "../lib/menu.js";
import { stateLabel } from "../lib/labels.js";
import * as route from "../lib/route.js";
import { api } from "../lib/api.js";
import { loadLabel } from "../lib/load.js";

/**
 * A top-bar button: small icon with a short label under it.
 * @param {{ icon: string, label: string, title?: string, attrs?: string, cls?: string }} o
 */
export function tbButton(o) {
  const title = o.title || o.label;
  return `<button type="button" class="tb-btn${o.cls ? ` ${o.cls}` : ""}" title="${title}" aria-label="${title}" ${o.attrs || ""}>
    <span class="tb-icon">${icon(o.icon)}</span><span class="tb-label">${o.label}</span>
  </button>`;
}

const BLOCKED_SHORT = {
  approval: "Needs approval",
  question: "Has a question",
  startup: "Needs a look",
};

/** Menu line for one Your-move session. */
function queueItemLabel(session) {
  const raw = String(session?.title || "").trim() || "Untitled";
  const title = raw.length > 36 ? `${raw.slice(0, 33)}…` : raw;
  let status = nodeWaitLabel(session) || stateLabel(session);
  if (session?.state === "blocked") {
    status = BLOCKED_SHORT[session.blocked?.kind] || "Blocked on you";
  }
  return `${title} · ${status}`;
}

export class DyncTopbar extends DyncElement {
  #layout = "rows";
  #load = null;
  #loadTimer = null;

  mount() {
    const board = prefs.get("board", { layout: "rows", collapsed: [], free: {} });
    this.#layout = board?.layout || "rows";

    this.render(
      html`<header class="topbar">
        <a class="brand" href="#/" aria-label="SyncAiDync Board">
          ${raw(brandMark(28))}
          ${raw(wordmark())}
        </a>
        <div class="topbar-session" data-slot="session" hidden></div>
        <div class="topbar-actions">
          <span class="reconnect" hidden data-slot="reconnect">Reconnecting…</span>
          <span class="load-chip" data-slot="load" hidden title=""></span>

          <button type="button" class="queue-pill" data-slot="queue" data-action="queue" hidden
            aria-live="polite" aria-haspopup="menu" aria-expanded="false">
            <span class="dot"></span>
            <span data-queue-label>Your move</span>
          </button>

          <div class="tb-group" role="group" aria-label="Workspace tools" data-slot="tools" hidden>
            ${raw(tbButton({ icon: "terminal", label: "Terminal", attrs: 'data-workspace-tool="terminal"' }))}
            ${raw(tbButton({ icon: "folder", label: "Files", attrs: 'data-workspace-tool="files"' }))}
            ${raw(tbButton({ icon: "diff", label: "Changes", attrs: 'data-workspace-tool="changes"' }))}
            ${raw(tbButton({ icon: "info", label: "Session", attrs: 'data-workspace-tool="session"' }))}
          </div>

          <div class="tb-group" role="group" aria-label="Layout" data-board-only>
            ${raw(tbButton({ icon: "rows", label: "Rows", attrs: 'data-layout="rows"' }))}
            ${raw(tbButton({ icon: "grid", label: "Grid", attrs: 'data-layout="grid"' }))}
            ${raw(tbButton({ icon: "free", label: "Free", attrs: 'data-layout="free"' }))}
            ${raw(tbButton({ icon: "tidy", label: "Tidy", title: "Tidy free layout", attrs: 'data-action="tidy" data-slot="tidy" hidden' }))}
          </div>

          <div class="tb-group" role="group" aria-label="App">
            ${raw(tbButton({ icon: "plus", label: "Ask", title: "Ask the lead (Alt+N): say what you want; it routes the work into a graph", cls: "tb-primary", attrs: 'data-action="ask"' }))}
            ${raw(tbButton({ icon: "graph", label: "Center", title: "Command center: the lead at the core and every work around it", attrs: 'data-action="center"' }))}
            ${raw(tbButton({ icon: "journal", label: "Journal", title: "Journal: what happened in your works, and notes for the lead", attrs: 'data-action="journal"' }))}
            ${raw(tbButton({ icon: "pull-request", label: "Pulls", title: "Pull requests", attrs: 'data-action="pulls"' }))}
            ${raw(tbButton({ icon: "import", label: "Import", title: "Import history", attrs: 'data-action="import" data-board-only' }))}
            <button type="button" class="tb-btn" data-action="settings" title="Settings: appearance, accent theme, alerts" aria-label="Settings">
              <span class="tb-icon">${raw(icon("gear"))}<span class="update-dot" hidden data-update-dot></span></span><span class="tb-label">Settings</span>
            </button>
          </div>
        </div>
      </header>`,
    );

    this.on(this, "click", (ev) => {
      if (ev.target.closest("a.brand")) {
        if (!ev.metaKey && !ev.ctrlKey && !ev.shiftKey && !ev.altKey) {
          ev.preventDefault();
          this.#navigate({ name: "board" });
        }
        return;
      }
      const button = ev.target.closest("button");
      if (!button || !this.contains(button)) return;

      const tool = button.dataset.workspaceTool;
      if (tool) {
        this.dispatchEvent(new CustomEvent("dync-workspace-tool", { bubbles: true, detail: tool }));
        return;
      }

      const action = button.dataset.action;
      if (action === "ask") {
        ev.preventDefault();
        openAsk();
        return;
      }
      if (action === "tidy") {
        window.dispatchEvent(new CustomEvent("dync-tidy"));
        return;
      }
      if (action === "queue") {
        this.#openQueueMenu(button);
        return;
      }
      if (action === "pulls") {
        this.#navigate({ name: "pulls" });
        return;
      }
      if (action === "center") {
        this.#navigate({ name: "center" });
        return;
      }
      if (action === "journal") {
        this.#navigate({ name: "journal" });
        return;
      }
      if (action === "import") {
        openImport();
        return;
      }
      if (action === "settings") {
        openSettings();
        return;
      }

      const layout = button.dataset.layout;
      if (layout) {
        this.#layout = layout;
        this.#syncLayout();
        window.dispatchEvent(new CustomEvent("dync-layout", { detail: { layout } }));
      }
    });

    this.setRoute(route.current());
    this.#syncQueue();
    this.#syncLoad();
    this.#startLoadPoll();
    const unsub = store.subscribe(() => {
      this.#syncQueue();
      this.#syncLoad();
    });
    this.cleanup(unsub);
    this.cleanup(() => this.#stopLoadPoll());
    this.on(window, "dync-queue", () => this.#syncQueue());
    // Day and night use different shades of the accent theme.
    this.on(window, "dync-appearance", () => themes.applyTheme(themes.currentName()));
    this.on(window, "dync-layout-state", (ev) => {
      if (ev.detail?.layout) {
        this.#layout = ev.detail.layout;
        this.#syncLayout();
      }
    });

    const paintUpdate = () => {
      const available = !!store.update?.newer;
      this.querySelector("[data-update-dot]").hidden = !available;
      this.querySelector('[data-action="settings"]').ariaLabel = available
        ? "Settings, update available"
        : "Settings";
    };
    this.on(window, "dync-update", paintUpdate);
    paintUpdate();

    // Alt+N: Ask the lead. (On macOS Alt+N types a dead key, so match the physical key.)
    this.on(window, "keydown", (ev) => {
      if (ev.altKey && !ev.metaKey && !ev.ctrlKey && (ev.code === "KeyN" || ev.key === "n" || ev.key === "N")) {
        ev.preventDefault();
        openAsk();
      }
    });
  }

  #navigate(destination, focusId) {
    this.dispatchEvent(new CustomEvent("dync-navigate", {
      bubbles: true,
      detail: { destination, focusId },
    }));
  }

  #openQueueMenu(pill) {
    const merged = queueWithGates(queueSessions(store.sessions), store.works);
    const questions = openQuestions(store.journal.values());
    if (!merged.length && !questions.length) return;
    if (pill.getAttribute("aria-expanded") === "true") {
      closeMenu();
      pill.setAttribute("aria-expanded", "false");
      return;
    }
    const items = merged.map((item) => {
      if (item.kind === "draft") {
        return { id: `work:${item.id}`, label: `${item.work.title || "Work"} · Ready to start` };
      }
      if (item.kind === "work") {
        const n = item.work.gates?.length || 0;
        const cls = strictestGate(item.work);
        const gate = n > 1 ? `${n} gates` : cls ? `${gateClassLabel(cls)} gate` : "Gate";
        return {
          id: `work:${item.id}`,
          label: `${item.work.title || "Work"} · ${gate}`,
        };
      }
      return { id: `session:${item.id}`, label: queueItemLabel(item.session) };
    });
    for (const q of questions) {
      const t = String(q.text || "");
      items.unshift({ id: `ask:${q.id}`, label: `Lead asks · ${t.length > 48 ? `${t.slice(0, 45)}…` : t}` });
    }
    const menu = openMenuBelow(pill, items, (id) => this.#pickQueueItem(id));
    menu.classList.add("queue-menu");
    pill.setAttribute("aria-expanded", "true");
    menu._onClose = () => pill.setAttribute("aria-expanded", "false");
  }

  /** Board: jump to the card or work. Elsewhere: open that session's workspace. */
  #pickQueueItem(id) {
    if (!id) return;
    if (id.startsWith("ask:")) {
      openAsk();
      return;
    }
    if (id.startsWith("work:")) {
      this.#navigate({ name: "work", id: id.slice(5) });
      return;
    }
    const sessionId = id.startsWith("session:") ? id.slice(8) : id;
    const session = store.sessions.get(sessionId);
    const onBoard = !session?.work || !store.works.has(session.work) || prefs.get("show-work-sessions", false);
    if (route.current().name === "board" && onBoard) {
      this.#navigate({ name: "board" }, sessionId);
      return;
    }
    this.#navigate({ name: "session", id: sessionId });
  }

  /** The empty area after the brand that the workspace fills with its session controls. */
  sessionSlot() {
    return this.querySelector('[data-slot="session"]');
  }

  setRoute(current) {
    for (const control of this.querySelectorAll("[data-board-only]")) {
      control.hidden = current.name !== "board";
    }
    this.querySelector('[data-slot="tools"]').hidden = current.name !== "session" || current.solo;
    const center = this.querySelector('[data-action="center"]');
    if (current.name === "center") center?.setAttribute("aria-current", "page");
    else center?.removeAttribute("aria-current");
    const journal = this.querySelector('[data-action="journal"]');
    if (current.name === "journal") journal?.setAttribute("aria-current", "page");
    else journal?.removeAttribute("aria-current");
    this.#syncLayout();
  }

  #syncLayout() {
    for (const b of this.querySelectorAll("[data-layout]")) {
      b.classList.toggle("active", b.getAttribute("data-layout") === this.#layout);
    }
    const tidyBtn = this.querySelector('[data-slot="tidy"]');
    if (tidyBtn) tidyBtn.hidden = route.current().name !== "board" || this.#layout !== "free";
  }

  #syncQueue() {
    const pill = this.querySelector('[data-slot="queue"]');
    if (!pill) return;
    const counts = queueCounts(store.sessions);
    const gated = gatedWorks(store.works);
    const gates = gated.length;
    const gateCount = gated.reduce((n, w) => n + (w.gates?.length || 0), 0);
    const drafts = draftWorks(store.works).length;
    const asks = questionsCount();
    const total = counts.total + gates + drafts + asks;
    const label = pill.querySelector("[data-queue-label]");
    if (total === 0) {
      if (pill.getAttribute("aria-expanded") === "true") closeMenu();
      pill.hidden = true;
      pill.classList.remove("has-count");
      pill.setAttribute("aria-expanded", "false");
      if (label) label.textContent = "Your move";
      pill.title = "Your move";
      return;
    }
    pill.hidden = false;
    pill.classList.add("has-count");
    const text = total === 1 ? "Your move · 1" : `Your move · ${total}`;
    if (label) label.textContent = text;
    const parts = [];
    if (counts.blocked) parts.push(`${counts.blocked} blocked`);
    if (counts.ready) parts.push(`${counts.ready} ready`);
    if (gateCount) parts.push(`${gateCount} gate${gateCount === 1 ? "" : "s"}`);
    if (drafts) parts.push(`${drafts} work${drafts === 1 ? "" : "s"} to start`);
    if (asks) parts.push(`${asks} question${asks === 1 ? "" : "s"} from the lead`);
    pill.title = parts.join(", ") || "Your move";
  }

  setConnected(connected) {
    const el = this.querySelector('[data-slot="reconnect"]');
    if (el) el.hidden = !!connected;
    if (connected) this.#startLoadPoll();
    else this.#stopLoadPoll();
  }

  #startLoadPoll() {
    if (this.#loadTimer != null) return;
    const tick = () => {
      this.#refreshLoad();
    };
    tick();
    this.#loadTimer = window.setInterval(tick, 3000);
  }

  #stopLoadPoll() {
    if (this.#loadTimer != null) {
      window.clearInterval(this.#loadTimer);
      this.#loadTimer = null;
    }
  }

  async #refreshLoad() {
    try {
      this.#load = await api.get("/load");
      this.#syncLoad();
    } catch {
      // Keep the last chip; the reconnect banner covers hard failures.
    }
  }

  #syncLoad() {
    const el = this.querySelector('[data-slot="load"]');
    if (!el) return;
    const { text, title } = loadLabel(this.#load, store.sessions || []);
    if (!text) {
      el.hidden = true;
      el.textContent = "";
      el.title = "";
      return;
    }
    el.hidden = false;
    el.textContent = text;
    el.title = title || text;
  }
}

if (typeof customElements !== "undefined" && !customElements.get("dync-topbar")) {
  customElements.define("dync-topbar", DyncTopbar);
}
