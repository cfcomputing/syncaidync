/** Everything that waits on your answer, in one list: the card, the menu and the alerts use it. */

import { openQuestions } from "./journal.js";
import { queueSessions } from "./queue.js";
import { draftWorks, gatedWorks } from "./work.js";

const RANK = { question: 0, approval: 0, startup: 0, lead: 1, gate: 2, draft: 3 };

const values = (list) => (list instanceof Map ? [...list.values()] : [...(list || [])]);

/** True while the lead is dealing with a session's block, so it is not yours yet. */
export function isHeld(session, holding) {
  return session?.state === "blocked" && holding?.get?.(session.id) === session.state_since;
}

/** True while the lead looks at a gate it may accept. */
export function isGateHeld(work, gate, holding) {
  const since = holding?.get?.(`gate:${work?.id}:${gate?.node}`);
  return since !== undefined && since === gate?.at;
}

/** Sessions in Your move that ask nothing: ready for a look. */
export function readySessions(sessions) {
  return queueSessions(sessions).filter((s) => s.state === "ready");
}

/**
 * What waits on your answer: blocked sessions, the lead's questions, gates and drafted works,
 * in that order, the longest wait first.
 * @param {{ sessions?: any, works?: any, journal?: any, holding?: Map<string, number> }} store
 * @returns {{ key: string, kind: string, at: number, work?: string, node?: string,
 *   session?: string, entry?: string, folder?: boolean, title: string, line: string,
 *   says: string }[]} `folder`: it asks which folder to work in
 */
export function openAsks({ sessions, works, journal, holding } = {}) {
  const workById = new Map(values(works).map((w) => [w.id, w]));
  const entries = values(journal);
  const questions = openQuestions(entries);
  const told = new Set();
  const out = [];
  const place = (refs) => {
    const w = workById.get(refs?.work);
    const n = (w?.nodes || []).find((x) => x.id === refs?.node);
    return n?.title || w?.title || "";
  };

  for (const s of queueSessions(sessions)) {
    if (s.state !== "blocked") continue;
    const about = questions.filter((q) => q.refs?.session === s.id && (q.at || 0) >= (s.state_since || 0));
    for (const q of about) told.add(q.id);
    if (isHeld(s, holding)) continue;
    const kind = s.blocked?.kind || "question";
    // The lead's own words about this block: what it asks, else what it said.
    const said = about.at(-1) || entries
      .filter((e) => e.kind === "reply" && e.refs?.session === s.id && (e.at || 0) >= (s.state_since || 0))
      .at(-1);
    out.push({
      key: `s:${s.id}:${s.state_since || 0}`,
      kind: kind in RANK ? kind : "question",
      at: s.state_since || 0,
      work: s.work || undefined,
      node: s.node || undefined,
      session: s.id,
      title: s.title || place(s) || "Session",
      line: s.blocked?.message || "Needs a look",
      says: said?.text || "",
    });
  }
  for (const q of questions) {
    if (told.has(q.id)) continue;
    out.push({
      key: `q:${q.id}`,
      kind: "lead",
      at: q.at || 0,
      work: q.refs?.work || undefined,
      node: q.refs?.node || undefined,
      session: q.refs?.session || undefined,
      entry: q.id,
      folder: Boolean(q.folder_for),
      title: place(q.refs) || "The lead",
      line: q.text || "",
      says: "",
    });
  }
  for (const w of gatedWorks(works)) {
    for (const g of w.gates || []) {
      if (isGateHeld(w, g, holding)) continue;
      const n = (w.nodes || []).find((x) => x.id === g.node);
      out.push({
        key: `g:${w.id}:${g.node}:${g.at || 0}`,
        kind: "gate",
        at: g.at || 0,
        work: w.id,
        node: g.node,
        session: n?.session || undefined,
        title: n?.title || w.title || "Work",
        line: g.class === "no_undo" ? "Finished, with a change that has no undo" : "Finished. Accept it to go on",
        says: "",
      });
    }
  }
  for (const w of draftWorks(works)) {
    const n = (w.nodes || []).length;
    out.push({
      key: `d:${w.id}`,
      kind: "draft",
      at: w.created_at || 0,
      work: w.id,
      title: w.title || "Work",
      line: `A graph of ${n} node${n === 1 ? "" : "s"} waits for your Start`,
      says: "",
    });
  }
  return out.sort((a, b) => RANK[a.kind] - RANK[b.kind] || a.at - b.at);
}

/** Asks that were not there before. Nothing on the first look (`previous` null). */
export function newAsks(previous, asks) {
  return previous ? asks.filter((a) => !previous.has(a.key)) : [];
}

/** Short name for what kind of answer an ask wants. */
export function askLabel(kind) {
  return {
    question: "Question",
    approval: "Approval",
    startup: "Startup",
    lead: "Lead asks",
    gate: "Gate",
    draft: "Ready to start",
  }[kind] || "Needs you";
}

/**
 * Answers read from the card, one per question, or null while one is missing. Words replace a
 * pick where only one answer is allowed.
 * @param {{ multi?: boolean }[]} questions
 * @param {{ choices: number[], text: string }[]} given
 */
export function readAnswers(questions, given) {
  const out = questions.map((q, i) => {
    const text = String(given[i]?.text || "").trim();
    const choices = given[i]?.choices || [];
    return { choices: text && !q.multi ? [] : choices, text };
  });
  return out.every((a) => a.choices.length || a.text) ? out : null;
}
