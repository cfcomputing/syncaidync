/** Title, favicon, notifications, and reminder loop. */

import { askLabel, newAsks, openAsks, readySessions } from "./asks.js";
import { store } from "./store.js";
import { diffQueue } from "./queue.js";
import { pillText } from "./goal.js";
import { play, unlock } from "./sound.js";
import * as prefs from "./prefs.js";
import * as route from "./route.js";
import * as native from "./native.js";

const DEFAULT_ALERTS = {
  sound: true,
  volume: 0.7,
  notify: true,
  remind_minutes: 5,
  on_ready: true,
};

const BASE_FAVICON = "/favicon.svg";
const WARN_DOT = "#f0b429";

let started = false;
let previous = null; // null until first snapshot processed
let askedBefore = null; // keys of the asks already seen
let lastRemindAt = 0;
let remindTimer = null;
let iconLink = null;

export function titleForCount(count) {
  const n = Number(count) || 0;
  return n > 0 ? `(${n}) SyncAiDync` : "SyncAiDync";
}

/**
 * Whether a reminder tone is due.
 * @param {{ remind_minutes: number|false, blockedCount: number, now: number, lastRemindAt: number }} input
 */
export function shouldRemind(input) {
  const minutes = input.remind_minutes;
  if (minutes === false || minutes == null || !(minutes > 0)) return false;
  if (!(input.blockedCount > 0)) return false;
  const last = input.lastRemindAt || 0;
  if (!last) return false; // wait one full interval after start / last alert
  return input.now - last >= minutes * 60_000;
}

function alertsPrefs() {
  return prefs.get("alerts", DEFAULT_ALERTS) || DEFAULT_ALERTS;
}

