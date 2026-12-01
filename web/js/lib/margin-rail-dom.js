/**
 * Shared DOM for the margin brace + peek card (View and Source).
 */

import { escapeText } from "./element.js";
import { fromServerHtml } from "./markdown.js";

/**
 * @param {object[]} entries placement entries for one brace
 * @param {{
 *   onOpen?: (entries: object[]) => void,
 *   loadPreview?: (id: string) => Promise<object|null>,
 *   previewCache?: Map<string, object>,
 * }} handlers
 */
export function createMarginAnchor(entries, handlers = {}) {
  const cache = handlers.previewCache || new Map();
  const outdated = entries.some((e) => e.status === "outdated");
  const anchor = document.createElement("div");
  anchor.className = `md-margin-anchor${outdated ? " is-outdated" : ""}`;
  anchor.dataset.ids = entries.map((e) => e.id).join(",");

  const title =
    entries.length === 1
      ? entries[0].title || "Margin"
      : `${entries.length} margins`;
  const grabber = document.createElement("button");
  grabber.type = "button";
  grabber.className = "md-margin-grabber";
  grabber.title = title;
  grabber.setAttribute("aria-label", title);
  grabber.innerHTML = `<span class="md-margin-brace" aria-hidden="true">
      <svg viewBox="0 0 14 100" preserveAspectRatio="none" focusable="false">
        <path d="M12 2
          C 4 2, 4 48, 8 50
          C 4 52, 4 98, 12 98" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>
      </svg>
    </span>
    <span class="md-margin-pip">${entries.length > 1 ? String(entries.length) : "¶"}</span>`;

  const peek = document.createElement("div");
  peek.className = "md-margin-peek";
  peek.setAttribute("data-md-margin-peek", "");
  peek.innerHTML = renderPeekShell(entries);

  grabber.addEventListener("click", (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    handlers.onOpen?.(entries);
  });
  peek.addEventListener("click", (ev) => {
    const openId = ev.target
      .closest?.("[data-md-margin-open]")
      ?.getAttribute("data-md-margin-open");
    if (!openId) return;
    ev.preventDefault();
    const entry = entries.find((e) => e.id === openId) || entries[0];
    handlers.onOpen?.([entry]);
  });

  const ensurePreview = () => {
    for (const e of entries) {
      if (cache.has(e.id) || cache.get(`loading:${e.id}`)) continue;
      cache.set(`loading:${e.id}`, true);
      Promise.resolve(handlers.loadPreview?.(e.id))
        .then((full) => {
          cache.delete(`loading:${e.id}`);
          if (!full) return;
          cache.set(e.id, full);
          paintPeekBody(peek, entries, cache);
        })
        .catch(() => {
          cache.delete(`loading:${e.id}`);
        });
    }
  };

  anchor.addEventListener("pointerenter", () => {
    anchor.classList.add("is-hot");
    ensurePreview();
  });
  anchor.addEventListener("pointerleave", () => {
    anchor.classList.remove("is-hot");
  });
  anchor.addEventListener("focusin", () => {
    anchor.classList.add("is-hot");
    ensurePreview();
  });
  anchor.addEventListener("focusout", (ev) => {
    if (!anchor.contains(ev.relatedTarget)) anchor.classList.remove("is-hot");
  });

  anchor.appendChild(grabber);
  anchor.appendChild(peek);
  anchor._mdMarginEnsure = ensurePreview;
  return anchor;
}

/** @param {HTMLElement} layer @param {Element} root */
export function observeMarginAnchors(layer, root) {
  if (layer._mdMarginIo) layer._mdMarginIo.disconnect();
  const io = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const anchor = entry.target;
        const near = entry.isIntersecting && entry.intersectionRatio >= 0.35;
        anchor.classList.toggle("is-near", near);
        if (near) anchor._mdMarginEnsure?.();
      }
    },
    {
      root,
      threshold: [0, 0.35, 0.6],
      rootMargin: "-28% 0px -28% 0px",
    },
  );
  for (const anchor of layer.querySelectorAll(".md-margin-anchor")) {
    io.observe(anchor);
  }
  layer._mdMarginIo = io;
  return io;
}

export function syncMarginAnchors(layer) {
  if (!layer) return;
  for (const anchor of layer.querySelectorAll(".md-margin-anchor")) {
    anchor._mdMarginLayout?.();
  }
}

export function disconnectMarginObserver(layer) {
  if (!layer?._mdMarginIo) return;
  layer._mdMarginIo.disconnect();
  layer._mdMarginIo = null;
}

function renderPeekShell(entries) {
  const cards = entries
    .map((e) => {
      const lines =
        e.start === e.end ? `line ${e.start}` : `lines ${e.start}–${e.end}`;
      return `<article class="md-margin-card" data-md-margin-open="${escapeText(e.id)}">
        <header>
          <strong>${escapeText(e.title || "Margin")}</strong>
          <span class="muted">${escapeText(lines)}</span>
        </header>
        <div class="md-margin-card-body" data-peek-body="${escapeText(e.id)}">
          <p class="muted sm">Hover to load…</p>
        </div>
      </article>`;
    })
    .join("");
  return `<div class="md-margin-peek-inner">${cards}</div>`;
}

function paintPeekBody(peek, entries, cache) {
  for (const e of entries) {
    const slot = [...peek.querySelectorAll("[data-peek-body]")].find(
      (el) => el.getAttribute("data-peek-body") === e.id,
    );
    if (!slot) continue;
    const full = cache.get(e.id);
    if (!full) continue;
    const markup = fromServerHtml(full.body_html || "");
    slot.innerHTML = `<div class="md-body md-body-compact md-margin-snippet">${markup.value}</div>`;
  }
}
