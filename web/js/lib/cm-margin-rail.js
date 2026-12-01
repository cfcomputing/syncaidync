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
  clearCmMarginRail(view);
  // The layer lives on the editor (not the scroller) so it stays pinned to the
  // right edge while the text scrolls sideways; anchors follow vertical scroll.
  const host = view.dom;
  host.classList.add("cm-has-margin-rail");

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
  host.appendChild(layer);

  /** @type {Map<string, object>} */
  const previewCache = new Map();
  host._cmMarginPreviewCache = previewCache;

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

  const onScroll = () => syncCmMarginRail(view);
  view.scrollDOM.addEventListener("scroll", onScroll, { passive: true });
  host._cmMarginScroll = onScroll;

  syncCmMarginRail(view);
  observeMarginAnchors(layer, host);
}

/** @param {import("/vendor/codemirror/codemirror.js").EditorView} view */
export function syncCmMarginRail(view) {
  if (!view) return;
  const layer = view.dom.querySelector(":scope > [data-cm-margin-layer]");
  if (!layer) return;
  syncMarginAnchors(layer);
}

/** @param {import("/vendor/codemirror/codemirror.js").EditorView} view */
export function clearCmMarginRail(view) {
  if (!view) return;
  const host = view.dom;
  const layer = host.querySelector(":scope > [data-cm-margin-layer]");
  if (layer) {
    disconnectMarginObserver(layer);
    layer.remove();
  }
  if (host._cmMarginScroll) {
    view.scrollDOM.removeEventListener("scroll", host._cmMarginScroll);
    host._cmMarginScroll = null;
  }
  host._cmMarginPreviewCache = null;
  host.classList.remove("cm-has-margin-rail");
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
  // Block tops are relative to the document; shift by where it sits now.
  const offset = view.documentTop - view.dom.getBoundingClientRect().top;
  anchor.style.top = `${from.top + offset}px`;
  anchor.style.height = `${height}px`;
  anchor.style.setProperty("--md-margin-h", `${height}px`);
}

function clampLine(doc, line) {
  return Math.max(1, Math.min(doc.lines, Math.floor(line) || 1));
}
