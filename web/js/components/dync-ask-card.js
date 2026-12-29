import { DyncElement, escapeText } from "../lib/element.js";
import { api, ApiError } from "../lib/api.js";
import { store } from "../lib/store.js";
import { askLabel, openAsks, readAnswers } from "../lib/asks.js";
import { openDialog } from "../lib/dialog.js";
import { showToast } from "../lib/toast.js";
import * as route from "../lib/route.js";
import { placeText } from "../lib/askwhere.js";
import { openAsk } from "./dync-ask.js";
import "./dync-folder-ask.js";
import { acceptGate, startDraft } from "./dync-work-group.js";

const BANNER_MS = 30_000;
const t = escapeText;

/**
 * One thing that needs you, on a card: what the work is about, what the agent was doing, what
 * the lead makes of it, and a way to answer. Also the banner that says a new one arrived.
 */
export class DyncAskCard extends DyncElement {
  #key = "";
  #painted = "";
  #busy = false;
  #bannerKey = "";
  #bannerTimer = null;

  mount() {
    this.innerHTML = `
      <div class="ask-banner" role="status" hidden></div>
      <dialog class="ask-card" aria-labelledby="ask-card-title"><form method="dialog" novalidate></form></dialog>`;
    this.on(window, "dync-ask-open", (ev) => this.open(ev.detail?.key));
    this.on(window, "dync-ask-new", (ev) => this.#announce(ev.detail?.key));
    this.on(this, "click", (ev) => this.#click(ev));
    this.on(this, "submit", (ev) => {
      ev.preventDefault();
      this.#send();
    });
    this.on(this, "input", (ev) => this.#typed(ev.target));
    this.on(this, "keydown", (ev) => {
      if (ev.key === "Enter" && !ev.shiftKey && !ev.isComposing && ev.target.matches("textarea")) {
        ev.preventDefault();
        this.#send();
      }
    });
    const stop = store.subscribe(() => this.#sync());
    this.on(this.#dialog, "close", () => {
      this.#key = "";
      this.#painted = "";
    });
    this.stopStore = stop;
  }

  disconnectedCallback() {
    this.stopStore?.();
    clearTimeout(this.#bannerTimer);
    super.disconnectedCallback();
  }

  get #dialog() {
    return this.querySelector("dialog");
  }

  /** Show one ask, or the first when that one is settled. */
  open(key) {
    const asks = openAsks(store);
    const ask = asks.find((a) => a.key === key) || asks[0];
    this.#hideBanner();
    if (!ask) {
      showToast("That is already settled");
      return;
    }
    this.#key = ask.key;
    this.#paint(asks);
    if (!this.#dialog.open) openDialog(this.#dialog, { focus: this.querySelector(".ask-card-body button, .ask-card-body textarea, .ask-card-body input") });
  }

  #announce(key) {
    if (this.#dialog.open) return;
    const ask = openAsks(store).find((a) => a.key === key);
    if (!ask) return;
    this.#bannerKey = key;
    const el = this.querySelector(".ask-banner");
    el.innerHTML = `<div class="ask-banner-text"><span class="ask-kind">${t(askLabel(ask.kind))}</span>
        <strong>${t(ask.title)}</strong><span>${t(ask.line)}</span></div>
      <button type="button" class="sm primary" data-banner-open>${ask.kind === "draft" ? "Look" : "Answer"}</button>
      <button type="button" class="ghost sm" data-banner-close aria-label="Later">Later</button>`;
    el.hidden = false;
    clearTimeout(this.#bannerTimer);
    this.#bannerTimer = setTimeout(() => this.#hideBanner(), BANNER_MS);
  }

  #hideBanner() {
    clearTimeout(this.#bannerTimer);
    this.#bannerKey = "";
    this.querySelector(".ask-banner").hidden = true;
  }

  /** Follow the store: leave a card that was settled elsewhere, keep what you are typing. */
  #sync() {
    if (!this.#bannerKey && !this.#dialog.open) return;
    const asks = openAsks(store);
    if (this.#bannerKey && !asks.some((a) => a.key === this.#bannerKey)) this.#hideBanner();
    if (!this.#dialog.open || this.#busy) return;
    if (asks.some((a) => a.key === this.#key)) this.#paint(asks);
    else this.#next(asks);
  }

  #next(asks) {
    if (!asks.length) return void this.#dialog.close();
    this.#key = asks[0].key;
    this.#paint(asks);
  }

  #ask() {
    return openAsks(store).find((a) => a.key === this.#key);
  }

  #paint(asks) {
    const i = asks.findIndex((a) => a.key === this.#key);
    const a = asks[i];
    if (!a) return;
    const w = store.works.get(a.work);
    const n = (w?.nodes || []).find((x) => x.id === a.node);
    const s = store.sessions.get(a.session);
    const count = asks.length > 1 ? `${i + 1} of ${asks.length}` : "";
    const nav = this.querySelector("[data-count]");
    // Same ask, same words: only the count may move, so nothing you typed is lost.
    const stamp = JSON.stringify([a.key, a.says, a.line, s?.blocked?.request]);
    if (stamp === this.#painted && nav) {
      nav.textContent = count;
      this.querySelector("[data-nav]").hidden = asks.length < 2;
      return;
    }
    const kept = a.key === JSON.parse(this.#painted || "[]")[0] ? this.#given() : null;
    this.#painted = stamp;

    const frozen = (w?.nodes || []).filter((x) => x.status === "frozen").length;
    const goal = n?.goal?.text || (a.kind !== "draft" && w?.prompt) || s?.goal?.text || s?.prompt || "";
    const tool = s?.tools?.at(-1);
    const facts = [
      goal && ["About", t(goal)],
      w && a.kind !== "draft" && ["Work", `${t(w.title || "Work")} · ${frozen} of ${w.nodes?.length || 0} frozen`],
      w && a.kind === "draft" && ["You asked", t(w.prompt || "")],
      w && ["Runs in", t(placeText(w.workspace))],
      a.kind !== "approval" && tool && ["Just did", `<code>${t([tool.name, tool.detail].filter(Boolean).join(": "))}</code>`],
    ].filter((f) => f && f[1]);
    this.querySelector("form").innerHTML = `
      <header class="ask-card-head">
        <span class="ask-kind" data-kind="${t(a.kind)}">${t(askLabel(a.kind))}</span>
        <h2 id="ask-card-title">${t(a.title)}</h2>
        <span class="ask-nav" data-nav${asks.length < 2 ? " hidden" : ""}><span class="muted sm" data-count>${count}</span>
          <button type="button" class="ghost sm" data-next>Next</button></span>
      </header>
      ${facts.length ? `<dl class="ask-facts">${facts.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("")}</dl>` : ""}
      ${a.says ? `<p class="ask-says"><span>Lead</span>${t(a.says)}</p>` : ""}
      <div class="ask-card-body">${this.#bodyHtml(a, w, s)}</div>
      <footer class="ask-card-foot">
        ${a.session && s ? `<button type="button" class="ghost sm" data-open-session>Open session</button>` : ""}
        ${a.work && w ? `<button type="button" class="ghost sm" data-open-work>${a.kind === "draft" ? "Review graph" : "Open work"}</button>` : ""}
        ${a.kind !== "lead" ? `<button type="button" class="ghost sm" data-ask-lead>Ask the lead</button>` : ""}
        <button type="button" class="ghost sm ask-later" data-later>Later</button>
      </footer>`;
    if (kept) this.#restore(kept);
  }

  #bodyHtml(a, w, s) {
    const words = (name, label, hint) =>
      `<label class="ask-words"><span>${label}</span><textarea name="${name}" rows="2" maxlength="4000" placeholder="${hint}"></textarea></label>`;
    const send = `<button type="submit" class="primary" data-send>Send</button>`;
    if (a.folder) {
      return `<p class="ask-line">${t(a.line)}</p><dync-folder-ask entry="${t(a.entry)}"></dync-folder-ask>`;
    }
    if (a.kind === "lead") {
      return `<p class="ask-line">${t(a.line)}</p>${words("text0", "Your answer", "Answer in your own words")}
        <div class="ask-actions">${send}<button type="button" class="ghost" data-dismiss>Dismiss</button></div>`;
    }
    if (a.kind === "draft") {
      const nodes = (w?.nodes || []).map((x) => `<li><strong>${t(x.title)}</strong> <span class="muted sm">${t(x.fit?.agent || "")}</span></li>`);
      return `<p class="ask-line">${t(a.line)}</p><ol class="ask-nodes">${nodes.join("")}</ol>
        <div class="ask-actions"><button type="button" class="primary" data-start>Start</button></div>`;
    }
    if (a.kind === "gate") {
      const gate = (w?.gates || []).find((g) => g.node === a.node);
      const paths = (gate?.paths || []).slice(0, 6);
      return `<p class="ask-line">${t(a.line)}.</p>
        ${paths.length ? `<ul class="ask-paths">${paths.map((p) => `<li><code>${t(p)}</code></li>`).join("")}</ul>` : ""}
        <div class="ask-actions"><button type="button" class="primary" data-accept>Accept</button></div>`;
    }
    const questions = s?.blocked?.questions || [];
    if (questions.length) {
      // One question with one answer: a press on an option is the answer.
      const quick = questions.length === 1 && !questions[0].multi;
      return questions
        .map((q, i) => {
          const options = q.options.map((o, j) => {
            const inner = `<strong>${t(o.label)}</strong>${o.description && o.description !== o.label ? `<span>${t(o.description)}</span>` : ""}`;
            return quick
              ? `<button type="button" class="ask-option" data-pick="${j}">${inner}</button>`
              : `<label class="ask-option"><input type="${q.multi ? "checkbox" : "radio"}" name="q${i}" value="${j}" /><span class="ask-option-text">${inner}</span></label>`;
          });
          return `<fieldset class="ask-question"><legend>${t(q.text)}${q.multi ? ` <small class="muted">pick any</small>` : ""}</legend>
            ${options.join("")}${words(`text${i}`, q.multi ? "Something else too" : "Or in your own words", "Something else")}</fieldset>`;
        })
        .join("") + `<div class="ask-actions">${send}</div>`;
    }
    if (a.kind === "approval" && s?.blocked?.request) {
      return `<p class="ask-line">It wants to use <strong>${t(String(a.line).split(":")[0])}</strong>:</p><pre class="ask-command" tabindex="0">${t(s.blocked.request)}</pre>
        ${words("text0", "If not, what should it do instead?", "Optional")}
        <div class="ask-actions"><button type="button" class="primary" data-approve>Approve once</button>
          <button type="button" class="ghost" data-deny>Say no</button></div>`;
    }
    if (a.kind === "question") {
      return `<p class="ask-line">${t(a.line)}</p>${words("text0", "Your answer", "Answer in your own words")}
        <div class="ask-actions">${send}</div>`;
    }
    return `<p class="ask-line">${t(a.line)}</p><p class="muted sm">This one is answered in its session.</p>`;
  }

  /** What is picked and typed on the card, by question. */
  #given() {
    const out = [];
    for (const el of this.querySelectorAll('textarea[name^="text"]')) {
      const i = Number(el.name.slice(4));
      out[i] = {
        text: el.value,
        choices: [...this.querySelectorAll(`input[name="q${i}"]:checked`)].map((x) => Number(x.value)),
      };
    }
    return out;
  }

  #restore(given) {
    given.forEach((g, i) => {
      const el = this.querySelector(`textarea[name="text${i}"]`);
      if (el) el.value = g.text;
      for (const c of g.choices) {
        const box = this.querySelector(`input[name="q${i}"][value="${c}"]`);
        if (box) box.checked = true;
      }
    });
  }

  /** One answer per question: typing clears the pick, picking clears the words. */
  #typed(el) {
    if (el.matches('textarea[name^="text"]') && el.value.trim()) {
      for (const r of this.querySelectorAll(`input[type="radio"][name="q${el.name.slice(4)}"]`)) r.checked = false;
    } else if (el.matches('input[type="radio"]')) {
      const words = this.querySelector(`textarea[name="text${el.name.slice(1)}"]`);
      if (words) words.value = "";
    }
  }

  #click(ev) {
    const on = (sel) => ev.target.closest(sel);
    if (on("[data-banner-open]")) return void this.open(this.#bannerKey);
    if (on("[data-banner-close]")) return void this.#hideBanner();
    if (on("[data-later]")) return void this.#dialog.close();
    const a = this.#ask();
    if (!a) return;
    if (on("[data-next]")) {
      const asks = openAsks(store);
      this.#key = asks[(asks.findIndex((x) => x.key === a.key) + 1) % asks.length].key;
      return void this.#paint(asks);
    }
    const w = store.works.get(a.work);
    if (on("[data-open-session]")) return void this.#leave(() => route.go({ name: "session", id: a.session }));
    if (on("[data-open-work]")) return void this.#leave(() => route.go({ name: "work", id: a.work }));
    if (on("[data-ask-lead]")) {
      const about = { work: a.work, node: a.node, session: a.session };
      for (const k of Object.keys(about)) if (!about[k]) delete about[k];
      return void this.#leave(() => openAsk({ about }));
    }
    const pick = on("[data-pick]");
    if (pick) return void this.#answer(a, { answers: [{ choices: [Number(pick.dataset.pick)], text: "" }] });
    if (on("[data-approve]")) return void this.#answer(a, { approve: true });
    if (on("[data-deny]")) return void this.#answer(a, { approve: false, text: this.#given()[0]?.text.trim() || "" });
    if (on("[data-dismiss]")) {
      return void this.#run(() => api.post(`/lead/journal/${encodeURIComponent(a.entry)}/dismiss`));
    }
    if (on("[data-accept]") && w) return void this.#run(() => acceptGate(w, a.node));
    if (on("[data-start]")) return void this.#run(() => startDraft(a.work));
  }

  #leave(go) {
    this.#dialog.close();
    go();
  }

  #send() {
    const a = this.#ask();
    if (!a || !this.querySelector("[data-send]")) return;
    const given = this.#given();
    const text = given[0]?.text.trim() || "";
    const questions = store.sessions.get(a.session)?.blocked?.questions || [];
    if (a.kind === "lead" || !questions.length) {
      if (!text) return void this.querySelector("textarea")?.focus();
      return void this.#run(() =>
        a.kind === "lead"
          ? api.post("/lead/ask", { text, answers: a.entry })
          : api.post(`/sessions/${encodeURIComponent(a.session)}/send`, { text, submit: true }),
      );
    }
    const answers = readAnswers(questions, given);
    if (!answers) return void showToast(questions.length > 1 ? "Answer every question first" : "Pick an answer first");
    this.#answer(a, { answers });
  }

  #answer(a, reply) {
    const s = store.sessions.get(a.session);
    if (!s?.blocked) return;
    // Names the block you saw, so an answer never lands on a later one.
    const body = { since: s.state_since, message: s.blocked.request || s.blocked.message, ...reply };
    return this.#run(() => api.post(`/sessions/${encodeURIComponent(a.session)}/answer`, body));
  }

  /** Do it with the card held, then go on to the next ask once the store says it is settled. */
  async #run(work) {
    if (this.#busy) return;
    this.#busy = true;
    const key = this.#key;
    const form = this.querySelector("form");
    const off = [...form.querySelectorAll("button, textarea, input")].filter((x) => !x.disabled);
    for (const x of off) x.disabled = true;
    form.setAttribute("aria-busy", "true");
    try {
      await work();
      for (let i = 0; i < 30 && openAsks(store).some((a) => a.key === key); i++) {
        await new Promise((r) => setTimeout(r, 100));
      }
    } catch (e) {
      showToast(e instanceof ApiError ? e.message : "Could not send that");
    }
    this.#busy = false;
    form.removeAttribute("aria-busy");
    for (const x of off) x.disabled = false;
    this.#sync();
  }
}

if (typeof customElements !== "undefined" && !customElements.get("dync-ask-card")) {
  customElements.define("dync-ask-card", DyncAskCard);
}
