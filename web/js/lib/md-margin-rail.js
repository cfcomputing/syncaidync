/**
 * Inline margin rail for markdown View: a cubic brace that spans the anchored
 * blocks and springs open a peek card on hover / scroll-near.
 */

import {
  createMarginAnchor,
  disconnectMarginObserver,
  observeMarginAnchors,
  syncMarginAnchors,
} from "./margin-rail-dom.js";
import {
  groupMarginPlacements,
  placeMarginsOnSourceLines,
} from "./margins.js";

/**
 * @typedef {{
 *   onOpen: (entries: object[]) => void,
 *   onAdd: (line: number) => void,
 *   loadPreview: (id: string) => Promise<object|null>,
 * }} MdMarginRailHandlers
 */

/**
 * Paint / refresh the view-mode margin rail inside a markdown stage.
 * @param {HTMLElement} stage relative container (files-md-stage)
 * @param {HTMLElement|null} body .md-body with data-source-line blocks
 * @param {object[]} margins index entries (relocated)
 * @param {MdMarginRailHandlers} handlers
 */
export function paintMdMarginRail(stage, body, margins, handlers) {
  if (!stage) return;
  clearMdMarginRail(stage);
  if (!body) return;

  const blocks = [...body.querySelectorAll("[data-source-line]")]
    .map((el) => ({
      el,
      line: Number(el.getAttribute("data-source-line")),
    }))
    .filter((b) => Number.isFinite(b.line) && b.line >= 1);

  for (const b of blocks) {
    if (b.el.closest(".md-sourced-block")) continue;
    const wrap = document.createElement("div");
    wrap.className = "md-sourced-block";
    wrap.dataset.line = String(b.line);
    b.el.parentNode.insertBefore(wrap, b.el);
    const add = document.createElement("button");
    add.type = "button";
    add.className = "md-margin-add";
    add.title = `Add margin on line ${b.line}`;
    add.setAttribute("data-md-margin-add", String(b.line));
    add.textContent = "+";
    wrap.appendChild(add);
    wrap.appendChild(b.el);
  }

  const blockLines = blocks.map((b) => b.line);
  const placements = placeMarginsOnSourceLines(blockLines, margins);
  const groups = groupMarginPlacements(placements);
  if (!groups.length && !blocks.length) return;

  const layer = document.createElement("div");
  layer.className = "md-margin-layer";
  layer.setAttribute("data-md-margin-layer", "");
  stage.appendChild(layer);

  /** @type {Map<string, object>} */
  const previewCache = new Map();
  stage._mdMarginPreviewCache = previewCache;

  const lineEl = (line) =>
    stage.querySelector(`.md-sourced-block[data-line="${line}"]`) ||
    body.querySelector(`[data-source-line="${line}"]`);

  for (const group of groups) {
    const fromEl = lineEl(group.coverFrom);
    const toEl = lineEl(group.coverTo) || fromEl;
    if (!fromEl || !toEl) continue;

    const anchor = createMarginAnchor(group.entries, {
      onOpen: handlers.onOpen,
      loadPreview: handlers.loadPreview,
      previewCache,
    });
    anchor.dataset.coverFrom = String(group.coverFrom);
    anchor.dataset.coverTo = String(group.coverTo);
    anchor._mdMarginLayout = () => layoutAnchor(stage, anchor, fromEl, toEl);
    layer.appendChild(anchor);
  }

  stage.addEventListener("click", onAddClick);
  stage._mdMarginAddHandler = onAddClick;

  function onAddClick(ev) {
    const btn = ev.target.closest?.("[data-md-margin-add]");
    if (!btn || !stage.contains(btn)) return;
    ev.preventDefault();
    const line = Number(btn.getAttribute("data-md-margin-add"));
    if (!line) return;
    handlers.onAdd?.(line);
  }

  syncMdMarginRail(stage);
  observeMarginAnchors(layer, stage.closest("[data-md-view]") || stage);
}

/** Reposition braces after scroll, resize, or font load. */
export function syncMdMarginRail(stage) {
  if (!stage) return;
  syncMarginAnchors(stage.querySelector("[data-md-margin-layer]"));
}

export function clearMdMarginRail(stage) {
  if (!stage) return;
  const layer = stage.querySelector("[data-md-margin-layer]");
  if (layer) {
    disconnectMarginObserver(layer);
    layer.remove();
  }
  if (stage._mdMarginAddHandler) {
    stage.removeEventListener("click", stage._mdMarginAddHandler);
    stage._mdMarginAddHandler = null;
  }
  for (const wrap of [...stage.querySelectorAll(".md-sourced-block")]) {
    const child = [...wrap.childNodes].find(
      (n) => n.nodeType === 1 && !n.classList?.contains("md-margin-add"),
    );
    if (child) wrap.parentNode?.insertBefore(child, wrap);
    wrap.remove();
  }
  stage._mdMarginPreviewCache = null;
}

function layoutAnchor(stage, anchor, fromEl, toEl) {
  const stageBox = stage.getBoundingClientRect();
  const fromBox = fromEl.getBoundingClientRect();
  const toBox = toEl.getBoundingClientRect();
  const top = fromBox.top - stageBox.top;
  const bottom = toBox.bottom - stageBox.top;
  const height = Math.max(28, bottom - top);
  anchor.style.top = `${top}px`;
  anchor.style.height = `${height}px`;
  anchor.style.setProperty("--md-margin-h", `${height}px`);
}
