import { DyncElement, escapeText } from "../lib/element.js";
import { api, ApiError } from "../lib/api.js";
import { store } from "../lib/store.js";
import { editFromField } from "../lib/work.js";
import { showToast } from "../lib/toast.js";

const KINDS = ["fix", "audit", "docs", "review", "other"];

/**
 * Edit one node of a drafted work. Each field saves by itself when you leave it, and only that
 * field is sent, so a change the lead makes at the same time is not undone. `settled()` waits for
 * saves on their way, for Start.
 */
export class DyncNodeEditor extends DyncElement {
  #work = null;
  #nodeId = "";
  #saving = Promise.resolve(true);
  /** The store moved on while a field had focus; repaint once it is left. */
  #stale = false;

  mount() {
    this.classList.add("node-editor");
    this.on(this, "change", (ev) => this.#save(ev.target));
    this.on(this, "focusout", (ev) => {
      if (!this.#stale || this.contains(ev.relatedTarget)) return;
      // After the change event of the same field, and after what it saves.
      queueMicrotask(async () => {
        await this.settled();
        if (this.#stale && !this.contains(document.activeElement)) this.#paint();
      });
    });
    this.#paint();
  }

  /** Show a node. A repaint of the same node waits while you are typing in it. */
  show(work, nodeId) {
    const same = nodeId === this.#nodeId && work?.id === this.#work?.id;
    this.#work = work;
    this.#nodeId = nodeId || "";
    if (same && this.contains(document.activeElement)) {
      this.#stale = true;
      return;
    }
    this.#paint();
  }

  /** Resolves when nothing is being saved: true when the last save went through. */
  async settled() {
    let last;
    let ok;
    do {
      last = this.#saving;
      ok = await last;
    } while (last !== this.#saving);
    return ok;
  }

  #save(field) {
    const name = field?.name;
    if (!name || !this.#work) return;
    const checked = [...this.querySelectorAll('[name="depends_on"]:checked')].map((el) => el.value);
    const edit = editFromField(name, field.value, checked);
    if (!edit) return;
    const path = `/works/${encodeURIComponent(this.#work.id)}/nodes/${encodeURIComponent(this.#nodeId)}`;
    const at = this.#nodeId;
    this.#saving = this.#saving.then(async () => {
      try {
        await api.patch(path, edit);
        return true;
      } catch (e) {
        showToast(e instanceof ApiError ? e.message : "Could not save the change");
        // Put back what is saved, unless you moved on to another node.
        if (this.#nodeId === at) {
          if (this.contains(document.activeElement)) this.#stale = true;
          else this.#paint();
        }
        return false;
      }
    });
  }

  #paint() {
    this.#stale = false;
    const w = this.#work;
    const n = (w?.nodes || []).find((x) => x.id === this.#nodeId);
    if (!n) {
      this.innerHTML = `<p class="muted sm">Pick a node on the graph to change it.</p>`;
      return;
    }
    const agents = (store.meta?.agents || []).filter((a) => a.installed && a.id !== "shell");
    const option = (value, label, on) =>
      `<option value="${escapeText(value)}"${on ? " selected" : ""}>${escapeText(label)}</option>`;
    const others = (w.nodes || []).filter((d) => d.id !== n.id);
    const lines = (n.goal?.criteria || []).map((c) => c.text).join("\n");
    // The brief is shown only when it says something the goal does not.
    const brief = n.brief && n.brief !== n.goal?.text ? n.brief : "";
    this.innerHTML = `
      <label><span>Title</span><input name="title" maxlength="80" autocomplete="off" value="${escapeText(n.title || "")}" /></label>
      <div class="work-draft-pair">
        <label><span>Kind</span><select name="kind">${KINDS.map((k) => option(k, k, k === n.kind)).join("")}</select></label>
        <label><span>Fit</span><select name="agent">${agents.map((a) => option(a.id, a.label || a.id, a.id === n.fit?.agent)).join("")}</select></label>
      </div>
      <label><span>Goal</span><textarea name="goal" rows="3" maxlength="500" placeholder="What this node should do">${escapeText(n.goal?.text || "")}</textarea></label>
      ${brief ? `<label><span>Brief <small class="muted">what its agent is told; a new goal replaces it</small></span><textarea name="brief" rows="4" maxlength="500">${escapeText(brief)}</textarea></label>` : ""}
      <label><span>Done when <small class="muted">one per line</small></span><textarea name="done_when" rows="4" placeholder="What must be true when it is done">${escapeText(lines)}</textarea></label>
      <fieldset class="work-draft-deps">
        <legend>Depends on</legend>
        ${
          others
            .map(
              (d) =>
                `<label class="work-dep"><input type="checkbox" name="depends_on" value="${escapeText(d.id)}"${(n.depends_on || []).includes(d.id) ? " checked" : ""} /> ${escapeText(d.title || d.id)}</label>`,
            )
            .join("") || `<span class="muted sm">No other nodes</span>`
        }
        <small class="muted">${w.workspace?.kind === "folder" ? "This work runs in one folder, so its nodes take turns." : "With none ticked it starts right away."}</small>
      </fieldset>`;
  }
}

if (typeof customElements !== "undefined" && !customElements.get("dync-node-editor")) {
  customElements.define("dync-node-editor", DyncNodeEditor);
}
