import { DyncElement, html } from "../lib/element.js";
import { openDialog } from "../lib/dialog.js";
import { normalizeChoice } from "../lib/askwhere.js";
import "./dync-folder-picker.js";

/** The dialog behind "Browse repositories and folders…" in the driver. */
export class DyncPickWhere extends DyncElement {
  /** Called once with the choice, or null when it was cancelled. */
  done = () => {};
  #kind = "worktree";
  #choice = null;
  /** The picked workspace a warning was shown for: using it again takes it anyway. */
  #warned = "";

  mount() {
    this.render(
      html`<dialog class="new-session-dialog pick-where-dialog" aria-labelledby="pick-where-title">
        <form class="dialog-body" data-form novalidate>
          <h2 id="pick-where-title">Where new works run</h2>
          <div class="choice-row" role="group" aria-label="Workspace kind">
            <button type="button" class="choice" data-kind="worktree">New worktree</button>
            <button type="button" class="choice" data-kind="folder">Existing folder</button>
          </div>
          <dync-folder-picker action="Use" repo-note="New works run in new worktrees of it." base="checked-out"></dync-folder-picker>
          <p class="error" data-error role="alert" hidden></p>
          <div class="dialog-actions">
            <button type="button" class="ghost" data-cancel>Cancel</button>
            <button type="submit" class="primary" data-use>Use</button>
          </div>
        </form>
      </dialog>`,
    );
    const dialog = this.querySelector("dialog");
    this.on(this, "click", (ev) => {
      if (ev.target.closest("[data-cancel]")) return void dialog.close();
      const kind = ev.target.closest("[data-kind]");
      if (kind) this.#setKind(kind.dataset.kind);
    });
    this.on(this.querySelector("[data-form]"), "submit", (ev) => {
      ev.preventDefault();
      this.#use();
    });
    // What was wrong with the last pick says nothing about the next one.
    const picker = this.querySelector("dync-folder-picker");
    this.on(picker, "input", () => this.#setError(""));
    this.on(picker, "folder-browse", () => this.#setError(""));
  }

  /** @param {{ choice: object, repos: { path: string, name: string }[] }} opts */
  open({ choice, repos }) {
    const c = normalizeChoice(choice);
    const picker = this.querySelector("dync-folder-picker");
    picker.repos = repos;
    picker.fill({
      repo: c.mode === "worktree" ? c.path : "",
      folder: c.mode === "folder" ? c.path : "",
      base: c.base || "",
    });
    this.#setKind(c.mode === "folder" ? "folder" : "worktree");
    const dialog = this.querySelector("dialog");
    openDialog(dialog, { focus: picker.firstField, closeOnBackdrop: false });
    // After openDialog, so the caller has the last word on where focus goes.
    this.on(dialog, "close", () => {
      this.done(this.#choice);
      this.remove();
    });
  }

  /** Repositories that arrive after the dialog opened. */
  set repos(list) {
    this.querySelector("dync-folder-picker").repos = list;
  }

  #setKind(kind) {
    this.#kind = kind;
    for (const b of this.querySelectorAll("[data-kind]")) {
      b.classList.toggle("on", b.dataset.kind === kind);
      b.setAttribute("aria-pressed", b.dataset.kind === kind ? "true" : "false");
    }
    this.#setError("");
    this.querySelector("dync-folder-picker").setKind(kind);
  }

  #setError(text) {
    const el = this.querySelector("[data-error]");
    el.hidden = !text;
    el.textContent = text;
  }

  async #use() {
    const picker = this.querySelector("dync-folder-picker");
    const button = this.querySelector("[data-use]");
    const ws = picker.workspace();
    const path = ws.kind === "worktree" ? ws.repo : ws.path;
    if (!path) {
      this.#setError(this.#kind === "worktree" ? "Pick or type a repository path." : "Pick or type a folder path.");
      picker.firstField.focus();
      return;
    }
    const key = JSON.stringify(ws);
    if (key !== this.#warned) {
      button.disabled = true;
      const problem = await picker.check();
      if (!this.isConnected) return;
      button.disabled = false;
      // Something else was picked while the check ran.
      if (JSON.stringify(picker.workspace()) !== key) return;
      if (problem) {
        this.#warned = key;
        this.#setError(`${/[.!?]$/.test(problem) ? problem : `${problem}.`} Press Use again to use it anyway.`);
        button.focus();
        return;
      }
    }
    this.#choice = normalizeChoice({ mode: ws.kind, path, base: ws.base });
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
