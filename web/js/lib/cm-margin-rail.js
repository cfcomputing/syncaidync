/**
 * Same brace + peek rail as markdown View, laid out on CodeMirror line blocks.
 */

import {
  createMarginAnchor,
  disconnectMarginObserver,
  observeMarginAnchors,
  syncMarginAnchors,
} from "./margin-rail-dom.js";
import { groupMarginPlacements } from "./margins.js";

/**
 * @typedef {{
 *   onOpen: (entries: object[]) => void,
 *   loadPreview: (id: string) => Promise<object|null>,
 * }} CmMarginRailHandlers
 */

/**
 * @param {import("/vendor/codemirror/codemirror.js").EditorView} view
 * @param {object[]} margins
 * @param {CmMarginRailHandlers} handlers
 */
export function paintCmMarginRail(view, margins, handlers) {
  if (!view) return;
  const scroller = view.scrollDOM;
  scroller.classList.add("cm-has-margin-rail");
  clearCmMarginRail(view);

  const doc = view.state.doc;
  const placements = (margins || [])
    .map((m) => {
      const start = clampLine(doc, Number(m.start) || 1);
      const end = Math.max(start, clampLine(doc, Number(m.end) || start));
      return {
        id: m.id,
        title: m.title || "",
        start,
        end,
        status: m.status || "ok",
        quote: m.quote || "",
        coverFrom: start,
        coverTo: end,
      };
    })
    .filter((p) => p.id);
  const groups = groupMarginPlacements(placements);
  if (!groups.length) return;

  const layer = document.createElement("div");
  layer.className = "md-margin-layer cm-margin-layer";
  layer.setAttribute("data-cm-margin-layer", "");
  scroller.appendChild(layer);

  /** @type {Map<string, object>} */
  const previewCache = new Map();
  scroller._cmMarginPreviewCache = previewCache;

  for (const group of groups) {
    const anchor = createMarginAnchor(group.entries, {
      onOpen: handlers.onOpen,
      loadPreview: handlers.loadPreview,
      previewCache,
    });
    anchor.dataset.coverFrom = String(group.coverFrom);
    anchor.dataset.coverTo = String(group.coverTo);
    anchor._mdMarginLayout = () => layoutCmAnchor(view, layer, anchor, group);
    layer.appendChild(anchor);
  }

  syncCmMarginRail(view);
  observeMarginAnchors(layer, scroller);
}

/** @param {import("/vendor/codemirror/codemirror.js").EditorView} view */
export function syncCmMarginRail(view) {
  if (!view) return;
  const layer = view.scrollDOM.querySelector("[data-cm-margin-layer]");
  if (!layer) return;
  layer.style.height = `${view.contentHeight}px`;
  syncMarginAnchors(layer);
}

/** @param {import("/vendor/codemirror/codemirror.js").EditorView} view */
export function clearCmMarginRail(view) {
  if (!view) return;
  const scroller = view.scrollDOM;
  const layer = scroller.querySelector("[data-cm-margin-layer]");
  if (layer) {
    disconnectMarginObserver(layer);
    layer.remove();
  }
  scroller._cmMarginPreviewCache = null;
  scroller.classList.remove("cm-has-margin-rail");
}

/**
 * @param {import("/vendor/codemirror/codemirror.js").EditorView} view
 * @param {HTMLElement} layer
 * @param {HTMLElement} anchor
 * @param {{ coverFrom: number, coverTo: number }} group
 */
function layoutCmAnchor(view, layer, anchor, group) {
  const doc = view.state.doc;
  const fromLine = clampLine(doc, group.coverFrom);
  const toLine = clampLine(doc, group.coverTo);
  const from = view.lineBlockAt(doc.line(fromLine).from);
  const to = view.lineBlockAt(doc.line(toLine).from);
  const height = Math.max(28, to.bottom - from.top);
  layer.style.height = `${view.contentHeight}px`;
  anchor.style.top = `${from.top}px`;
  anchor.style.height = `${height}px`;
  anchor.style.setProperty("--md-margin-h", `${height}px`);
}

function clampLine(doc, line) {
  return Math.max(1, Math.min(doc.lines, Math.floor(line) || 1));
}
