/** Live sessions/pulls/meta via SSE. */

import { api } from "./api.js";
import { leadThread } from "./driver.js";

const listeners = new Set();

export const store = {
  sessions: new Map(),
  hasSessionSnapshot: false,
  pulls: new Map(),
  works: new Map(),
  /** The lead's journal, by entry id. */
  journal: new Map(),
  /** Bumped whenever the journal changes, so views can skip repaints. */
  journalRev: 0,
  /** New works whose graph is being drawn: `{ id, title, at }`. */
  planning: [],
  /** What the lead is dealing with: a session id or `gate:<work>:<node>`, to when it began. */
  holding: new Map(),
  /** True once the lead was asked for, even when that failed. */
  leadLoaded: false,
  leadSettings: null,
  leadThinking: false,
  /** When the lead's last turn started thinking, for the driver's timer. */
  leadThinkingSince: 0,
  /** The lead's ongoing conversation, `{ turns, started_at }`, or null before its first turn. */
  leadThread: null,
  meta: null,
  update: null,
  connected: false,
  subscribe(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
};

let source = null;
let started = false;

function holdingMap(list) {
  return new Map((Array.isArray(list) ? list : []).filter((h) => h?.key).map((h) => [h.key, h.since]));
}

function planningList(list) {
  return (Array.isArray(list) ? list : []).filter((p) => p?.id);
}

function emit() {
  for (const fn of listeners) {
    try {
      fn(store);
    } catch (_) {
      /* subscriber errors stay local */
    }
  }
}

function applyEvent(type, data) {
  switch (type) {
    case "state": {
      if (!Array.isArray(data?.sessions)) return;
      store.sessions = new Map(data.sessions.map((s) => [s.id, s]));
      store.pulls = new Map((data.pulls || []).map((p) => [p.id, p]));
      store.works = new Map((data.works || []).map((w) => [w.id, w]));
      store.hasSessionSnapshot = true;
      // A fresh snapshot means events may have been missed: reload the journal too.
      loadLead();
      break;
    }
    case "session":
      if (data?.id) store.sessions.set(data.id, data);
      break;
    case "session_gone":
      if (data?.id) store.sessions.delete(data.id);
      break;
    case "pull":
      if (data?.id) store.pulls.set(data.id, data);
      break;
    case "pull_gone":
      if (data?.id) store.pulls.delete(data.id);
      break;
    case "work":
      if (data?.id) store.works.set(data.id, data);
      break;
    case "work_gone":
      if (data?.id) store.works.delete(data.id);
      break;
    case "lead_entry":
      if (data?.id) {
        store.journal.set(data.id, data);
        store.journalRev++;
      }
      break;
    case "lead_entry_gone":
      if (data?.id && store.journal.delete(data.id)) store.journalRev++;
      break;
    case "lead_turn":
      store.leadThinking = data?.state === "thinking";
      store.leadThinkingSince = store.leadThinking ? Date.now() : 0;
      break;
    case "lead_holding":
      store.holding = holdingMap(data);
      break;
    case "lead_planning":
      store.planning = planningList(data);
      break;
    case "lead_thread":
      store.leadThread = leadThread(data);
      break;
    case "lead_settings":
      if (data && typeof data === "object") store.leadSettings = data;
      break;
    case "work_notice":
      if (data?.message) {
        window.dispatchEvent(
          new CustomEvent("dync-toast", { detail: { message: data.message, kind: data.kind || "" } }),
        );
      }
      return;
    default:
      return;
  }
  emit();
}

function connect() {
  if (source) {
    source.close();
    source = null;
  }
  source = new EventSource("/api/v1/stream", { withCredentials: true });
  source.onopen = () => {
    store.connected = true;
    emit();
  };
  source.onerror = () => {
    if (store.connected) {
      store.connected = false;
      emit();
    }
  };
  for (const type of [
    "state",
    "session",
    "session_gone",
    "pull",
    "pull_gone",
    "work",
    "work_gone",
    "work_notice",
    "lead_entry",
    "lead_entry_gone",
    "lead_settings",
    "lead_turn",
    "lead_thread",
    "lead_holding",
    "lead_planning",
  ]) {
    source.addEventListener(type, (ev) => {
      try {
        applyEvent(type, JSON.parse(ev.data));
      } catch (_) {
        /* ignore bad frames */
      }
    });
  }
}

let leadLoad = null;

function loadLead() {
  if (leadLoad) return leadLoad;
  leadLoad = api
    .get("/lead")
    .then((lead) => {
      store.journal = new Map((lead?.journal || []).map((e) => [e.id, e]));
      store.journalRev++;
      store.leadSettings = lead?.settings || null;
      store.holding = holdingMap(lead?.holding);
      store.planning = planningList(lead?.planning);
      store.leadThinking = !!lead?.thinking;
      if (store.leadThinking && !store.leadThinkingSince) store.leadThinkingSince = Date.now();
      store.leadThread = leadThread(lead?.thread);
      emit();
    })
    .catch(() => {})
    .finally(() => {
      leadLoad = null;
      store.leadLoaded = true;
      emit();
    });
  return leadLoad;
}

export async function startStore() {
  if (started) return store;
  started = true;
  store.meta = await api.get("/meta");
  connect();
  api.get("/update").then((update) => {
    store.update = update;
    window.dispatchEvent(new Event("dync-update"));
  }).catch(() => {});
  return store;
}

export function stopStore() {
  started = false;
  if (source) {
    source.close();
    source = null;
  }
  store.connected = false;
  store.hasSessionSnapshot = false;
}
