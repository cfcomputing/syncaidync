import { DyncElement, html } from "../lib/element.js";
import { store } from "../lib/store.js";
import { openDialog } from "../lib/dialog.js";
import { openQuestions } from "../lib/journal.js";
import { openNewSession } from "./dync-new-session.js";
import { openNewWork } from "./dync-new-work.js";
import * as route from "../lib/route.js";
import "./dync-driver.js";

/** The session or work open on screen, for the driver to point at. */
function onScreen() {
  const r = route.current();
  if (r?.name === "session" && r.id) return { session: r.id };
  if (r?.name === "work" && r.id) return { work: r.id };
  return null;
}

/**
 * Talk to the lead from any screen: the driver in a window, with ways to start a session or
 * a work yourself. In the command center the driver is docked instead.
 */
export class DyncAsk extends DyncElement {
  mount() {
    this.render(
      html`<dialog class="driver-dialog" aria-label="Driver">
        <div class="ask-body">
          <dync-driver></dync-driver>
          <footer class="ask-foot">
            <span class="muted sm">Or do it yourself:</span>
            <button type="button" class="ghost sm" data-new-session>New session</button>
            <button type="button" class="ghost sm" data-new-work>New work</button>
            <button type="button" class="ghost sm ask-close" data-close>Close</button>
          </footer>
        </div>
      </dialog>`,
    );
    const dialog = this.querySelector("dialog");
    this.on(this, "driver-go", () => dialog.close());
    this.on(this, "click", (ev) => {
      if (ev.target.closest("[data-close]")) return void dialog.close();
      if (ev.target.closest("[data-new-session]")) {
        dialog.close();
        openNewSession();
        return;
      }
      if (ev.target.closest("[data-new-work]")) {
        dialog.close();
        openNewWork();
      }
    });
  }

  /**
   * @param {{ text?: string, about?: object | null }} [opts] text to start the message with,
   *   and what to point at; left out, the driver points at the session or work on screen
   */
  open(opts = {}) {
    const dialog = this.querySelector("dialog");
    const term = this.querySelector("dync-driver");
    if (!dialog || !term) return;
    const about = "about" in opts ? opts.about : onScreen();
    if (!dialog.open) openDialog(dialog, { focus: this.querySelector("textarea") });
    queueMicrotask(() => term.focusPrompt({ ...opts, about }));
  }
}

if (typeof customElements !== "undefined" && !customElements.get("dync-ask")) {
  customElements.define("dync-ask", DyncAsk);
}

/**
 * Talk to the lead from anywhere: the docked driver when the command center is showing,
 * otherwise the driver in a window.
 * @param {{ text?: string, about?: object | null }} [opts]
 */
export function openAsk(opts) {
  const docked = document.querySelector("dync-center dync-driver");
  if (docked?.isConnected && docked.offsetParent !== null) {
    docked.focusPrompt(opts);
    return;
  }
  let el = document.querySelector("dync-ask");
  if (!el) {
    el = document.createElement("dync-ask");
    document.body.appendChild(el);
  }
  el.open(opts);
}

/** How many questions from the lead wait for your answer. */
export function questionsCount() {
  return openQuestions(store.journal.values()).length;
}
