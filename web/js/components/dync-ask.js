import { DyncElement, html, escapeText } from "../lib/element.js";
import { api, ApiError } from "../lib/api.js";
import { store } from "../lib/store.js";
import { openDialog } from "../lib/dialog.js";
import { actionRefused, latestTurn, openQuestions } from "../lib/journal.js";
import { openNewSession } from "./dync-new-session.js";
import { openNewWork } from "./dync-new-work.js";
import * as prefs from "../lib/prefs.js";
import {
  choiceFromValue,
  choiceValue,
  normalizeChoice,
  whereHint,
  whereOptions,
  workspaceFor,
} from "../lib/askwhere.js";

const MAX_TEXT = 4000;

/** Links for an entry's refs: the work, and the session when it still exists. */
function chipsHtml(refs) {
  if (!refs) return "";
  const chips = [];
  const work = refs.work ? store.works.get(refs.work) : null;
  if (work) {
    chips.push(`<a class="ask-chip" href="#/w/${encodeURIComponent(work.id)}" data-go>${escapeText(work.title || "Work")}</a>`);
  }
  if (refs.session && store.sessions.has(refs.session)) {
    const s = store.sessions.get(refs.session);
    chips.push(`<a class="ask-chip" href="#/s/${encodeURIComponent(refs.session)}" data-go>${escapeText(s.title || "Session")}</a>`);
  }
  return chips.join("");
}

/**
 * Ask the lead: the one place to say what you want. Shows open questions from the lead, the
 * newest turn as it happens, and ways to start a session or a work yourself.
 */
export class DyncAsk extends DyncElement {
  #paintedKey = "";
  #paintedWs = "";
  #repos = [];
  #where = normalizeChoice(prefs.get("ask-where", null));

