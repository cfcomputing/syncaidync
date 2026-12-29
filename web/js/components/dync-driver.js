import { DyncElement, html, escapeText } from "../lib/element.js";
import { api, ApiError } from "../lib/api.js";
import { showToast } from "../lib/toast.js";
import { store } from "../lib/store.js";
import {
  actionRefused,
  addDays,
  dayLabel,
  dayRows,
  folderQuestions,
  nowView,
  openQuestions,
  promptHistory,
  startOfWeek,
  weekLabel,
  weekView,
} from "../lib/journal.js";
import { nodeWaitLabel } from "../lib/nodewait.js";
import * as prefs from "../lib/prefs.js";
import {
  DRIVER_COMMANDS,
  aboutLabel,
  driverCommand,
  normalizeAbout,
  sameAbout,
  thinkingFor,
} from "../lib/driver.js";
import { isDraftWork } from "../lib/work.js";
import { startDraft } from "./dync-work-group.js";
import { pickWhere } from "./dync-pick-where.js";
import "./dync-folder-ask.js";
import { askConfirm } from "../lib/prompt.js";
import { absoluteTime, relativeTime } from "../lib/time.js";
import {
  choiceFromValue,
  choiceValue,
  normalizeChoice,
  placeName,
  placeText,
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
function rowHtml(row, { chips: withChips = true } = {}) {
  if (row.type === "day") return `<p class="dr-day" role="separator"><span>${escapeText(row.label)}</span></p>`;
  const e = row.entry;
  const text = escapeText(e.text || "");
  const chips = withChips ? chipsHtml(e.refs) : "";
  const when = e.at ? ` title="${escapeText(absoluteTime(e.at))}"` : "";
  if (e.kind === "message") {
    return `<div class="dr-row dr-you"${when}><span class="dr-tag">you ›</span><span class="dr-text">${text}${chips}</span><button type="button" class="dr-reuse" data-reuse="${escapeText(e.id)}" title="Put this back in the prompt" aria-label="Put this message back in the prompt">↺</button></div>`;
  }
  if (e.kind === "reply") {
    return `<div class="dr-row dr-lead"${when}><span class="dr-tag">lead</span><span class="dr-text">${text}</span></div>`;
  }
  if (e.kind === "action" && e.question) {
    return `<div class="dr-row dr-ask" data-entry="${escapeText(e.id)}"${row.open ? " data-open" : ""}><span class="dr-tag">${row.open ? "asks ?" : "asked"}</span><span class="dr-text">${text}${chips}</span></div>`;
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

const WORK_WORDS = { drafting: "waits for your Start", running: "running", gated: "at a gate", done: "done", dropped: "dropped" };

/** Changes whenever a work's row would read differently. */
function worksKey(works) {
  return [...works.values()].map((w) => `${w.id}:${w.status}:${w.updated_at}`).join(",");
}

/** A line inside a folded task. */
function taskLineHtml(e) {
  const refused = actionRefused(e);
  const tag = e.kind === "action" ? (refused ? "✕" : "✓") : e.kind === "note" ? "note" : "·";
  const when = e.at ? ` title="${escapeText(absoluteTime(e.at))}"` : "";
  return `<div class="dr-task-line" data-kind="${escapeText(e.kind)}"${refused ? " data-refused" : ""}${when}><span class="dr-tag">${tag}</span><span class="dr-text">${escapeText(e.text || "")}</span></div>`;
}

/** A work folded into a couple of rows: its state, then its newest entries. Open, all of them. */
function taskHtml(task, open) {
  const w = task.work;
  const nodes = (w.nodes || []).filter((n) => n.status !== "dropped");
  const frozen = nodes.filter((n) => n.status === "frozen").length;
  const waiting = nodes.filter((n) => n.session && nodeWaitLabel(store.sessions.get(n.session))).length;
  const shown = open ? task.entries.slice(-40) : task.entries.slice(-2);
  const more = task.entries.length - shown.length;
  const draft = isDraftWork(w);
  const meta = [
    `in ${placeName(w.workspace)}`,
    draft ? `${nodes.length} steps` : `${frozen}/${nodes.length} steps`,
    WORK_WORDS[w.status] || w.status,
    waiting ? `${waiting} ${waiting === 1 ? "needs" : "need"} you` : "",
    task.entries.length || !w.updated_at ? "" : `moved ${relativeTime(w.updated_at)}`,
  ].filter(Boolean);
  return `<div class="dr-task" data-status="${escapeText(w.status || "")}"${open ? " data-open" : ""}${waiting || draft ? " data-waiting" : ""}>
    <div class="dr-task-head">
      <button type="button" class="dr-task-toggle" data-task-toggle="${escapeText(w.id)}" aria-expanded="${open ? "true" : "false"}"
        title="${open ? "Fold" : "Unfold"} this task. It runs in ${escapeText(placeText(w.workspace))}">
        <span class="dr-task-caret" aria-hidden="true">▸</span>
        <span class="dr-task-dot" aria-hidden="true"></span>
        <span class="dr-task-title">${escapeText(w.title || "Work")}</span>
        <span class="dr-task-meta">${escapeText(meta.join(" · "))}${!open && more > 0 ? ` · +${more}` : ""}</span>
      </button>
      <a class="dr-chip" href="#/w/${encodeURIComponent(w.id)}" data-go title="${draft ? "Look over and change the graph" : "Open the work"}">${draft ? "review" : "open"}</a>
      ${draft ? `<button type="button" class="dr-chip dr-start" data-start-work="${escapeText(w.id)}" title="Start this work's agents">start</button>` : ""}
    </div>
    ${shown.length ? `<div class="dr-task-lines">${shown.map(taskLineHtml).join("")}</div>` : ""}
  </div>`;
}

/**
 * The driver: one running conversation with the lead, typed into like a terminal.
 * The log is the journal, oldest at the top; the prompt sits under it. Enter sends,
 * Shift+Enter starts a new line, and the up and down arrows walk through what you said before.
 * It can point at a session, a node or a work: messages still go to the lead, with its ids.
 * Fires `driver-go` when a link in it is followed.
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
  #drafts = new Map();
  /** A line from SyncAiDync itself under the log, such as /help; cleared by the next send. */
  #notice = "";
  #timer = 0;
  /** "now": the live conversation and tasks; "history": a week of what happened. */
  #view = "now";
  #week = startOfWeek(Date.now());
  /** The day picked in History, or null. */
  #day = null;
  /** Works unfolded in Now. */
  #openTasks = new Set();

  mount() {
    this.render(
      html`<section class="driver" aria-label="Driver">
        <header class="driver-head">
          <span class="driver-who"><span class="driver-dot" aria-hidden="true"></span>lead</span>
          <span class="driver-state" data-state role="status"></span>
          <span class="driver-memory" data-memory hidden></span>
          <span class="driver-views" role="group" aria-label="What the driver shows">
            <button type="button" class="driver-view" data-view="now" aria-pressed="true" title="What is going on now">Now</button>
            <button type="button" class="driver-view" data-view="history" aria-pressed="false" title="A week of what happened">History</button>
          </span>
          <span class="driver-tools">
            <button type="button" class="ghost sm driver-new" data-new-thread hidden
              title="Start a new conversation with the lead. It still reads the journal. (/new)"
              aria-label="New conversation">New</button>
            <button type="button" class="ghost sm driver-follow" data-follow aria-pressed="true"
              title="When on, the lead takes a turn by itself when a node fails or a node's agent asks a question">Follow-ups on</button>
            <a href="#/journal" class="ghost sm driver-link" data-go>Journal</a>
          </span>
        </header>
        <div class="driver-log" data-log role="log" aria-label="Conversation with the lead" tabindex="0">
          <div data-rows></div>
          <div data-folder-asks></div>
        </div>
        <div class="driver-history" data-history hidden aria-label="History"></div>
        <form class="driver-prompt" data-form>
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
            <label class="driver-where" title="Where new works run unless you name another folder">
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
      if (value === "other") return void this.#browseWhere();
      this.#setWhere(choiceFromValue(value));
    });
    this.on(this, "click", (ev) => {
      if (ev.target.closest("[data-go]")) {
        this.dispatchEvent(new CustomEvent("driver-go", { bubbles: true }));
        return;
      }
      if (ev.target.closest("[data-follow]")) return void this.#toggleFollow();
      const view = ev.target.closest("[data-view]");
      if (view) return void this.#setView(view.dataset.view);
      const start = ev.target.closest("[data-start-work]");
      if (start) return void startDraft(start.dataset.startWork, start);
      const toggle = ev.target.closest("[data-task-toggle]");
      if (toggle) {
        const id = toggle.dataset.taskToggle;
        if (this.#openTasks.has(id)) this.#openTasks.delete(id);
        else this.#openTasks.add(id);
        return void this.#paint(true, false);
      }
      const week = ev.target.closest("[data-week]");
      if (week) {
        const step = Number(week.dataset.week);
        this.#week = step ? addDays(this.#week, 7 * step) : startOfWeek(Date.now());
        this.#day = null;
        return void this.#paintHistory();
      }
      const day = ev.target.closest("[data-day]");
      if (day) {
        const start = Number(day.dataset.day);
        this.#day = this.#day === start ? null : start;
        return void this.#paintHistory();
      }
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
        this.#clearTarget();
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
   * Put the caret in the prompt.
   * @param {{ text?: string, about?: object | null }} [opts] text to start the message with,
   *   when the prompt is empty; what to point at, when given
   */
  focusPrompt(opts = {}) {
    const box = this.querySelector("textarea");
    if (!box) return;
    this.#fit();
    if ("about" in opts) this.pointAt(opts.about);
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
    const box = this.querySelector("textarea");
    const key = JSON.stringify(this.#about);
    if (box.value) this.#drafts.set(key, box.value);
    else this.#drafts.delete(key);
    this.#about = next;
    box.value = this.#drafts.get(JSON.stringify(next)) || "";
    this.#recall = -1;
    this.querySelector("[data-error]").hidden = true;
    this.#paintTarget();
    this.#fit();
  }

  #clearTarget() {
    this.pointAt(null);
    this.dispatchEvent(new CustomEvent("driver-clear", { bubbles: true }));
    if (this.offsetWidth) this.querySelector("textarea").focus();
  }

  #paintTarget() {
    const box = this.querySelector("[data-target]");
    if (!box) return;
    const label = this.#about ? aboutLabel(this.#about, store.works, store.sessions) : null;
    if (this.#about && !label) return void this.pointAt(null);
    box.hidden = !label;
    this.querySelector("textarea").placeholder = label
      ? "Ask the lead…"
      : openQuestions([...store.journal.values()]).length
        ? "Answer the lead…"
        : "Tell the lead what you want done";
    const name = label ? (label.within ? `${label.name} · ${label.within}` : label.name) : "";
    this.querySelector("[data-target-name]").textContent = label ? `→ ${label.name}` : "";
    box.title = name;
    this.querySelector("textarea").setAttribute(
      "aria-label",
      label ? `Message for the lead about ${name}` : "Message for the lead",
    );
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
      this.#clearTarget();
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
    const target = this.#about;
    const draft = box.value;
    const text = draft.trim();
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
    button.disabled = true;
    error.hidden = true;
    try {
      const workspace = workspaceFor(this.#where);
      const body = { text };
      if (workspace) body.workspace = workspace;
      if (this.#about) body.about = this.#about;
      await api.post("/lead/ask", body);
      const key = JSON.stringify(target);
      if (this.#drafts.get(key) === draft) this.#drafts.delete(key);
      if (!sameAbout(target, this.#about) || box.value !== draft) return;
      box.value = "";
      this.#recall = -1;
      this.#draft = "";
      this.#fit();
      this.#toBottom();
    } catch (e) {
      if (!sameAbout(target, this.#about)) {
        showToast("The lead didn’t receive your message. Your draft is still there.");
        return;
      }
      error.textContent =
        e instanceof ApiError && e.status === 404
          ? "This SyncAiDync server is older than the page and has no lead. Restart it from the new build."
          : e instanceof ApiError
            ? e.message
            : "Could not reach the lead.";
      error.hidden = false;
    } finally {
      button.disabled = !box.value.trim();
      if (sameAbout(target, this.#about)) box.focus();
    }
  }

  /** Do a driver command. */
  #run(command) {
    if (command === "/new") return void this.#newThread();
    if (command === "/now" || command === "/history") return void this.#setView(command.slice(1));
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
    select.value = choiceValue(this.#where);
    const hint = this.querySelector("[data-where-hint]");
    hint.textContent = whereHint(this.#where, leadDefault, store.meta?.home || "");
    hint.title = hint.textContent;
  }

  #setWhere(choice) {
    this.#where = normalizeChoice(choice);
    prefs.set("ask-where", this.#where);
    this.#fillWhere();
  }

  /** Browse for a repository or a folder. Cancelling keeps the choice as it was. */
  async #browseWhere() {
    const repos = this.#reposLoaded ? Promise.resolve(this.#repos) : this.#loadRepos().then(() => this.#repos);
    const choice = await pickWhere({ choice: this.#where, repos });
    if (choice) this.#setWhere(choice);
    else this.#fillWhere();
    this.querySelector("textarea")?.focus();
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

  #setView(view) {
    this.#view = view === "history" ? "history" : "now";
    for (const b of this.querySelectorAll("[data-view].driver-view")) {
      b.setAttribute("aria-pressed", b.dataset.view === this.#view ? "true" : "false");
    }
    this.querySelector("[data-log]").hidden = this.#view !== "now";
    this.querySelector("[data-history]").hidden = this.#view !== "history";
    if (this.#view === "history") this.#paintHistory();
    else this.#paint(true);
  }

  #paintHistory() {
    const box = this.querySelector("[data-history]");
    if (!box || box.hidden) return;
    const entries = [...store.journal.values()];
    const now = Date.now();
    const days = weekView(entries, store.works, this.#week, now);
    const thisWeek = this.#week === startOfWeek(now);
    const cells = days
      .map((d) => {
        const chips = d.tasks
          .slice(0, 4)
          .map((t) => `<span class="dh-task" data-status="${escapeText(t.status)}">${escapeText(t.title)}</span>`)
          .join("");
        const extra = d.tasks.length > 4 ? `<span class="dh-more">+${d.tasks.length - 4}</span>` : "";
        const picked = this.#day === d.start;
        const label = `${new Date(d.start).toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" })}: ${d.tasks.length} ${d.tasks.length === 1 ? "work" : "works"}, ${d.said} ${d.said === 1 ? "message" : "messages"} from you`;
        return `<button type="button" class="dh-day" data-day="${d.start}" aria-pressed="${picked ? "true" : "false"}"
          aria-label="${escapeText(label)}"${d.today ? " data-today" : ""}${d.future ? " data-future disabled" : ""}${d.count ? "" : " data-empty"}>
          <span class="dh-name">${escapeText(d.label)}</span>
          <span class="dh-tasks">${chips}${extra}</span>
          ${d.said ? `<span class="dh-said">${d.said} said</span>` : ""}
        </button>`;
      })
      .join("");
    let detail = `<p class="dh-hint">Pick a day to see what happened.</p>`;
    if (this.#day != null) {
      const day = days.find((d) => d.start === this.#day);
      const rows = dayRows(entries, this.#day, now);
      const works = (day?.tasks || [])
        .map((t) =>
          store.works.has(t.id)
            ? `<a class="dr-chip" href="#/w/${encodeURIComponent(t.id)}" data-go>${escapeText(t.title)}</a>`
            : `<span class="dr-chip" data-gone>${escapeText(t.title)}</span>`,
        )
        .join("");
      detail = `<div class="dh-detail-head"><strong>${escapeText(dayLabel(this.#day, now))}</strong>${works ? `<span class="dh-detail-works">${works}</span>` : ""}</div>
        ${rows.length ? rows.map((r) => rowHtml(r, { chips: false })).join("") : `<p class="dh-hint">Nothing happened that day.</p>`}`;
    }
    box.innerHTML = `<div class="dh-nav">
        <button type="button" class="ghost sm" data-week="-1" aria-label="The week before" title="The week before">‹</button>
        <span class="dh-label" aria-live="polite">${escapeText(weekLabel(this.#week))}</span>
        <button type="button" class="ghost sm" data-week="1" aria-label="The week after" title="The week after"${thisWeek ? " disabled" : ""}>›</button>
        ${thisWeek ? "" : `<button type="button" class="ghost sm" data-week="0">This week</button>`}
      </div>
      <div class="dh-grid">${cells}</div>
      <div class="dh-detail">${detail}</div>`;
  }

  #paint(force = false, stickToEnd = true) {
    const log = this.querySelector("[data-log]");
    if (!log) return;
    const follow = store.leadSettings ? store.leadSettings.follow_up !== false : null;
    const leadWs = JSON.stringify(store.leadSettings?.workspace || null);
    const thread = store.leadThread ? `${store.leadThread.turns}:${store.leadThread.started_at}` : "";
    const key = `${store.journalRev}|${store.leadThinking}|${worksKey(store.works)}|${store.sessions.size}|${follow}|${thread}`;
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

    const stick = (force && stickToEnd) || this.#nearBottom();
    const keepTop = log.scrollTop;
    const { rows, earlier, finished } = nowView(entries, store.works);
    const past = [
      earlier ? `${earlier} earlier ${earlier === 1 ? "entry" : "entries"}` : "",
      finished ? `${finished} finished ${finished === 1 ? "work" : "works"}` : "",
    ].filter(Boolean);
    this.#paintHistory();
    // Apart from the rows, so what you are picking survives a repaint.
    this.querySelector("[data-rows]").innerHTML = [
      past.length
        ? `<p class="dr-earlier"><button type="button" class="dr-earlier-btn" data-view="history">${escapeText(past.join(" and "))} in History</button></p>`
        : "",
      rows.length
        ? ""
        : `<p class="dr-empty">Say what you want done. The lead plans it as a work, starts the agents and comes back to you here.</p>`,
      ...rows.map((r) => (r.type === "task" ? taskHtml(r, this.#openTasks.has(r.work.id)) : rowHtml(r))),
      this.#notice
        ? `<div class="dr-row dr-sys" role="note"><span class="dr-tag">sync</span><span class="dr-text">${escapeText(this.#notice)}</span></div>`
        : "",
      store.leadThinking ? `<div class="dr-row dr-lead dr-pending"><span class="dr-tag">lead</span><span class="dr-text"><span class="dr-cursor" aria-hidden="true"></span><span class="visually-hidden">thinking</span></span></div>` : "",
    ].join("");
    const asked = this.#paintFolderAsks(entries);
    if (stick) this.#toBottom();
    else log.scrollTop = keepTop;
    // The question first, when it and its picker do not both fit.
    const row = asked && stick ? this.querySelector(`[data-rows] [data-entry="${CSS.escape(asked)}"]`) : null;
    if (row) log.scrollTop += Math.min(0, row.getBoundingClientRect().top - log.getBoundingClientRect().top);
  }

  /** A folder picker for each open question about where to work. Returns the id of a new one. */
  #paintFolderAsks(entries) {
    const host = this.querySelector("[data-folder-asks]");
    const open = new Set(folderQuestions(entries).map((e) => e.id));
    let added = "";
    for (const el of [...host.children]) {
      const id = el.getAttribute("entry");
      if (open.delete(id)) continue;
      const focused = el.contains(document.activeElement);
      el.remove();
      if (focused) this.querySelector("textarea").focus();
    }
    for (const id of open) {
      const el = document.createElement("dync-folder-ask");
      el.setAttribute("entry", id);
      host.appendChild(el);
      added = id;
    }
    return added;
  }
}

if (typeof customElements !== "undefined" && !customElements.get("dync-driver")) {
  customElements.define("dync-driver", DyncDriver);
}
