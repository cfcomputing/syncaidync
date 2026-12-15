import { DyncElement, html, raw, escapeText } from "../lib/element.js";
import { api, ApiError } from "../lib/api.js";
import { store } from "../lib/store.js";
import { askConfirm } from "../lib/prompt.js";
import { showToast } from "../lib/toast.js";
import { absoluteTime } from "../lib/time.js";
import { ENTRY_KINDS, entryKindLabel, journalView } from "../lib/journal.js";

const MAX_TEXT = 4000;

/** The lead's journal: what happened in works, and notes you keep for the lead. */
export class DyncJournal extends DyncElement {
  #kind = "";
  #text = "";
  /** @type {{ id: string, draft: string } | null} */
  #editing = null;
  #paintedKey = "";

  mount() {
    const kinds = ENTRY_KINDS.map(
      (k) => `<label><input type="radio" name="kind" value="${k}" /><span>${escapeText(entryKindLabel(k))}</span></label>`,
    ).join("");
    this.render(
      html`<div class="journal">
        <header class="journal-bar">
          <div class="journal-heading">
            <h1>Journal</h1>
            <p class="muted sm">Talk to the lead, see what it did and what happened in your works. Pin what it should always keep in mind.</p>
          </div>
          <div class="journal-tools">
            <div class="segmented" role="radiogroup" aria-label="Show">
              <label><input type="radio" name="kind" value="" checked /><span>All</span></label>
              ${raw(kinds)}
            </div>
            <input type="search" class="journal-search" data-search placeholder="Search the journal" aria-label="Search the journal" />
          </div>
        </header>
        <div class="journal-body">
          <form class="journal-compose" data-compose>
            <textarea name="text" rows="2" maxlength="${MAX_TEXT}" placeholder="Tell the lead what you want, or write a note to keep…" aria-label="Message for the lead"></textarea>
            <div class="journal-compose-row">
              <span class="journal-thinking muted sm" data-thinking role="status" hidden><span class="journal-dot" aria-hidden="true"></span>The lead is thinking…</span>
              <span class="journal-compose-actions">
                <label class="row" title="Pinned notes are read on every turn"><input type="checkbox" name="pinned" /> <span>Pin it</span></label>
                <button type="button" class="ghost sm" data-add disabled>Add note</button>
                <button type="submit" class="sm" data-ask disabled title="⌘↩">Ask the lead</button>
              </span>
            </div>
          </form>
          <div class="journal-list" data-list aria-live="polite"></div>
        </div>
      </div>`,
    );
    const form = this.querySelector("[data-compose]");
    this.on(form, "input", () => this.#syncCompose(form));
    this.on(form, "submit", (ev) => {
      ev.preventDefault();
      this.#ask(form);
    });
    this.on(form.querySelector("[data-add]"), "click", () => this.#addNote(form));
    this.on(form.elements.text, "keydown", (ev) => {
      if (ev.key === "Enter" && (ev.metaKey || ev.ctrlKey)) {
        ev.preventDefault();
        this.#ask(form);
      }
    });
    this.on(this, "change", (ev) => {
      if (ev.target.name !== "kind") return;
      this.#kind = ev.target.value;
      this.#paint(true);
    });
    this.on(this.querySelector("[data-search]"), "input", (ev) => {
      this.#text = ev.target.value;
      this.#paint(true);
    });
    this.on(this.querySelector("[data-list]"), "click", (ev) => this.#onListClick(ev));
    this.on(this.querySelector("[data-list]"), "input", (ev) => {
      if (ev.target.matches("[data-edit-text]") && this.#editing) this.#editing.draft = ev.target.value;
    });
    this.on(this.querySelector("[data-list]"), "keydown", (ev) => {
      if (!ev.target.matches("[data-edit-text]")) return;
      if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        this.#cancelEdit();
      } else if (ev.key === "Enter" && (ev.metaKey || ev.ctrlKey)) {
        ev.preventDefault();
        this.#saveEdit();
      }
    });
    this.cleanup(store.subscribe(() => this.#paint()));
    this.#paint(true);
  }

  #syncCompose(form) {
    const empty = !form.elements.text.value.trim();
    form.querySelector("[data-add]").disabled = empty;
    form.querySelector("[data-ask]").disabled = empty;
  }

  async #send(form, path, body, failed) {
    const text = form.elements.text.value.trim();
    if (!text) return;
    for (const b of form.querySelectorAll("button")) b.disabled = true;
    try {
      await api.post(path, { text, ...body });
      form.reset();
    } catch (e) {
      showToast(e instanceof ApiError ? e.message : failed, { kind: "error" });
    } finally {
      this.#syncCompose(form);
      form.elements.text.focus();
    }
  }

  #addNote(form) {
    return this.#send(form, "/lead/journal", { pinned: form.elements.pinned.checked }, "Could not add the note");
  }

  /** Messages go to the lead; its reply and what it did arrive as entries. */
  #ask(form) {
    return this.#send(form, "/lead/ask", {}, "Could not reach the lead");
  }

  #onListClick(ev) {
    const row = ev.target.closest("[data-entry-id]");
    if (!row) return;
    const id = row.dataset.entryId;
    const entry = store.journal.get(id);
    if (!entry) return;
    if (ev.target.closest("[data-pin]")) return void this.#patch(id, { pinned: !entry.pinned });
    if (ev.target.closest("[data-edit]")) {
      this.#editing = { id, draft: entry.text };
      this.#paint(true);
      const box = this.querySelector(`[data-entry-id="${CSS.escape(id)}"] [data-edit-text]`);
      box?.focus();
      box?.setSelectionRange(box.value.length, box.value.length);
      return;
    }
    if (ev.target.closest("[data-save]")) return void this.#saveEdit();
    if (ev.target.closest("[data-cancel]")) return void this.#cancelEdit();
    if (ev.target.closest("[data-delete]")) return void this.#delete(entry);
  }

