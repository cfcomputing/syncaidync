import { DyncElement, html, escapeText } from "../lib/element.js";
import { api, ApiError } from "../lib/api.js";
import { store } from "../lib/store.js";
import { actionRefused, conversation, openQuestions, promptHistory } from "../lib/journal.js";
import * as prefs from "../lib/prefs.js";
import {
  DRIVER_COMMANDS,
  aboutLabel,
  driverCommand,
  normalizeAbout,
  sameAbout,
  thinkingFor,
} from "../lib/driver.js";
import { askConfirm } from "../lib/prompt.js";
import { absoluteTime, relativeTime } from "../lib/time.js";
import {
  choiceFromValue,
  choiceValue,
  normalizeChoice,
  whereHint,
  whereOptions,
  workspaceFor,
} from "../lib/askwhere.js";

const MAX_TEXT = 4000;
/** Lines the prompt grows to before it scrolls. */
const MAX_ROWS = 8;
/** Pixels from the bottom that still count as "reading the newest". */
const STICK = 48;

/** Links for an entry's refs: the work, and the session when it still exists. */
function chipsHtml(refs) {
  if (!refs) return "";
  const chips = [];
  const work = refs.work ? store.works.get(refs.work) : null;
  if (work) {
    chips.push(`<a class="dr-chip" href="#/w/${encodeURIComponent(work.id)}" data-go>${escapeText(work.title || "Work")}</a>`);
  }
  if (refs.session && store.sessions.has(refs.session)) {
    const s = store.sessions.get(refs.session);
    chips.push(`<a class="dr-chip" href="#/s/${encodeURIComponent(refs.session)}" data-go>${escapeText(s.title || "Session")}</a>`);
  }
  return chips.join("");
}

/** One line of the log. */
function rowHtml(row) {
  if (row.type === "day") return `<p class="dr-day" role="separator"><span>${escapeText(row.label)}</span></p>`;
  const e = row.entry;
  const text = escapeText(e.text || "");
  const chips = chipsHtml(e.refs);
  const when = e.at ? ` title="${escapeText(absoluteTime(e.at))}"` : "";
  if (e.kind === "message") {
    return `<div class="dr-row dr-you"${when}><span class="dr-tag">you ›</span><span class="dr-text">${text}${chips}</span><button type="button" class="dr-reuse" data-reuse="${escapeText(e.id)}" title="Put this back in the prompt" aria-label="Put this message back in the prompt">↺</button></div>`;
  }
  if (e.kind === "reply") {
    return `<div class="dr-row dr-lead"${when}><span class="dr-tag">lead</span><span class="dr-text">${text}</span></div>`;
  }
  if (e.kind === "action" && e.question) {
    return `<div class="dr-row dr-ask"${row.open ? " data-open" : ""}><span class="dr-tag">${row.open ? "asks ?" : "asked"}</span><span class="dr-text">${text}${chips}</span></div>`;
  }
  if (e.kind === "action") {
    const refused = actionRefused(e);
    return `<div class="dr-row dr-did"${refused ? " data-refused" : ""}><span class="dr-tag" aria-label="${refused ? "Not done" : "Done"}">${refused ? "✕" : "✓"}</span><span class="dr-text">${text}${chips}</span></div>`;
  }
  if (e.kind === "note") {
    return `<div class="dr-row dr-note"><span class="dr-tag">note</span><span class="dr-text">${text}${chips}</span></div>`;
  }
  return `<div class="dr-row dr-event"><span class="dr-tag">·</span><span class="dr-text">${text}${chips}</span></div>`;
}

/**
 * The driver: one running conversation with the lead, typed into like a terminal.
 * The log is the journal, oldest at the top; the prompt sits under it. Enter sends,
 * Shift+Enter starts a new line, and the up and down arrows walk through what you said before.
 * It can point at a session, a node or a work: messages still go to the lead, with its ids.
 * With the `docked` attribute it can fold down to its prompt line.
 * Fires `driver-go` when a link in it is followed, and `driver-fold` when it folds or opens.
 */
