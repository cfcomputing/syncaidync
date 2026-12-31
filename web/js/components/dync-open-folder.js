import { DyncElement, html } from "../lib/element.js";
import { api, ApiError } from "../lib/api.js";
import { store } from "../lib/store.js";
import { openDialog, setBusy } from "../lib/dialog.js";
import { looksLikePath } from "../lib/folderpick.js";
import { folderName, nameProblem, recentFolders, sessionFor, targetPath } from "../lib/openfolder.js";
import * as route from "../lib/route.js";
import "./dync-folder-picker.js";

/**
 * Open any folder, or a new one, to edit its files beside a terminal. It is a shell session in
 * that folder; a folder that is open already goes back to the session it has.
 */
export class DyncOpenFolder extends DyncElement {
  #busy = false;

  mount() {
    this.render(
      html`<dialog class="new-session-dialog pick-where-dialog" aria-labelledby="open-folder-title">
        <form class="dialog-body" data-form novalidate>
          <h2 id="open-folder-title">Open folder</h2>
          <p class="hint">Edit its files beside a terminal. No agent runs.</p>
          <fieldset data-recent hidden>
            <legend>Recent</legend>
            <div class="choice-row" data-recent-row></div>
          </fieldset>
          <dync-folder-picker action="Open"></dync-folder-picker>
          <label>
            <span>New folder inside it</span>
            <input name="new_folder" maxlength="200" autocomplete="off" spellcheck="false" placeholder="Optional: a name makes the folder and opens it" />
          </label>
          <p class="error" data-error role="alert" hidden></p>
          <div class="dialog-actions">
            <button type="button" class="ghost" data-cancel>Cancel</button>
            <button type="submit" class="primary">Open</button>
          </div>
        </form>
      </dialog>`,
    );
    const form = this.querySelector("[data-form]");
    this.on(this, "click", (ev) => {
      if (ev.target.closest("[data-cancel]")) return void this.querySelector("dialog").close();
      const recent = ev.target.closest("[data-recent-path]");
      if (recent) this.#open(recent.dataset.recentPath, "");
    });
    this.on(form, "submit", (ev) => {
      ev.preventDefault();
      this.#open(this.querySelector("dync-folder-picker").workspace().path, form.new_folder.value.trim());
    });
    this.on(form, "input", () => this.#setError(""));
    this.on(this, "folder-browse", () => this.#setError(""));
  }

  open() {
    const dialog = this.querySelector("dialog");
    if (dialog.open) return;
    const recent = recentFolders(store.sessions);
    this.querySelector("[data-recent]").hidden = !recent.length;
    this.querySelector("[data-recent-row]").replaceChildren(
      ...recent.map((r) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "choice";
        b.dataset.recentPath = r.path;
        b.title = r.path;
        b.textContent = r.name;
        return b;
      }),
    );
    this.querySelector('[name="new_folder"]').value = "";
    this.#setError("");
    const picker = this.querySelector("dync-folder-picker");
    picker.fill({});
    picker.setKind("folder");
    openDialog(dialog, { focus: this.querySelector("[data-recent-path]") || picker.firstField, closeOnBackdrop: false });
  }

  #setError(text) {
    const el = this.querySelector("[data-error]");
    el.hidden = !text;
    el.textContent = text;
  }

  async #open(folder, name) {
    if (this.#busy) return;
    if (!looksLikePath(folder)) {
      this.#setError(folder ? "Give the folder’s full path, starting with / or ~/." : "Pick or type a folder path.");
      return;
    }
    const problem = nameProblem(name);
    if (problem) return void this.#setError(problem);
    const form = this.querySelector("[data-form]");
    this.#busy = true;
    this.#setError("");
    setBusy(form, true);
    let session = null;
    try {
      session = await this.#session(targetPath(await this.#realPath(folder), name), !!name);
    } catch (err) {
      this.#setError(err instanceof ApiError ? err.message : "Could not open that folder.");
    } finally {
      this.#busy = false;
      setBusy(form, false);
    }
    if (!session) return;
    this.querySelector("dialog").close();
    // The event stream may bring it a moment later than this answer.
    if (!store.sessions.has(session.id)) store.sessions.set(session.id, session);
    route.go({ name: "session", id: session.id, tool: "files" });
  }

  /** The path the server knows a folder by, so an open one is recognised however it was typed. */
  async #realPath(folder) {
    try {
      return (await api.get(`/folders?path=${encodeURIComponent(folder)}`)).path || folder;
    } catch {
      // Folders outside the ones you can browse still open by their path.
      return folder;
    }
  }

  /** The session for a folder, or null when you chose to stay with unsaved edits. */
  async #session(path, create) {
    const has = sessionFor(store.sessions, path);
    const here = document.querySelector("dync-workspace");
    if (here && !(await here.confirmLeave())) return null;
    if (has?.live) return has;
    if (has) return api.post(`/sessions/${has.id}/resume`);
    return api.post("/sessions", {
      agent: "shell",
      model: null,
      title: folderName(path).slice(0, 120),
      prompt: null,
      autonomy: false,
      workspace: { kind: "folder", path, create },
    });
  }
}

if (typeof customElements !== "undefined" && !customElements.get("dync-open-folder")) {
  customElements.define("dync-open-folder", DyncOpenFolder);
}

export function openFolder() {
  let el = document.querySelector("dync-open-folder");
  if (!el) {
    el = document.createElement("dync-open-folder");
    document.body.appendChild(el);
  }
  el.open();
}