function faviconWithDot() {
  return `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" fill="none">
  <defs>
    <linearGradient id="g" x1="4" y1="4" x2="28" y2="28" gradientUnits="userSpaceOnUse">
      <stop stop-color="#a78bfa"/>
      <stop offset="1" stop-color="#818cf8"/>
    </linearGradient>
  </defs>
  <path d="M 24.485 7.515 A 12 12 0 0 1 24.485 24.485" stroke="url(#g)" stroke-width="2.5" stroke-linecap="round"/>
  <path d="M 7.515 24.485 A 12 12 0 0 1 7.515 7.515" stroke="url(#g)" stroke-width="2.5" stroke-linecap="round"/>
  <polyline points="11,12 15,16 11,20" stroke="#e8e8ed" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>
  <line x1="17" y1="20" x2="21" y2="20" stroke="#e8e8ed" stroke-width="2.5" stroke-linecap="round"/>
  <circle cx="26" cy="26" r="5" fill="${WARN_DOT}"/>
</svg>`)}`;
}

function ensureIconLink() {
  if (iconLink && iconLink.isConnected) return iconLink;
  iconLink = document.querySelector('link[rel="icon"]');
  if (!iconLink) {
    iconLink = document.createElement("link");
    iconLink.rel = "icon";
    document.head.appendChild(iconLink);
  }
  return iconLink;
}

export function applyChrome(count) {
  document.title = titleForCount(count);
  const link = ensureIconLink();
  link.href = count > 0 ? faviconWithDot() : BASE_FAVICON;
  if (native.isNative()) native.setBadge(count);
}

function focusedTerminalSession() {
  const term = document.querySelector('dync-terminal[mode="edit"]');
  return term?.getAttribute("session") || null;
}

function alertsEnabled() {
  const r = route.current();
  if (r.solo) return false;
  return true;
}

/** Show a system notification; clicking it brings the window forward and calls `open`. */
function notify({ id, title, body, open }) {
  if (!alertsPrefs().notify) return;
  if (native.isNative()) {
    native.notify({ id, title, body });
    return;
  }
  if (!document.hidden || typeof Notification === "undefined") return;
  if (Notification.permission !== "granted") return;
  try {
    const n = new Notification(title, { body, tag: `dync-${id}` });
    n.onclick = () => {
      try {
        window.focus();
      } catch {
        /* ignore */
      }
      open();
      n.close();
    };
  } catch {
    /* ignore */
  }
}

export function openAskCard(key) {
  window.dispatchEvent(new CustomEvent("dync-ask-open", { detail: { key } }));
}

/** One alert for each ask that just became yours. */
function alertAsks(asks) {
  // What you are already looking at needs no alert.
  const fresh = asks.filter((a) => {
    if (document.hidden) return true;
    // The command center shows these as they come.
    if (route.current().name === "center" && (a.kind === "draft" || a.kind === "lead")) return false;
    return !a.session || focusedTerminalSession() !== a.session;
  });
  if (!fresh.length) return;
  play("blocked");
  lastRemindAt = Date.now();
  for (const a of fresh) {
    notify({
      id: `ask:${a.key}`,
      title: `${askLabel(a.kind)}: ${a.title}`,
      body: a.line,
      open: () => openAskCard(a.key),
    });
  }
  // The command center lists what needs you above the graph; elsewhere a banner says so.
  if (route.current().name === "center") return;
  window.dispatchEvent(new CustomEvent("dync-ask-new", { detail: { key: fresh[0].key } }));
}

function alertReady(diffs) {
  if (!alertsPrefs().on_ready) return;
  for (const d of diffs) {
    const session = store.sessions.get(d.id);
    if (d.kind !== "ready" || !session || session.snoozed) continue;
    if (!document.hidden && focusedTerminalSession() === d.id) continue;
    const goalDone = session.goal && ["met", "paused"].includes(session.goal.status);
    play("ready");
    notify({
      id: session.id,
      title: session.title || "Untitled session",
      body: goalDone ? pillText(session.goal) : "Ready for you",
      open: () => route.go({ name: "session", id: session.id }),
    });
    lastRemindAt = Date.now();
  }
}

function tick() {
  if (!alertsEnabled()) {
    applyChrome(0);
    return;
  }

  const sessions = store.sessions;
  const asks = openAsks(store);
  const ready = readySessions(sessions);
  applyChrome(asks.length + ready.length);
  // Drafts and gates wait quietly; the reminder is for work that is stopped.
  const stopped = asks.filter((a) => a.kind !== "draft").length;

  const diffs = diffQueue(previous, sessions);
  const fresh = newAsks(askedBefore, asks);
  if (previous == null) {
    if (stopped > 0) lastRemindAt = Date.now();
  } else {
    alertAsks(fresh);
    alertReady(diffs);
  }
  if (store.hasSessionSnapshot && store.leadLoaded) {
    askedBefore = new Set(asks.map((a) => a.key));
    previous = new Map(
      [...sessions].map(([id, s]) => [id, { ...s, blocked: s.blocked ? { ...s.blocked } : null }]),
    );
  }

  const settings = alertsPrefs();
  if (
    shouldRemind({
      remind_minutes: settings.remind_minutes,
      blockedCount: stopped,
      now: Date.now(),
      lastRemindAt,
    })
  ) {
    play("remind");
    lastRemindAt = Date.now();
  }

  window.dispatchEvent(
    new CustomEvent("dync-queue", {
      detail: { total: asks.length + ready.length, blocked: stopped, ready: ready.length },
    }),
  );
}

export function startAlerts() {
  if (started) return;
  started = true;

  // Unlock audio on first gesture.
  const unlockOnce = () => {
    unlock();
    window.removeEventListener("pointerdown", unlockOnce, true);
    window.removeEventListener("keydown", unlockOnce, true);
  };
  window.addEventListener("pointerdown", unlockOnce, true);
  window.addEventListener("keydown", unlockOnce, true);

  store.subscribe(() => tick());
  document.addEventListener("visibilitychange", () => tick());
  window.addEventListener("dync-alerts-prefs", () => tick());

  remindTimer = setInterval(() => tick(), 15_000);
  tick();
}

export function stopAlerts() {
  started = false;
  previous = null;
  askedBefore = null;
  if (remindTimer) {
    clearInterval(remindTimer);
    remindTimer = null;
  }
}

export { DEFAULT_ALERTS };