  async #patch(id, body) {
    try {
      await api.patch(`/lead/journal/${encodeURIComponent(id)}`, body);
      return true;
    } catch (e) {
      showToast(e instanceof ApiError ? e.message : "Could not change the entry", { kind: "error" });
      return false;
    }
  }

  async #saveEdit() {
    const edit = this.#editing;
    if (!edit) return;
    const entry = store.journal.get(edit.id);
    if (entry && edit.draft.trim() === entry.text) return void this.#cancelEdit();
    if (await this.#patch(edit.id, { text: edit.draft })) this.#cancelEdit();
  }

  #cancelEdit() {
    const id = this.#editing?.id;
    this.#editing = null;
    this.#paint(true);
    if (id) this.querySelector(`[data-entry-id="${CSS.escape(id)}"] [data-edit]`)?.focus();
  }

  async #delete(entry) {
    const ok = await askConfirm({
      title: "Delete this entry?",
      message: entry.pinned
        ? "It is pinned, so the lead reads it every time. Deleting it removes it for good."
        : "The lead will no longer see it. This cannot be undone.",
      confirmLabel: "Delete",
      danger: true,
    });
    if (!ok) return;
    try {
      await api.del(`/lead/journal/${encodeURIComponent(entry.id)}`);
      if (this.#editing?.id === entry.id) this.#editing = null;
    } catch (e) {
      showToast(e instanceof ApiError ? e.message : "Could not delete the entry", { kind: "error" });
    }
  }

  #refsHtml(refs) {
    if (!refs) return "";
    const links = [];
    const work = refs.work ? store.works.get(refs.work) : null;
    if (refs.work) {
      links.push(
        work
          ? `<a href="#/w/${encodeURIComponent(refs.work)}">${escapeText(work.title || "Work")}</a>`
          : `<span class="muted">removed work</span>`,
      );
    }
    if (refs.node && work) {
      const node = (work.nodes || []).find((n) => n.id === refs.node);
      if (node) links.push(`<span>${escapeText(node.title || node.id)}</span>`);
    }
    if (refs.session && store.sessions.has(refs.session)) {
      links.push(`<a href="#/s/${encodeURIComponent(refs.session)}">Session</a>`);
    }
    return links.length ? `<span class="jr-refs">${links.join('<span aria-hidden="true">›</span>')}</span>` : "";
  }

  #entryHtml(e, { withDate }) {
    const editing = this.#editing?.id === e.id;
    const when = new Date(e.at);
    const time = withDate
      ? absoluteTime(e.at)
      : when.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
    const body = editing
      ? `<div class="jr-edit">
          <textarea data-edit-text rows="3" maxlength="${MAX_TEXT}" aria-label="Edit entry">${escapeText(this.#editing.draft)}</textarea>
          <div class="jr-edit-row">
            <span class="muted sm">⌘↩ to save · Esc to cancel</span>
            <button type="button" class="ghost sm" data-cancel>Cancel</button>
            <button type="button" class="sm" data-save>Save</button>
          </div>
        </div>`
      : `<p class="jr-text">${escapeText(e.text)}</p>`;
    return `<article class="jr-entry" data-entry-id="${escapeText(e.id)}" data-kind="${escapeText(e.kind)}"${e.pinned ? " data-pinned" : ""}>
      <header class="jr-head">
        <span class="jr-kind" data-kind="${escapeText(e.question ? "question" : e.kind)}">${escapeText(e.question ? "Asks you" : entryKindLabel(e.kind))}</span>
        <time datetime="${when.toISOString()}" title="${escapeText(absoluteTime(e.at))}">${escapeText(time)}</time>
        ${e.edited_at ? `<span class="muted sm" title="Edited ${escapeText(absoluteTime(e.edited_at))}">edited</span>` : ""}
        ${this.#refsHtml(e.refs)}
        <span class="jr-actions">
          <button type="button" class="ghost sm" data-pin aria-pressed="${e.pinned ? "true" : "false"}">${e.pinned ? "Unpin" : "Pin"}</button>
          ${editing ? "" : `<button type="button" class="ghost sm" data-edit>Edit</button>`}
          <button type="button" class="ghost sm" data-delete aria-label="Delete entry">Delete</button>
        </span>
      </header>
      ${body}
    </article>`;
  }

  /** Repaint when the journal, the filter, or the open edit changed. */
  #paint(force = false) {
    const list = this.querySelector("[data-list]");
    if (!list) return;
    const thinking = this.querySelector("[data-thinking]");
    if (thinking) thinking.hidden = !store.leadThinking;
    const key = `${store.journalRev}|${store.works.size}|${this.#kind}|${this.#text}|${this.#editing?.id || ""}`;
    if (!force && key === this.#paintedKey) return;
    this.#paintedKey = key;
    if (this.#editing && !store.journal.has(this.#editing.id)) this.#editing = null;
    const hadEditFocus = !!document.activeElement?.matches?.("[data-edit-text]");

    const view = journalView(store.journal.values(), { kind: this.#kind, text: this.#text });
    if (view.total === 0) {
      const filtered = this.#kind || this.#text.trim();
      list.innerHTML = `<p class="journal-empty muted">${
        filtered
          ? "Nothing matches."
          : "Nothing in the journal yet. Works write here as they run, and notes you add stay here for the lead."
      }</p>`;
      return;
    }
    const sections = [];
    if (view.pinned.length) {
      sections.push(`<section class="journal-day" aria-label="Pinned">
        <h2>Pinned</h2>
        ${view.pinned.map((e) => this.#entryHtml(e, { withDate: true })).join("")}
      </section>`);
    }
    for (const day of view.days) {
      sections.push(`<section class="journal-day" aria-label="${escapeText(day.label)}">
        <h2>${escapeText(day.label)}</h2>
        ${day.items
          .map((item) => {
            const rows = item.entries.map((e) => this.#entryHtml(e, { withDate: false })).join("");
            return item.turn && item.entries.length > 1
              ? `<div class="jr-turn" role="group" aria-label="A turn with the lead">${rows}</div>`
              : rows;
          })
          .join("")}
      </section>`);
    }
    list.innerHTML = sections.join("");
    if (hadEditFocus) {
      const box = list.querySelector("[data-edit-text]");
      box?.focus();
      box?.setSelectionRange(box.value.length, box.value.length);
    }
  }
}

customElements.define("dync-journal", DyncJournal);
