import { DyncElement, html } from "../lib/element.js";
import { normalizeChoice } from "../lib/askwhere.js";
import "./dync-folder-picker.js";

/**
 * Choose a workspace: its kind, then the repository or folder in the folder picker. It renders
 * into the dialog or card around it, which has the buttons.
 *
 * Attributes:
 * - `action`: the word on the button that takes the choice, for the hints ("Use")
 * - `repo-note`: what happens with a repository, for the hints
 * - `scratch`: offer a new scratch folder too
 */
export class DyncWhereForm extends DyncElement {
  #kind = "worktree";
  /** The workspace a warning was shown for: taking it again takes it anyway. */
  #warned = "";

  mount() {
    this.render(
      html`<div class="choice-row" role="group" aria-label="Workspace kind">
          <button type="button" class="choice" data-kind="worktree">New worktree</button>
          <button type="button" class="choice" data-kind="folder">Existing folder</button>
          ${this.hasAttribute("scratch") ? html`<button type="button" class="choice" data-kind="scratch">Scratch folder</button>` : ""}
        </div>
        <dync-folder-picker action="${this.#action}" repo-note="${this.getAttribute("repo-note") || ""}" base="checked-out"></dync-folder-picker>
        <p class="error" data-error role="alert" hidden></p>`,
    );
    this.on(this, "click", (ev) => {
      const kind = ev.target.closest("[data-kind]");
      if (kind) this.#setKind(kind.dataset.kind);
    });
    // What was wrong with the last pick says nothing about the next one.
    this.on(this.#picker, "input", () => this.setError(""));
    this.on(this.#picker, "folder-browse", () => this.setError(""));
  }

  get #picker() {
    return this.querySelector("dync-folder-picker");
  }

  get #action() {
    return this.getAttribute("action") || "Use";
  }

  /** The repositories to filter. */
  set repos(list) {
    this.#picker.repos = list;
  }

  /** Start from a choice. */
  fill(choice) {
    const c = normalizeChoice(choice);
    this.#picker.fill({
      repo: c.mode === "worktree" ? c.path : "",
      folder: c.mode === "folder" ? c.path : "",
      base: c.base || "",
    });
    this.#setKind(c.mode === "folder" ? "folder" : "worktree");
  }

  get firstField() {
    return this.#kind === "scratch" ? this.querySelector('[data-kind="scratch"]') : this.#picker.firstField;
  }

  #setKind(kind) {
    this.#kind = kind;
    for (const b of this.querySelectorAll("[data-kind]")) {
      b.classList.toggle("on", b.dataset.kind === kind);
      b.setAttribute("aria-pressed", b.dataset.kind === kind ? "true" : "false");
    }
    this.setError("");
    this.#picker.hidden = kind === "scratch";
    if (kind !== "scratch") this.#picker.setKind(kind);
  }

  setError(text) {
    const el = this.querySelector("[data-error]");
    el.hidden = !text;
    el.textContent = text;
  }

  /**
   * The choice, or null with the reason shown. Its path is checked first, and one that looks
   * wrong is taken when it is asked for a second time.
   * @param {{ check?: boolean }} [opts] `check: false` when the server checks it anyway
   * @returns {Promise<import("../lib/askwhere.js").WhereChoice | null>}
   */
  async take({ check = true } = {}) {
    if (this.#kind === "scratch") return { mode: "scratch" };
    const picker = this.#picker;
    const ws = picker.workspace();
    const path = ws.kind === "worktree" ? ws.repo : ws.path;
    if (!path) {
      this.setError(ws.kind === "worktree" ? "Pick or type a repository path." : "Pick or type a folder path.");
      picker.firstField.focus();
      return null;
    }
    const key = JSON.stringify(ws);
    if (check && key !== this.#warned) {
      const problem = await picker.check();
      // Something else was picked while the check ran.
      if (!this.isConnected || JSON.stringify(picker.workspace()) !== key) return null;
      if (problem) {
        this.#warned = key;
        this.setError(`${/[.!?]$/.test(problem) ? problem : `${problem}.`} Press ${this.#action} again to use it anyway.`);
        return null;
      }
    }
    return normalizeChoice({ mode: ws.kind, path, base: ws.base });
  }
}

if (typeof customElements !== "undefined" && !customElements.get("dync-where-form")) {
  customElements.define("dync-where-form", DyncWhereForm);
}