  mount() {
    this.render(
      html`<dialog class="ask-dialog" aria-labelledby="ask-title">
        <form class="dialog-body ask-body" data-form>
          <header class="ask-head">
            <h2 id="ask-title">Ask the lead</h2>
            <span class="ask-head-tools">
              <button type="button" class="ghost sm ask-follow" data-follow aria-pressed="true"
                title="When on, the lead takes a turn by itself when a node fails or a node's agent asks a question">Follow-ups on</button>
              <a href="#/journal" class="ghost sm ask-journal" data-go>Journal</a>
            </span>
          </header>
          <div class="ask-questions" data-questions hidden></div>
          <textarea name="text" rows="3" maxlength="${MAX_TEXT}" aria-label="Message for the lead"
            placeholder="Say what you want done, or answer the lead. It routes the work into a graph."></textarea>
          <div class="ask-where">
            <label class="ask-where-pick">
              <span>Where</span>
              <select name="where" data-where aria-describedby="ask-where-hint"></select>
            </label>
            <span class="ask-where-other" data-where-other hidden>
              <select name="where_kind" aria-label="Kind of workspace">
                <option value="worktree">New worktree</option>
                <option value="folder">Existing folder</option>
              </select>
              <input name="where_path" autocomplete="off" spellcheck="false" placeholder="~/code/app"
                aria-label="Repository or folder path" />
              <button type="button" class="ghost sm" data-where-use>Use</button>
            </span>
            <p class="muted sm ask-where-hint" id="ask-where-hint" data-where-hint></p>
          </div>
          <p class="ask-error" data-error role="alert" hidden></p>
          <div class="ask-row">
            <span class="ask-thinking muted sm" data-thinking role="status" hidden><span class="journal-dot" aria-hidden="true"></span>The lead is thinking…</span>
            <span class="muted sm ask-hint">⌘↩ to send</span>
            <button type="submit" class="sm" data-send disabled>Ask</button>
          </div>
          <section class="ask-turn" data-turn aria-live="polite" hidden></section>
          <footer class="ask-foot">
            <span class="muted sm">Or do it yourself:</span>
            <button type="button" class="ghost sm" data-new-session>New session</button>
            <button type="button" class="ghost sm" data-new-work>New work</button>
          </footer>
        </form>
      </dialog>`,
    );
    const dialog = this.querySelector("dialog");
    const form = this.querySelector("[data-form]");
    const text = form.elements.text;
    this.on(form, "input", () => {
      form.querySelector("[data-send]").disabled = !text.value.trim();
    });
    this.on(form, "submit", (ev) => {
      ev.preventDefault();
      this.#send();
    });
    this.on(form.elements.where, "change", () => {
      const value = form.elements.where.value;
      if (value === "other") {
        this.#showOther(true);
        return;
      }
      this.#setWhere(choiceFromValue(value));
    });
    this.on(form.elements.where_path, "keydown", (ev) => {
      if (ev.key === "Enter") {
        ev.preventDefault();
        this.#useOther();
      }
    });
    this.on(text, "keydown", (ev) => {
      if (ev.key === "Enter" && (ev.metaKey || ev.ctrlKey)) {
        ev.preventDefault();
        this.#send();
      }
    });
    this.on(this, "click", (ev) => {
      if (ev.target.closest("[data-go]")) {
        dialog.close();
        return;
      }
      if (ev.target.closest("[data-new-session]")) {
        dialog.close();
        openNewSession();
        return;
      }
      if (ev.target.closest("[data-new-work]")) {
        dialog.close();
        openNewWork();
        return;
      }
      if (ev.target.closest("[data-where-use]")) {
        this.#useOther();
        return;
      }
      if (ev.target.closest("[data-answer]")) text.focus();
      if (ev.target.closest("[data-follow]")) this.#toggleFollow();
    });
    this.cleanup(store.subscribe(() => this.#paint()));
  }

  /** @param {{ text?: string }} [opts] text to start the message with */
  open(opts = {}) {
    const dialog = this.querySelector("dialog");
    if (!dialog) return;
    const box = this.querySelector("textarea");
    if (opts.text && !box.value.trim()) {
      box.value = opts.text;
      this.querySelector("[data-send]").disabled = false;
    }
    if (dialog.open) return void box.focus();
    this.#fillWhere();
    this.#loadRepos();
    this.#paint(true);
    openDialog(dialog, { focus: box });
    queueMicrotask(() => box.setSelectionRange(box.value.length, box.value.length));
  }

  async #loadRepos() {
    try {
      const data = await api.get("/repos");
      this.#repos = Array.isArray(data?.repos) ? data.repos : [];
    } catch {
      this.#repos = [];
    }
    this.#fillWhere();
  }

  /** Fill the Where picker and the line that says where new works land. */
  #fillWhere() {
    const select = this.querySelector("[data-where]");
    if (!select) return;
    const leadDefault = store.leadSettings?.workspace || null;
    const opts = whereOptions(this.#repos, leadDefault, this.#where);
    const loose = opts.filter((o) => !o.group);
    const groups = [...new Set(opts.filter((o) => o.group).map((o) => o.group))];
    const option = (o) => `<option value="${escapeText(o.value)}">${escapeText(o.label)}</option>`;
    select.innerHTML = [
      ...loose.slice(0, 2).map(option),
      ...groups.map(
        (g) =>
          `<optgroup label="${escapeText(g)}">${opts.filter((o) => o.group === g).map(option).join("")}</optgroup>`,
      ),
      ...loose.slice(2).map(option),
    ].join("");
    const other = this.querySelector("[data-where-other]");
    select.value = other.hidden ? choiceValue(this.#where) : "other";
    this.querySelector("[data-where-hint]").textContent = other.hidden
      ? whereHint(this.#where, leadDefault, store.meta?.home || "")
      : "Type the path of a repository or folder, then Use.";
  }

  #setWhere(choice) {
    this.#where = normalizeChoice(choice);
    prefs.set("ask-where", this.#where);
    this.#showOther(false);
  }

  #showOther(on) {
    const other = this.querySelector("[data-where-other]");
    other.hidden = !on;
    this.#fillWhere();
    if (on) {
      const form = this.querySelector("[data-form]");
      const w = this.#where;
      if (w.mode === "worktree" || w.mode === "folder") {
        form.elements.where_kind.value = w.mode;
        form.elements.where_path.value = w.path;
      }
      form.elements.where_path.focus();
    }
  }

  /** Take the typed path. Returns false when there is none. */
  #useOther() {
    const form = this.querySelector("[data-form]");
    const path = form.elements.where_path.value.trim();
    if (!path) {
      form.elements.where_path.focus();
      return false;
    }
    this.#setWhere({ mode: form.elements.where_kind.value, path });
    return true;
  }

  async #toggleFollow() {
    const current = store.leadSettings;
    if (!current) return;
    const error = this.querySelector("[data-error]");
    try {
      await api.put("/lead/settings", { ...current, follow_up: !current.follow_up });
      error.hidden = true;
    } catch (e) {
      error.textContent = e instanceof ApiError ? e.message : "Could not change follow-ups.";
      error.hidden = false;
    }
  }

