/** Hash routing. The command center is home; the board is `#/board`. */

const CHANGE = "dync-route";

export function parse(hash) {
  const raw = String(hash || "").replace(/^#/, "");
  const qIndex = raw.indexOf("?");
  const path = (qIndex >= 0 ? raw.slice(0, qIndex) : raw).replace(/^\/+|\/+$/g, "");
  const query = qIndex >= 0 ? raw.slice(qIndex + 1) : "";
  const solo = /(^|&)solo=1(&|$)/.test(query);
  const parts = path ? path.split("/") : [];

  if (parts[0] === "board" && parts.length === 1) {
    return { name: "board", id: null, tool: null, solo: false };
  }
  if (parts[0] === "journal" && parts.length === 1) {
    return { name: "journal", id: null, tool: null, solo: false };
  }
  if (parts[0] === "pulls" && parts.length === 1) {
    return { name: "pulls", id: null, tool: null, solo: false };
  }
  if (parts[0] === "p" && parts[1]) {
    return { name: "pull", id: parts[1], tool: null, solo: false };
  }
  if (parts[0] === "s" && parts[1]) {
    return {
      name: "session",
      id: parts[1],
      tool: parts[2] || null,
      solo: solo && !!parts[2],
    };
  }
  if (parts[0] === "w" && parts[1]) {
    return { name: "work", id: parts[1], tool: null, solo: false };
  }
  return { name: "center", id: null, tool: null, solo: false };
}

export function format(route) {
  if (!route || route.name === "center") return "#/";
  if (route.name === "board") return "#/board";
  if (route.name === "pulls") return "#/pulls";
  if (route.name === "journal") return "#/journal";
  if (route.name === "pull" && route.id) return `#/p/${route.id}`;
  if (route.name === "work" && route.id) return `#/w/${route.id}`;
  if (route.name === "session" && route.id) {
    let h = `#/s/${route.id}`;
    if (route.tool) {
      h += `/${route.tool}`;
      if (route.solo) h += "?solo=1";
    }
    return h;
  }
  return "#/";
}

export function go(route) {
  const next = format(route);
  if (location.hash !== next) {
    location.hash = next;
  } else {
    emit();
  }
}

/** The main screen you were last on: where Back goes from a session or a work. */
let main = "center";

export function mainScreen() {
  return main === "board" ? { name: "board", label: "Board" } : { name: "center", label: "Center" };
}

export function goBack() {
  go({ name: mainScreen().name });
}

export function current() {
  return parse(location.hash);
}

function emit() {
  const now = current();
  if (now.name === "board" || now.name === "center") main = now.name;
  window.dispatchEvent(new CustomEvent(CHANGE, { detail: now }));
}

export function start() {
  window.addEventListener("hashchange", emit);
  if (!location.hash || location.hash === "#") {
    history.replaceState(null, "", `${location.pathname}${location.search}#/`);
  }
  emit();
}

export { CHANGE as ROUTE_EVENT };
