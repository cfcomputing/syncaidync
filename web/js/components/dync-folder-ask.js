import { DyncElement, html } from "../lib/element.js";
import { api, ApiError } from "../lib/api.js";
import { store } from "../lib/store.js";
import { workspaceFor } from "../lib/askwhere.js";
import "./dync-where-form.js";

/**
 * The answer to a question from the lead about which folder to work in: the folder picker,
 * right in the conversation. The pick alone carries on with the request the question came from.
 * Everything it needs is in the journal entry, so it is the same after a reload.
 *
 * Attribute `entry`: the question's journal id. Whoever shows it removes it once the question
 * is settled.
 */
export class DyncFolderAsk extends DyncElement {
  #busy = false;

  mount() {
    const request = store.journal.get(this.#entry)?.folder_for || "";
    this.render(
      html`<div class="folder-ask" role="group" aria-label="Where should this run?">
        <p class="folder-ask-for" title="${request}"><strong>Where should this run?</strong> <span>${request}</span></p>
        <dync-where-form scratch action="Work here" repo-note="The work gets a new worktree of it."></dync-where-form>
        <div class="folder-ask-actions">
          <button type="button" class="primary sm" data-work-here>Work here</button>
          <button type="button" class="ghost sm" data-drop-question title="Settle the question without starting anything">Dismiss</button>
        </div>
      </div>`,
    );
    const form = this.querySelector("dync-where-form");
    form.fill(null);
    api
      .get("/repos")
      .then((data) => this.isConnected && (form.repos = data?.repos))
      .catch(() => {});
    this.on(this, "click", (ev) => {
      if (ev.target.closest("[data-work-here]")) this.#answer();
      else if (ev.target.closest("[data-drop-question]")) {
        this.#send(() => api.post(`/lead/journal/${encodeURIComponent(this.#entry)}/dismiss`));
      }
    });
  }

  get #entry() {
    return this.getAttribute("entry") || "";
  }

  #answer() {
    return this.#send(async () => {
      const choice = await this.querySelector("dync-where-form").take({ check: false });
      if (choice) await api.post("/lead/ask", { answers: this.#entry, workspace: workspaceFor(choice) });
    });
  }

  /** Do it once at a time. What went wrong shows under the picker, and the pick stays. */
  async #send(work) {
    if (this.#busy) return;
    this.#busy = true;
    this.toggleAttribute("aria-busy", true);
    try {
      await work();
    } catch (e) {
      if (this.isConnected) {
        this.querySelector("dync-where-form").setError(e instanceof ApiError ? e.message : "Could not reach the lead.");
      }
    } finally {
      this.#busy = false;
      this.toggleAttribute("aria-busy", false);
    }
  }
}

if (typeof customElements !== "undefined" && !customElements.get("dync-folder-ask")) {
  customElements.define("dync-folder-ask", DyncFolderAsk);
}
