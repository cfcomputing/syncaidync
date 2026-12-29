import { DyncElement, html, escapeText } from "../lib/element.js";
import { store } from "../lib/store.js";
import * as route from "../lib/route.js";
import { openAsk } from "./dync-ask.js";
import { startDraft } from "./dync-work-group.js";
import {
  RING,
  boundsOf,
  centerCounts,
  fitCamera,
  hitTest,
  layoutCenter,
  nearestInDirection,
  workCluster,
} from "../lib/center.js";

const KIND_WORDS = { core: "Lead", work: "Work", node: "Node", session: "Session", past: "Finished work" };
const STAR_COUNT = 260;
/** Below this zoom, only works and the core carry labels. */
const LABEL_ZOOM = { work: 0.32, session: 0.75, node: 0.85, past: 1.1 };

/** A small seeded random source, so the star field stays put between visits. */
function seeded(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function reducedMotion() {
  return !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}

/**
 * The map of everything: the lead at the core, works as arms with their nodes clustered at the
 * ends, finished works on a dim outer ring, plain sessions orbiting close in. Click a cluster to
 * dive in, double-click or press Enter to open what is selected, Esc to back out.
 */
export class DyncCenter extends DyncElement {
  #layout = { items: [], links: [] };
  #byId = new Map();
  #cam = { x: 0, y: 0, zoom: 1 };
  #goal = null;
  #selected = null;
  #hover = null;
  #focusWork = null;
  #colors = {};
  #colorsAt = 0;
  #stars = [];
  #frame = 0;
  #size = { w: 0, h: 0, dpr: 1 };
  #drag = null;
  #listKey = "";
  #fitted = false;
  #lastInput = 0;
  #lastDraw = 0;

  mount() {
    this.render(
      html`<section class="center" aria-label="Command center">
        <canvas class="center-canvas" tabindex="0" role="application"
          aria-label="Command center map. Arrow keys move between works, nodes and sessions; Enter opens; Escape backs out; slash goes to the driver."
          aria-describedby="center-help"></canvas>
        <div class="center-hud">
          <p class="center-title">Everything</p>
          <p class="center-counts" data-counts aria-live="polite"></p>
          <p class="center-help muted sm" id="center-help">Click a cluster to dive in · double-click or Enter opens · Esc backs out · / talks to the lead</p>
        </div>
        <div class="center-tip" data-tip hidden></div>
        <aside class="center-panel" data-panel hidden aria-live="polite"></aside>
        <div class="center-tools">
          <button type="button" class="ghost sm" data-fit title="Show everything (0)">Show all</button>
        </div>
        <nav class="center-list" aria-label="Everything on the map" data-list></nav>
      </section>`,
    );
    const rand = seeded(7717);
    this.#stars = Array.from({ length: STAR_COUNT }, () => ({
      x: (rand() - 0.5) * 2600,
      y: (rand() - 0.5) * 2600,
      r: 0.4 + rand() * 1.3,
      a: 0.15 + rand() * 0.55,
      depth: 0.25 + rand() * 0.5,
    }));

    const canvas = this.querySelector("canvas");
    this.cleanup(store.subscribe(() => this.#relayout()));
    const ro = new ResizeObserver(() => this.#resize());
    ro.observe(this.querySelector(".center"));
    this.cleanup(() => ro.disconnect());

    this.on(canvas, "wheel", (ev) => this.#onWheel(ev), { passive: false });
    this.on(canvas, "pointerdown", (ev) => this.#onDown(ev));
    this.on(canvas, "pointermove", (ev) => this.#onMove(ev));
    this.on(canvas, "pointerup", (ev) => this.#onUp(ev));
    this.on(canvas, "pointerleave", () => this.#setHover(null));
    this.on(canvas, "dblclick", (ev) => {
      const it = this.#itemAt(ev);
      if (it) this.#open(it);
    });
    this.on(canvas, "keydown", (ev) => this.#onKey(ev));
    this.on(this, "click", (ev) => {
      const link = ev.target.closest('[data-list] a[href^="#/w/"]');
      if (link && !this.#leaveFor(decodeURIComponent(link.hash.slice(4)))) return void ev.preventDefault();
      if (ev.target.closest("[data-fit]")) return void this.#backOut(true);
      const open = ev.target.closest("[data-open]");
      if (open) {
        const it = this.#byId.get(open.dataset.open);
        if (it) this.#open(it);
        return;
      }
      const start = ev.target.closest("[data-start-work]");
      if (start) return void startDraft(start.dataset.startWork, start);
      const openWork = ev.target.closest("[data-open-work]");
      if (openWork && this.#leaveFor(openWork.dataset.openWork)) route.go({ name: "work", id: openWork.dataset.openWork });
    });

    this.#relayout();
    this.#resize();
    this.#loop();
    this.cleanup(() => cancelAnimationFrame(this.#frame));
  }

  // ---- layout and camera ----

  #relayout() {
    const worksBefore = this.#layout.items.filter((it) => it.kind === "work").length;
    this.#layout = layoutCenter({ works: store.works, sessions: store.sessions, thinking: store.leadThinking });
    this.#byId = new Map(this.#layout.items.map((it) => [it.id, it]));
    if (this.#selected && !this.#byId.has(this.#selected)) this.#select(null);
    if (this.#focusWork && !this.#byId.has(`w:${this.#focusWork}`)) this.#focusWork = null;
    if (!this.#fitted && this.#size.w) this.#fitAll(true);
    // A work just appeared: bring it into view, unless you are looking at something.
    else if (!this.#selected && !this.#focusWork && !this.#drag &&
      this.#layout.items.filter((it) => it.kind === "work").length > worksBefore) this.#fitAll();
    this.#paintHud();
    this.#paintList();
    this.#paintPanel();
    this.#lastInput = performance.now();
  }

  #resize() {
    const canvas = this.querySelector("canvas");
    const box = this.querySelector(".center")?.getBoundingClientRect();
    if (!canvas || !box) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.#size = { w: box.width, h: box.height, dpr };
    canvas.width = Math.max(1, Math.round(box.width * dpr));
    canvas.height = Math.max(1, Math.round(box.height * dpr));
    canvas.style.width = `${box.width}px`;
    canvas.style.height = `${box.height}px`;
    if (this.#focusWork) this.#fitWork(this.#focusWork);
    else if (!this.#selected || !this.#fitted) this.#fitAll(true);
    this.#lastInput = performance.now();
  }

  #fitAll(jump = false) {
    if (!this.#size.w) return;
    const items = this.#layout.items;
    const box = boundsOf(items.length > 1 ? items : [{ x: 0, y: 0, r: RING.works }], 80);
    this.#aim(this.#fitBox(box, 1.4), jump);
    this.#fitted = true;
  }

  #fitBox(box, maxZoom) {
    // Leave the heading's height free at the top.
    const top = Math.min(96, this.#size.h / 4);
    const cam = fitCamera(box, this.#size.w, this.#size.h - top, maxZoom);
    return { ...cam, y: cam.y - top / 2 / cam.zoom };
  }

  #fitWork(workId) {
    const cluster = workCluster(this.#layout.items, workId);
    if (!cluster.length) return;
    this.#aim(this.#fitBox(boundsOf(cluster, 90), 2.4));
  }

  #aim(cam, jump = false) {
    if (jump || reducedMotion()) {
      this.#cam = { ...cam };
      this.#goal = null;
    } else {
      this.#goal = { ...cam };
    }
    this.#lastInput = performance.now();
  }

  #toWorld(px, py) {
    const { w, h } = this.#size;
    return { x: (px - w / 2) / this.#cam.zoom + this.#cam.x, y: (py - h / 2) / this.#cam.zoom + this.#cam.y };
  }

  #toScreen(x, y) {
    const { w, h } = this.#size;
    return { x: (x - this.#cam.x) * this.#cam.zoom + w / 2, y: (y - this.#cam.y) * this.#cam.zoom + h / 2 };
  }

  #itemAt(ev) {
    const rect = ev.currentTarget.getBoundingClientRect();
    const p = this.#toWorld(ev.clientX - rect.left, ev.clientY - rect.top);
    return hitTest(this.#layout.items, p.x, p.y, 8 / this.#cam.zoom);
  }

  // ---- input ----

  #onWheel(ev) {
    ev.preventDefault();
    const rect = ev.currentTarget.getBoundingClientRect();
    const px = ev.clientX - rect.left;
    const py = ev.clientY - rect.top;
    const before = this.#toWorld(px, py);
    const factor = Math.exp(-ev.deltaY * (ev.ctrlKey ? 0.01 : 0.0015));
    const zoom = Math.min(4, Math.max(0.12, this.#cam.zoom * factor));
    this.#goal = null;
    this.#cam.zoom = zoom;
    const after = this.#toWorld(px, py);
    this.#cam.x += before.x - after.x;
    this.#cam.y += before.y - after.y;
    this.#lastInput = performance.now();
  }

  #onDown(ev) {
    ev.currentTarget.setPointerCapture?.(ev.pointerId);
    this.#drag = { x: ev.clientX, y: ev.clientY, cam: { ...this.#cam }, moved: false };
  }

  #onMove(ev) {
    if (this.#drag) {
      const dx = ev.clientX - this.#drag.x;
      const dy = ev.clientY - this.#drag.y;
      if (!this.#drag.moved && Math.hypot(dx, dy) > 4) this.#drag.moved = true;
      if (this.#drag.moved) {
        this.#goal = null;
        this.#cam.x = this.#drag.cam.x - dx / this.#cam.zoom;
        this.#cam.y = this.#drag.cam.y - dy / this.#cam.zoom;
        this.#lastInput = performance.now();
        return;
      }
    }
    this.#setHover(this.#itemAt(ev), ev);
  }

  #onUp(ev) {
    const drag = this.#drag;
    this.#drag = null;
    if (!drag || drag.moved) return;
    const it = this.#itemAt(ev);
    if (!it) {
      this.#backOut(true);
      return;
    }
    if (it.kind === "core") {
      this.#select(it.id);
      openAsk();
      return;
    }
    this.#select(it.id, true);
    if (it.kind === "node") openAsk();
  }

  #onKey(ev) {
    const dirs = { ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right" };
    if (dirs[ev.key]) {
      ev.preventDefault();
      const from = this.#selected || "core";
      const next = this.#byId.has(from) ? nearestInDirection(this.#layout.items, from, dirs[ev.key]) : "core";
      this.#select(next || from, true);
      return;
    }
    if (ev.key === "Enter") {
      ev.preventDefault();
      const it = this.#byId.get(this.#selected || "core");
      if (it) this.#open(it);
      return;
    }
    if (ev.key === "Escape") {
      if (this.#selected || this.#focusWork) {
        ev.preventDefault();
        ev.stopPropagation();
        this.#backOut();
      }
      return;
    }
    if (ev.key === "0") return void this.#backOut(true);
    if (ev.key === "/") {
      ev.preventDefault();
      openAsk();
      return;
    }
    if (ev.key === "+" || ev.key === "=" || ev.key === "-") {
      ev.preventDefault();
      const zoom = Math.min(4, Math.max(0.12, this.#cam.zoom * (ev.key === "-" ? 0.8 : 1.25)));
      this.#aim({ ...this.#cam, zoom });
    }
  }

  clearSelection() {
    this.#backOut(true);
    this.querySelector("canvas").focus({ preventScroll: true });
  }

  /** Esc: from a node to its work, from a work to everything. */
  #backOut(all = false) {
    const sel = this.#selected ? this.#byId.get(this.#selected) : null;
    if (!all && sel?.kind === "node" && sel.work) {
      this.#select(`w:${sel.work}`, true);
      return;
    }
    this.#focusWork = null;
    this.#select(null);
    this.#fitAll();
  }

  #select(id, move = false) {
    this.#selected = id;
    const it = id ? this.#byId.get(id) : null;
    // The driver points at what is selected; its messages still go through the lead.
    this.dispatchEvent(new CustomEvent("work-pick", { bubbles: true, detail: it?.about || null }));
    this.#setHover(null);
    if (move && it) {
      if ((it.kind === "work" || it.kind === "node") && it.work) {
        if (this.#focusWork !== it.work || it.kind === "work") this.#fitWork(it.work);
        this.#focusWork = it.work;
      } else {
        this.#focusWork = null;
        this.#aim({ x: it.x, y: it.y, zoom: Math.max(this.#cam.zoom, 1.3) });
      }
    }
    this.#paintPanel();
    this.#lastInput = performance.now();
  }

  #open(it) {
    if (it.kind === "core") return void openAsk();
    // The command center shows the graph beside the conversation instead of leaving it.
    if (it.href?.startsWith("#/w/") && !this.#leaveFor(it.work || it.about?.work)) return;
    if (it.href) location.hash = it.href;
  }

  /** Tell whoever holds the map that a work should open; false when they show it themselves. */
  #leaveFor(work) {
    return this.dispatchEvent(new CustomEvent("center-open-work", { bubbles: true, cancelable: true, detail: { work } }));
  }

  #setHover(it, ev) {
    const id = it?.id || null;
    const tip = this.querySelector("[data-tip]");
    this.querySelector("canvas").style.cursor = it ? "pointer" : "";
    if (!it || !ev) {
      this.#hover = null;
      tip.hidden = true;
      return;
    }
    if (id !== this.#hover) {
      this.#hover = id;
      tip.innerHTML = `<strong>${escapeText(it.label)}</strong><span>${escapeText(it.detail)}</span>`;
      this.#lastInput = performance.now();
    }
    const rect = this.querySelector(".center").getBoundingClientRect();
    tip.style.left = `${ev.clientX - rect.left + 14}px`;
    tip.style.top = `${ev.clientY - rect.top + 14}px`;
    tip.hidden = false;
  }

  // ---- DOM around the canvas ----

  #paintHud() {
    const c = centerCounts(this.#layout.items);
    const parts = [
      `${c.works} work${c.works === 1 ? "" : "s"}`,
      c.working ? `${c.working} working` : "",
      c.you ? `<span class="center-you">${c.you} need${c.you === 1 ? "s" : ""} you</span>` : "",
      c.failed ? `<span class="center-failed">${c.failed} failed</span>` : "",
      c.past ? `${c.past} finished` : "",
    ].filter(Boolean);
    this.querySelector("[data-counts]").innerHTML = parts.join(" · ");
  }

  #paintPanel() {
    const panel = this.querySelector("[data-panel]");
    const it = this.#selected ? this.#byId.get(this.#selected) : null;
    if (!it || it.kind === "core") {
      panel.hidden = true;
      panel.innerHTML = "";
      return;
    }
    const opens = it.draft ? "Review graph" : it.href?.startsWith("#/s/") ? "Open session" : "Open work";
    const showWork = it.kind === "node" && it.work && !it.href?.startsWith("#/w/");
    panel.classList.toggle("center-node-actions", it.kind === "node");
    panel.innerHTML = `
      <p class="center-kind" data-glow="${escapeText(it.glow)}">${escapeText(KIND_WORDS[it.kind] || "")}</p>
      <h2 class="center-name">${escapeText(it.label)}</h2>
      <p class="muted sm">${escapeText(it.detail)}</p>
      <div class="center-panel-actions">
        ${it.draft ? `<button type="button" class="sm" data-start-work="${escapeText(it.work)}">Start</button>` : ""}
        ${it.href ? `<button type="button" class="${it.draft ? "ghost " : ""}sm" data-open="${escapeText(it.id)}">${opens}</button>` : ""}
        ${showWork ? `<button type="button" class="ghost sm" data-open-work="${escapeText(it.work)}">Open work</button>` : ""}
      </div>`;
    panel.hidden = false;
  }

  #paintList() {
    const items = this.#layout.items.filter((it) => it.kind !== "core");
    const key = items.map((it) => `${it.id}|${it.label}|${it.detail}`).join("\n");
    if (key === this.#listKey) return;
    this.#listKey = key;
    this.querySelector("[data-list]").innerHTML = items.length
      ? `<ul>${items
          .map(
            (it) =>
              `<li><a href="${escapeText(it.href || "#/")}">${escapeText(KIND_WORDS[it.kind])}: ${escapeText(it.label)} (${escapeText(it.detail)})</a></li>`,
          )
          .join("")}</ul>`
      : "<p>No works or sessions yet.</p>";
  }

  // ---- drawing ----

  #readColors(now) {
    if (this.#colors.bg && now - this.#colorsAt < 600) return;
    this.#colorsAt = now;
    const cs = getComputedStyle(document.documentElement);
    const v = (name, fallback) => cs.getPropertyValue(name).trim() || fallback;
    this.#colors = {
      bg: v("--bg", "#06060b"),
      text: v("--text", "#e8e8ed"),
      muted: v("--text-muted", "#9a9aac"),
      accent: v("--accent", "#a78bfa"),
      accent2: v("--accent-2", "#818cf8"),
      warn: v("--warn", "#f5b84a"),
      danger: v("--danger", "#f15a5a"),
      ok: v("--ok", "#34d399"),
      mono: v("--font-mono", "ui-monospace, monospace"),
      day: document.documentElement.getAttribute("data-appearance") === "day",
    };
  }

  #glowColor(glow) {
    const c = this.#colors;
    return { you: c.warn, working: c.accent, failed: c.danger, done: c.muted, idle: c.accent2 }[glow] || c.accent2;
  }

  #loop = () => {
    this.#frame = requestAnimationFrame(this.#loop);
    if (document.hidden || !this.isConnected) return;
    const now = performance.now();
    // Busy: full rate. Settled: about 20 frames a second, enough for the slow pulses.
    const settled = !this.#goal && !this.#drag && now - this.#lastInput > 1500;
    const gap = settled ? (reducedMotion() ? 1000 : 50) : 0;
    if (now - this.#lastDraw < gap) return;
    this.#lastDraw = now;
    if (this.#goal) {
      const k = 0.14;
      this.#cam.x += (this.#goal.x - this.#cam.x) * k;
      this.#cam.y += (this.#goal.y - this.#cam.y) * k;
      this.#cam.zoom += (this.#goal.zoom - this.#cam.zoom) * k;
      if (
        Math.abs(this.#goal.x - this.#cam.x) < 0.5 &&
        Math.abs(this.#goal.y - this.#cam.y) < 0.5 &&
        Math.abs(this.#goal.zoom - this.#cam.zoom) < 0.002
      ) {
        this.#cam = { ...this.#goal };
        this.#goal = null;
      }
    }
    this.#draw(now);
  };

  #draw(now) {
    const canvas = this.querySelector("canvas");
    const ctx = canvas?.getContext("2d");
    if (!ctx || !this.#size.w) return;
    this.#readColors(now);
    const c = this.#colors;
    const motion = !reducedMotion();
    const t = motion ? now / 1000 : 0;
    const { w, h, dpr } = this.#size;
    const z = this.#cam.zoom;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    // Stars drift slower than the map, for depth.
    ctx.fillStyle = c.text;
    for (const s of this.#stars) {
      const sx = (s.x - this.#cam.x * s.depth) * Math.min(z, 1) * 0.9 + w / 2;
      const sy = (s.y - this.#cam.y * s.depth) * Math.min(z, 1) * 0.9 + h / 2;
      if (sx < -4 || sy < -4 || sx > w + 4 || sy > h + 4) continue;
      const twinkle = motion ? 0.65 + 0.35 * Math.sin(t * 1.3 + s.x) : 1;
      ctx.globalAlpha = s.a * twinkle * (c.day ? 0.35 : 0.7);
      ctx.beginPath();
      ctx.arc(sx, sy, s.r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    ctx.save();
    ctx.translate(w / 2, h / 2);
    ctx.scale(z, z);
    ctx.translate(-this.#cam.x, -this.#cam.y);

    // Rings: where works, sessions and finished works sit.
    ctx.lineWidth = 1 / z;
    for (const [r, alpha, dash] of [
      [RING.sessions, 0.18, [2, 6]],
      [RING.works, 0.22, [3, 9]],
      [RING.past, 0.12, [1, 10]],
    ]) {
      ctx.strokeStyle = c.accent;
      ctx.globalAlpha = alpha;
      ctx.setLineDash(dash.map((d) => d / z));
      ctx.lineDashOffset = motion ? (-t * 6) / z : 0;
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;

    const items = this.#layout.items;
    const focus = this.#focusWork;
    const dimmed = (it) => focus && it.work !== focus && it.kind !== "core";

    // Links: arms curve out of the core like tentacles and sway a little.
    for (const l of this.#layout.links) {
      const a = this.#byId.get(l.from);
      const b = this.#byId.get(l.to);
      if (!a || !b) continue;
      const fade = dimmed(b) ? 0.25 : 1;
      if (l.kind === "arm") {
        const mx = (a.x + b.x) / 2;
        const my = (a.y + b.y) / 2;
        const sway = motion ? Math.sin(t * 0.6 + b.x * 0.01) * 26 : 0;
        const nx = -(b.y - a.y);
        const ny = b.x - a.x;
        const len = Math.hypot(nx, ny) || 1;
        const cx = mx + (nx / len) * (40 + sway);
        const cy = my + (ny / len) * (40 + sway);
        const grad = ctx.createLinearGradient(a.x, a.y, b.x, b.y);
        grad.addColorStop(0, c.accent);
        grad.addColorStop(1, this.#glowColor(b.glow));
        ctx.strokeStyle = grad;
        ctx.globalAlpha = 0.55 * fade;
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.quadraticCurveTo(cx, cy, b.x, b.y);
        ctx.stroke();
        // Live arms carry pulses out to their work.
        if (motion && (b.glow === "working" || b.glow === "you")) {
          for (let k = 0; k < 2; k++) {
            const p = (t * 0.35 + k * 0.5 + (b.x + 1000) * 0.0007) % 1;
            const q = 1 - p;
            const px = q * q * a.x + 2 * q * p * cx + p * p * b.x;
            const py = q * q * a.y + 2 * q * p * cy + p * p * b.y;
            ctx.globalAlpha = 0.9 * fade * Math.sin(p * Math.PI);
            ctx.fillStyle = this.#glowColor(b.glow);
            ctx.beginPath();
            ctx.arc(px, py, 3.2, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      } else {
        ctx.strokeStyle = l.kind === "dep" ? this.#glowColor(b.glow) : c.muted;
        ctx.globalAlpha = (l.kind === "dep" ? 0.5 : l.kind === "orbit" ? 0.22 : 0.08) * fade;
        ctx.lineWidth = l.kind === "dep" ? 1.4 : 1;
        if (l.kind === "past") ctx.setLineDash([2, 8]);
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }
    ctx.globalAlpha = 1;

    // Items, back to front: finished, sessions, works, nodes, core.
    const order = { past: 0, session: 1, work: 2, node: 3, core: 4 };
    const sorted = [...items].sort((p, q) => order[p.kind] - order[q.kind]);
    for (const it of sorted) {
      if (it.kind === "core") this.#drawCore(ctx, it, t, motion);
      else this.#drawItem(ctx, it, t, motion, dimmed(it) ? 0.28 : 1);
    }

    // Selection: a turning dashed ring.
    const sel = this.#selected ? this.#byId.get(this.#selected) : null;
    if (sel) {
      ctx.strokeStyle = c.text;
      ctx.globalAlpha = 0.85;
      ctx.lineWidth = 1.6 / z;
      ctx.setLineDash([6 / z, 5 / z]);
      ctx.lineDashOffset = motion ? -t * 18 : 0;
      ctx.beginPath();
      ctx.arc(sel.x, sel.y, sel.r + 7 + 3 / z, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
    }

    // Labels last, in screen space so they stay crisp at any zoom.
    ctx.restore();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    // Reserve label space for the selected item before placing its neighbors.
    const labels = [];
    const priority = (it) => it.id === this.#selected ? 2 : it.id === this.#hover ? 1 : 0;
    for (const it of sorted.sort((a, b) => priority(b) - priority(a))) {
      if (it.kind === "core") continue;
      const always = it.id === this.#selected || it.id === this.#hover || (focus && it.work === focus);
      if (!always && z < (LABEL_ZOOM[it.kind] ?? 1)) continue;
      if (dimmed(it) && !always) continue;
      const p = this.#toScreen(it.x, it.y);
      if (p.x < -100 || p.y < -40 || p.x > w + 100 || p.y > h + 40) continue;
      const big = it.kind === "work";
      ctx.font = `${big ? 600 : 500} ${big ? 12.5 : 11}px ${c.mono}`;
      const text = it.label.length > 34 ? `${it.label.slice(0, 33)}…` : it.label;
      ctx.globalAlpha = it.kind === "past" ? 0.6 : 0.92;
      // Clear room under the selection ring, and back the text so lines never cut through it.
      let y = p.y + it.r * z + (it.id === this.#selected ? 14 : 6);
      const tw = ctx.measureText(text).width;
      const th = big ? 15 : 13;
      const left = p.x - tw / 2 - 6;
      const right = p.x + tw / 2 + 6;
      const overlaps = () => labels.some((l) => left < l.right && right > l.left && Math.abs(y - l.y) < th + 6);
      if (overlaps()) {
        y = p.y - it.r * z - th - 8;
        if (overlaps()) continue;
      }
      labels.push({ left, right, y });
      const fade = ctx.globalAlpha;
      ctx.globalAlpha = 0.78 * fade;
      ctx.fillStyle = c.bg;
      ctx.beginPath();
      ctx.roundRect(p.x - tw / 2 - 5, y - 2, tw + 10, th + 3, 4);
      ctx.fill();
      ctx.globalAlpha = fade;
      ctx.fillStyle = it.glow === "you" ? c.warn : c.text;
      ctx.fillText(text, p.x, y);
    }
    ctx.globalAlpha = 1;
  }

  #drawItem(ctx, it, t, motion, fade) {
    const col = this.#glowColor(it.glow);
    const live = it.glow === "working" || it.glow === "you";
    const pulse = motion && live ? 0.5 + 0.5 * Math.sin(t * (it.glow === "you" ? 3.2 : 2) + it.x * 0.05) : 0.6;
    // Halo.
    const halo = it.r * (live ? 2.6 + pulse * 0.8 : 1.9);
    const g = ctx.createRadialGradient(it.x, it.y, it.r * 0.4, it.x, it.y, halo);
    g.addColorStop(0, col);
    g.addColorStop(1, "transparent");
    ctx.globalAlpha = (it.glow === "done" ? 0.12 : live ? 0.32 + pulse * 0.2 : 0.2) * fade;
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(it.x, it.y, halo, 0, Math.PI * 2);
    ctx.fill();
    // Body.
    ctx.globalAlpha = (it.glow === "done" ? 0.45 : 0.95) * fade;
    ctx.fillStyle = this.#colors.bg;
    ctx.beginPath();
    ctx.arc(it.x, it.y, it.r, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = col;
    ctx.lineWidth = it.kind === "work" ? 2.4 : 1.6;
    ctx.stroke();
    // Works carry a small orbit of segments, one per node state, like a gauge.
    if (it.kind === "work") {
      ctx.globalAlpha = 0.9 * fade;
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.arc(it.x, it.y, it.r * 0.42, 0, Math.PI * 2);
      ctx.fill();
      ctx.lineWidth = 2;
      const turn = motion ? t * 0.4 : 0;
      for (let k = 0; k < 3; k++) {
        ctx.globalAlpha = (0.35 + k * 0.2) * fade;
        ctx.beginPath();
        ctx.arc(it.x, it.y, it.r + 6, turn + (k * 2 * Math.PI) / 3, turn + (k * 2 * Math.PI) / 3 + 1.1);
        ctx.stroke();
      }
    } else if (it.glow !== "done") {
      ctx.globalAlpha = 0.85 * fade;
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.arc(it.x, it.y, it.r * (live ? 0.35 + pulse * 0.2 : 0.35), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  #drawCore(ctx, it, t, motion) {
    const c = this.#colors;
    const thinking = it.glow === "working";
    const beat = motion ? 0.5 + 0.5 * Math.sin(t * (thinking ? 4 : 1.4)) : 0.5;
    const halo = it.r * (2.6 + beat * 0.6);
    const g = ctx.createRadialGradient(0, 0, it.r * 0.2, 0, 0, halo);
    g.addColorStop(0, c.accent);
    g.addColorStop(0.45, c.accent2);
    g.addColorStop(1, "transparent");
    ctx.globalAlpha = c.day ? 0.28 : 0.42;
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(0, 0, halo, 0, Math.PI * 2);
    ctx.fill();
    // Body: a dark lens with a lit rim.
    ctx.globalAlpha = 1;
    ctx.fillStyle = c.bg;
    ctx.beginPath();
    ctx.arc(0, 0, it.r, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = c.accent;
    ctx.lineWidth = 3;
    ctx.stroke();
    // Turning segment rings, faster while the lead thinks.
    const speed = motion ? (thinking ? 1.6 : 0.35) : 0;
    ctx.lineWidth = 2;
    for (const [r, n, dir, alpha] of [
      [it.r + 10, 6, 1, 0.7],
      [it.r + 20, 3, -1, 0.45],
      [it.r * 0.62, 4, -1, 0.8],
    ]) {
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = r < it.r ? c.accent2 : c.accent;
      for (let k = 0; k < n; k++) {
        const a0 = dir * t * speed + (k * 2 * Math.PI) / n;
        ctx.beginPath();
        ctx.arc(0, 0, r, a0, a0 + (Math.PI / n) * 1.1);
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 0.95;
    ctx.fillStyle = c.accent;
    ctx.beginPath();
    ctx.arc(0, 0, it.r * 0.22 + beat * 3, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 0.95;
    ctx.fillStyle = c.text;
    ctx.font = `600 13px ${c.mono}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    ctx.fillText(thinking ? "LEAD · THINKING" : "LEAD", 0, it.r + 30);
    ctx.globalAlpha = 1;
  }
}

if (typeof customElements !== "undefined" && !customElements.get("dync-center")) {
  customElements.define("dync-center", DyncCenter);
}