  async #send() {
    const form = this.querySelector("[data-form]");
    const box = form.elements.text;
    const text = box.value.trim();
    if (!text) return;
    const button = form.querySelector("[data-send]");
    const error = this.querySelector("[data-error]");
    if (!this.querySelector("[data-where-other]").hidden && !this.#useOther()) {
      error.textContent = "Type a path for the work, or pick another place.";
      error.hidden = false;
      return;
    }
    button.disabled = true;
    error.hidden = true;
    try {
      const workspace = workspaceFor(this.#where);
      await api.post("/lead/ask", workspace ? { text, workspace } : { text });
      box.value = "";
    } catch (e) {
      // A toast would sit behind the open dialog, so the error shows here.
      error.textContent =
        e instanceof ApiError && e.status === 404
          ? "This SyncAiDync server is older than the page and has no lead. Restart it from the new build."
          : e instanceof ApiError
            ? e.message
            : "Could not reach the lead.";
      error.hidden = false;
    } finally {
      button.disabled = !box.value.trim();
      box.focus();
    }
  }

  #paint(force = false) {
    const dialog = this.querySelector("dialog");
    if (!dialog || (!dialog.open && !force)) return;
    const follow = store.leadSettings ? store.leadSettings.follow_up !== false : null;
    const leadWs = JSON.stringify(store.leadSettings?.workspace || null);
    const key = `${store.journalRev}|${store.leadThinking}|${store.works.size}|${store.sessions.size}|${follow}|${leadWs}`;
    if (!force && key === this.#paintedKey) return;
    if (leadWs !== this.#paintedWs) {
      this.#paintedWs = leadWs;
      this.#fillWhere();
    }
    this.#paintedKey = key;
    const entries = [...store.journal.values()];

    this.querySelector("[data-thinking]").hidden = !store.leadThinking;
    const followBtn = this.querySelector("[data-follow]");
    followBtn.hidden = follow === null;
    followBtn.setAttribute("aria-pressed", follow ? "true" : "false");
    followBtn.textContent = follow ? "Follow-ups on" : "Follow-ups paused";

    const questions = openQuestions(entries);
    const qBox = this.querySelector("[data-questions]");
    qBox.hidden = questions.length === 0;
    qBox.innerHTML = questions.length
      ? `<p class="ask-label">The lead asks</p>${questions
          .map(
            (q) => `<div class="ask-question">
              <p>${escapeText(q.text)}</p>
              <button type="button" class="ghost sm" data-answer>Answer</button>
            </div>`,
          )
          .join("")}`
      : "";

    const turn = latestTurn(entries);
    const box = this.querySelector("[data-turn]");
    box.hidden = !turn;
    if (!turn) {
      box.innerHTML = "";
      return;
    }
    const waiting = store.leadThinking && !turn.reply;
    box.innerHTML = `
      <p class="ask-label">Last turn</p>
      ${turn.message ? `<p class="ask-you"><span class="jr-kind" data-kind="message">You</span> ${escapeText(turn.message.text)}</p>` : ""}
      ${
        turn.reply
          ? `<p class="ask-reply"><span class="jr-kind" data-kind="reply">Lead</span> ${escapeText(turn.reply.text)}</p>`
          : waiting
            ? `<p class="ask-reply muted">Working on it…</p>`
            : ""
      }
      ${
        turn.actions.length
          ? `<ul class="ask-actions">${turn.actions
              .filter((a) => !a.question)
              .map((a) => {
                const refused = actionRefused(a);
                return `<li${refused ? " data-refused" : ""}>
                  <span class="ask-mark" aria-hidden="true">${refused ? "✕" : "✓"}</span>
                  <span class="ask-what">${escapeText(a.kind === "note" ? `Noted: ${a.text}` : a.text)}</span>
                  ${chipsHtml(a.refs)}
                </li>`;
              })
              .join("")}</ul>`
          : ""
      }`;
  }
}

if (typeof customElements !== "undefined" && !customElements.get("dync-ask")) {
  customElements.define("dync-ask", DyncAsk);
}

/**
 * Open Ask the lead from anywhere.
 * @param {{ text?: string }} [opts]
 */
export function openAsk(opts) {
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