export class DyncDriver extends DyncElement {
  #paintedKey = "";
  #paintedWs = "";
  #repos = [];
  #reposLoaded = false;
  #where = normalizeChoice(prefs.get("ask-where", null));
  /** Index into the prompt history while walking it; -1 means the draft. */
  #recall = -1;
  #draft = "";
  /** What the driver points at: a session, a node or a work. Null means the lead at large. */
  #about = null;
  /** A line from SyncAiDync itself under the log, such as /help; cleared by the next send. */
  #notice = "";
  #timer = 0;

  mount() {
    const docked = this.hasAttribute("docked");
    this.render(
      html`<section class="driver" aria-label="Driver" data-folded="${docked && prefs.get("driver-folded", false) ? "true" : "false"}">
        <header class="driver-head">
          <span class="driver-who"><span class="driver-dot" aria-hidden="true"></span>lead</span>
          <span class="driver-state" data-state role="status"></span>
          <span class="driver-memory" data-memory hidden></span>
          <span class="driver-tools">
            <button type="button" class="ghost sm driver-new" data-new-thread hidden
              title="Start a new conversation with the lead. It still reads the journal. (/new)"
              aria-label="New conversation">New</button>
            <button type="button" class="ghost sm driver-follow" data-follow aria-pressed="true"
              title="When on, the lead takes a turn by itself when a node fails or a node's agent asks a question">Follow-ups on</button>
            <a href="#/journal" class="ghost sm driver-link" data-go>Journal</a>
            ${docked ? html`<button type="button" class="ghost sm driver-fold" data-fold aria-expanded="true" title="Fold the driver">▾</button>` : ""}
          </span>
        </header>
        <div class="driver-log" data-log role="log" aria-label="Conversation with the lead" tabindex="0"></div>
        <form class="driver-prompt" data-form>
          <div class="driver-other" data-where-other hidden>
            <select name="where_kind" aria-label="Kind of workspace">
              <option value="worktree">New worktree</option>
              <option value="folder">Existing folder</option>
            </select>
            <input name="where_path" autocomplete="off" spellcheck="false" placeholder="~/code/app"
              aria-label="Repository or folder path" />
            <button type="button" class="ghost sm" data-where-use>Use</button>
          </div>
          <p class="driver-error" data-error role="alert" hidden></p>
          <label class="driver-line">
            <span class="driver-caret" aria-hidden="true">›</span>
            <span class="driver-target" data-target hidden>
              <span class="driver-target-name" data-target-name></span>
              <button type="button" class="driver-untarget" data-untarget
                title="Talk to the lead about everything (Esc)" aria-label="Stop pointing at it">×</button>
            </span>
            <textarea name="text" rows="1" maxlength="${MAX_TEXT}" spellcheck="true" autocomplete="off"
              aria-label="Message for the lead" aria-describedby="driver-keys"></textarea>
            <button type="submit" class="sm driver-send" data-send disabled title="Send (Enter)">Send</button>
          </label>
          <div class="driver-status">
            <label class="driver-where" title="Where new works from this message run">
              <span>where</span>
              <select name="where" data-where></select>
            </label>
            <span class="driver-hint" data-where-hint></span>
            <span class="driver-keys" id="driver-keys">↵ send · ⇧↵ new line · ↑ earlier · /help</span>
          </div>
        </form>
      </section>`,
    );
    const form = this.querySelector("[data-form]");
    const text = form.elements.text;
    this.on(form, "submit", (ev) => {
      ev.preventDefault();
      this.#send();
    });
    this.on(text, "input", () => {
      this.#recall = -1;
      this.#fit();
    });
    this.on(text, "keydown", (ev) => this.#onKey(ev));
    this.on(form.elements.where, "change", () => {
      const value = form.elements.where.value;
      if (value === "other") return void this.#showOther(true);
      this.#setWhere(choiceFromValue(value));
    });
    this.on(form.elements.where_path, "keydown", (ev) => {
      if (ev.key === "Enter") {
        ev.preventDefault();
        if (this.#useOther()) text.focus();
      }
      if (ev.key === "Escape") {
        ev.preventDefault();
        this.#showOther(false);
        text.focus();
      }
    });
    this.on(this, "click", (ev) => {
      if (ev.target.closest("[data-go]")) {
        this.dispatchEvent(new CustomEvent("driver-go", { bubbles: true }));
        return;
      }
      if (ev.target.closest("[data-where-use]")) {
        if (this.#useOther()) text.focus();
        return;
      }
      if (ev.target.closest("[data-follow]")) return void this.#toggleFollow();
      if (ev.target.closest("[data-fold]")) return void this.#setFolded(!this.#folded());
      if (ev.target.closest("[data-new-thread]")) return void this.#newThread();
      const reuse = ev.target.closest("[data-reuse]");
      if (reuse) {
        const entry = store.journal.get(reuse.dataset.reuse);
        if (entry) {
          text.value = entry.text || "";
          this.#recall = -1;
          this.#fit();
          text.focus();
          text.setSelectionRange(text.value.length, text.value.length);
        }
        return;
      }
      if (ev.target.closest("[data-untarget]")) {
        this.pointAt(null);
        text.focus();
        return;
      }
      if (ev.target.closest("[data-answer]")) text.focus();
    });
    this.cleanup(store.subscribe(() => this.#paint()));
    this.cleanup(() => clearInterval(this.#timer));
    this.#fillWhere();
    this.#paint(true);
  }

  /**
   * Put the caret in the prompt, unfolding the driver first.
   * @param {{ text?: string, about?: object | null }} [opts] text to start the message with,
   *   when the prompt is empty; what to point at, when given
   */
  focusPrompt(opts = {}) {
    const box = this.querySelector("textarea");
    if (!box) return;
    if ("about" in opts) this.pointAt(opts.about);
    if (this.#folded()) this.#setFolded(false);
    if (opts.text && !box.value.trim()) {
      box.value = opts.text;
      this.#fit();
    }
    if (!this.#reposLoaded) this.#loadRepos();
    box.focus();
    box.setSelectionRange(box.value.length, box.value.length);
    this.#toBottom();
  }

  /**
   * Point the driver at a session, a node or a work, or at nothing. Messages still go to the
   * lead, with the target's ids attached.
   * @param {{ work?: string, node?: string, session?: string } | null} about
   */
  pointAt(about) {
    const next = normalizeAbout(about);
    if (sameAbout(next, this.#about)) return;
    this.#about = next;
    this.#paintTarget();
  }

  #paintTarget() {
    const box = this.querySelector("[data-target]");
    if (!box) return;
    const label = this.#about ? aboutLabel(this.#about, store.works, store.sessions) : null;
    if (this.#about && !label) this.#about = null;
    box.hidden = !label;
    const name = label ? (label.within ? `${label.name} · ${label.within}` : label.name) : "";
    this.querySelector("[data-target-name]").textContent = label ? `→ ${label.name}` : "";
    box.title = name;
    this.querySelector("textarea").setAttribute(
      "aria-label",
      label ? `Message for the lead about ${name}` : "Message for the lead",
    );
  }

  // ---- folding (docked only) ----

  #folded() {
    return this.querySelector(".driver")?.dataset.folded === "true";
  }

  #setFolded(on) {
    const box = this.querySelector(".driver");
    if (!box || !this.hasAttribute("docked")) return;
    box.dataset.folded = on ? "true" : "false";
    const btn = this.querySelector("[data-fold]");
    btn.setAttribute("aria-expanded", on ? "false" : "true");
    btn.textContent = on ? "▴" : "▾";
    btn.title = on ? "Open the driver" : "Fold the driver";
    prefs.set("driver-folded", on);
    if (!on) this.#toBottom();
    this.dispatchEvent(new CustomEvent("driver-fold", { bubbles: true, detail: { folded: on } }));
  }

  // ---- the prompt ----

  #onKey(ev) {
    const box = ev.currentTarget;
    if (ev.key === "Enter" && !ev.shiftKey && !ev.isComposing) {
      ev.preventDefault();
      this.#send();
      return;
    }
    if (ev.key === "Escape" && this.#about && !box.value) {
      ev.preventDefault();
      ev.stopPropagation();
      this.pointAt(null);
      return;
    }
    const atStart = box.selectionStart === 0 && box.selectionEnd === 0;
    const atEnd = box.selectionStart === box.value.length;
    if (ev.key === "ArrowUp" && (atStart || !box.value.includes("\n"))) {
      if (this.#walk(1)) ev.preventDefault();
      return;
    }
    if (ev.key === "ArrowDown" && this.#recall >= 0 && (atEnd || !box.value.includes("\n"))) {
      if (this.#walk(-1)) ev.preventDefault();
    }
  }

  /** Step through earlier prompts: +1 goes back in time, -1 forward. */
  #walk(step) {
    const history = promptHistory(store.journal.values());
    const box = this.querySelector("textarea");
    const next = this.#recall + step;
    if (next >= history.length || next < -1) return false;
    if (this.#recall === -1) this.#draft = box.value;
    this.#recall = next;
    box.value = next === -1 ? this.#draft : history[next];
    this.#fit();
    box.setSelectionRange(box.value.length, box.value.length);
    return true;
  }

  /** Grow the prompt with what is typed, up to MAX_ROWS lines. */
  #fit() {
    const box = this.querySelector("textarea");
    const send = this.querySelector("[data-send]");
    if (!box) return;
    send.disabled = !box.value.trim();
    box.style.height = "auto";
    const line = parseFloat(getComputedStyle(box).lineHeight) || 20;
    box.style.height = `${Math.min(box.scrollHeight, line * MAX_ROWS + 8)}px`;
  }

  async #send() {
    const form = this.querySelector("[data-form]");
    const box = form.elements.text;
    const text = box.value.trim();
    if (!text) return;
    const command = driverCommand(text);
    if (command) {
      box.value = "";
      this.#fit();
      this.#run(command);
      return;
    }
    this.#notice = "";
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
      const body = { text };
      if (workspace) body.workspace = workspace;
      if (this.#about) body.about = this.#about;
      await api.post("/lead/ask", body);
      box.value = "";
      this.#recall = -1;
      this.#draft = "";
      this.#fit();
      this.#toBottom();
    } catch (e) {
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

  /** Do a driver command. */
  #run(command) {
    if (command === "/new") return void this.#newThread();
    if (command === "/journal") {
      this.dispatchEvent(new CustomEvent("driver-go", { bubbles: true }));
      location.hash = "#/journal";
      return;
    }
    this.#notice = Object.entries(DRIVER_COMMANDS)
      .map(([c, what]) => `${c}  ${what}`)
      .join("\n");
    this.#paint(true);
  }

  async #newThread() {
    if (!store.leadThread) {
      this.#notice = "The lead starts a conversation on its next turn.";
      this.#paint(true);
      return;
    }
    const ok = await askConfirm({
      title: "Start a new conversation?",
      message:
        "The lead forgets what was said in this conversation. It still reads the journal, its pinned notes and your works.",
      confirmLabel: "Start new",
    });
    if (!ok) return;
    const error = this.querySelector("[data-error]");
    try {
      await api.del("/lead/thread");
      this.#notice = "";
      error.hidden = true;
    } catch (e) {
      error.textContent = e instanceof ApiError ? e.message : "Could not start a new conversation.";
      error.hidden = false;
    }
    this.querySelector("textarea")?.focus();
  }

  /** Tick the thinking timer once a second while the lead thinks. */
  #tick() {
    const state = this.querySelector("[data-state]");
    if (!state) return;
    if (!store.leadThinking) {
      clearInterval(this.#timer);
      this.#timer = 0;
      return;
    }
    const took = thinkingFor(store.leadThinkingSince);
    state.textContent = took ? `thinking · ${took}` : "thinking";
  }

  // ---- where new works run ----

  async #loadRepos() {
    this.#reposLoaded = true;
    try {
      const data = await api.get("/repos");
      this.#repos = Array.isArray(data?.repos) ? data.repos : [];
    } catch {
      this.#repos = [];
    }
    this.#fillWhere();
  }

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
    const hint = this.querySelector("[data-where-hint]");
    hint.textContent = other.hidden
      ? whereHint(this.#where, leadDefault, store.meta?.home || "")
      : "Type the path of a repository or folder, then Use.";
    hint.title = hint.textContent;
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
    if (!on) return;
    const form = this.querySelector("[data-form]");
    const w = this.#where;
    if (w.mode === "worktree" || w.mode === "folder") {
      form.elements.where_kind.value = w.mode;
      form.elements.where_path.value = w.path;
    }
    form.elements.where_path.focus();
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

  // ---- the log ----

  #nearBottom() {
    const log = this.querySelector("[data-log]");
    return !log || log.scrollHeight - log.scrollTop - log.clientHeight < STICK;
  }

  #toBottom() {
    const log = this.querySelector("[data-log]");
    if (log) log.scrollTop = log.scrollHeight;
  }

  #paint(force = false) {
    const log = this.querySelector("[data-log]");
    if (!log) return;
    const follow = store.leadSettings ? store.leadSettings.follow_up !== false : null;
    const leadWs = JSON.stringify(store.leadSettings?.workspace || null);
    const thread = store.leadThread ? `${store.leadThread.turns}:${store.leadThread.started_at}` : "";
    const key = `${store.journalRev}|${store.leadThinking}|${store.works.size}|${store.sessions.size}|${follow}|${thread}`;
    if (leadWs !== this.#paintedWs) {
      this.#paintedWs = leadWs;
      this.#fillWhere();
    }
    if (!force && key === this.#paintedKey) return;
    this.#paintedKey = key;
    this.#paintTarget();

    const followBtn = this.querySelector("[data-follow]");
    followBtn.hidden = follow === null;
    followBtn.setAttribute("aria-pressed", follow ? "true" : "false");
    followBtn.textContent = follow ? "Follow-ups on" : "Follow-ups paused";

    const entries = [...store.journal.values()];
    const asks = openQuestions(entries).length;
    const mood = store.leadThinking ? "thinking" : asks ? "asks" : "ready";
    const state = this.querySelector("[data-state]");
    state.textContent =
      mood === "thinking" ? "thinking" : asks ? `asks you ${asks === 1 ? "a question" : `${asks} questions`}` : "ready";
    state.dataset.state = mood;
    const box = this.querySelector(".driver");
    box.dataset.thinking = store.leadThinking ? "true" : "false";
    box.dataset.mood = mood;
    if (store.leadThinking && !this.#timer) {
      this.#timer = setInterval(() => this.#tick(), 1000);
    }
    this.#tick();

    const memory = this.querySelector("[data-memory]");
    const convo = store.leadThread;
    memory.hidden = !convo;
    this.querySelector("[data-new-thread]").hidden = !convo;
    if (convo) {
      memory.textContent = `${convo.turns} ${convo.turns === 1 ? "turn" : "turns"}`;
      memory.title = `The lead remembers this conversation, started ${relativeTime(convo.started_at)}.`;
    }
    this.querySelector("textarea").placeholder = asks
      ? "Answer the lead…"
      : "Tell the lead what you want done";

    const stick = force || this.#nearBottom();
    const { rows, earlier } = conversation(entries);
    log.innerHTML = [
      earlier
        ? `<p class="dr-earlier"><a href="#/journal" data-go>${earlier} earlier ${earlier === 1 ? "entry" : "entries"} in the Journal</a></p>`
        : "",
      rows.length
        ? ""
        : `<p class="dr-empty">Say what you want done. The lead plans it as a work, starts the agents and comes back to you here.</p>`,
      ...rows.map(rowHtml),
      this.#notice
        ? `<div class="dr-row dr-sys" role="note"><span class="dr-tag">sync</span><span class="dr-text">${escapeText(this.#notice)}</span></div>`
        : "",
      store.leadThinking ? `<div class="dr-row dr-lead dr-pending"><span class="dr-tag">lead</span><span class="dr-text"><span class="dr-cursor" aria-hidden="true"></span><span class="visually-hidden">thinking</span></span></div>` : "",
    ].join("");
    if (stick) this.#toBottom();
  }
}

if (typeof customElements !== "undefined" && !customElements.get("dync-driver")) {
  customElements.define("dync-driver", DyncDriver);
}
