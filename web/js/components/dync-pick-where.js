import { DyncElement, html } from "../lib/element.js";
import { openDialog } from "../lib/dialog.js";
import "./dync-where-form.js";

/** The dialog behind "Browse repositories and folders…" in the driver. */
export class DyncPickWhere extends DyncElement {
  /** Called once with the choice, or null when it was cancelled. */
  done = () => {};
  #choice = null;

  mount() {
    this.render(
      html`<dialog class="new-session-dialog pick-where-dialog" aria-labelledby="pick-where-title">
        <form class="dialog-body" data-form novalidate>
          <h2 id="pick-where-title">Where new works run</h2>
          <dync-where-form action="Use" repo-note="New works run in new worktrees of it."></dync-where-form>
          <div class="dialog-actions">
            <button type="button" class="ghost" data-cancel>Cancel</button>
            <button type="submit" class="primary" data-use>Use</button>
          </div>
        </form>
      </dialog>`,
    );
    this.on(this.querySelector("[data-cancel]"), "click", () => this.querySelector("dialog").close());
    this.on(this.querySelector("[data-form]"), "submit", (ev) => {
      ev.preventDefault();
      this.#use();
    });
  }

  get #form() {
    return this.querySelector("dync-where-form");
  }

  /** @param {{ choice: object, repos: { path: string, name: string }[] }} opts */
  open({ choice, repos }) {
    this.#form.repos = repos;
    this.#form.fill(choice);
    const dialog = this.querySelector("dialog");
    openDialog(dialog, { focus: this.#form.firstField, closeOnBackdrop: false });
    // After openDialog, so the caller has the last word on where focus goes.
    this.on(dialog, "close", () => {
      this.done(this.#choice);
      this.remove();
    });
  }

  /** Repositories that arrive after the dialog opened. */
  set repos(list) {
    this.#form.repos = list;
  }

  async #use() {
    const button = this.querySelector("[data-use]");
    button.disabled = true;
    const choice = await this.#form.take();
    if (!this.isConnected) return;
    button.disabled = false;
    if (!choice) {
      // The warning says to press it again.
      if (document.activeElement === document.body) button.focus();
      return;
    }
    this.#choice = choice;
    this.querySelector("dialog").close();
  }
}

if (typeof customElements !== "undefined" && !customElements.get("dync-pick-where")) {
  customElements.define("dync-pick-where", DyncPickWhere);
}

/**
 * Pick a repository or a folder for new works.
 * @param {{ choice: object, repos: Promise<object[]> }} opts the current choice, and the
 *   repositories to filter once they are known
 * @returns {Promise<import("../lib/askwhere.js").WhereChoice | null>} null when cancelled
 */
export function pickWhere({ choice, repos }) {
  return new Promise((resolve) => {
    const el = document.createElement("dync-pick-where");
    el.done = resolve;
    document.body.appendChild(el);
    el.open({ choice, repos: [] });
    repos.then((list) => el.isConnected && (el.repos = list));
  });
}
