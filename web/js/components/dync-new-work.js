import { DyncElement, html, escapeText } from "../lib/element.js";
import { api, ApiError } from "../lib/api.js";
import { store } from "../lib/store.js";
import * as prefs from "../lib/prefs.js";
import { openDialog, setBusy } from "../lib/dialog.js";
import { criteriaFromLines, layoutDraftGraph, validateDraftNodes } from "../lib/work.js";
import { showToast } from "../lib/toast.js";

const KINDS = ["fix", "audit", "docs", "review", "other"];

const WORK_DEFAULTS = {
  agent: "",
  workspace_kind: "scratch",
  folder: "",
  repo: "",
  base: "",
  autonomy: true,
};

export class DyncNewWork extends DyncElement {
  #dialog = null;
  #nodes = [];
  #title = "";
  #repos = [];
  #folderParent = null;
  #folderLoad = 0;
  #comboIndex = -1;
  #selectedId = null;
  #branchesFor = "";

  mount() {
    this.render(
      html`<dialog class="new-session-dialog new-work-dialog">
        <form method="dialog" class="dialog-body" data-form>
          <h2>New work</h2>
          <p class="hint">Describe one task. SyncAiDync drafts a graph of nodes, each with a goal and a fit; you edit it, then start.</p>

          <label>
            <span>Task</span>
            <textarea name="prompt" rows="3" required placeholder="What should happen?"></textarea>
          </label>

          <fieldset>
            <legend>Where to run</legend>
            <div class="choice-row" role="radiogroup" aria-label="Workspace kind">
              <button type="button" class="choice" data-kind="worktree">New worktree</button>
              <button type="button" class="choice" data-kind="folder">Existing folder</button>
              <button type="button" class="choice on" data-kind="scratch">Scratch folder</button>
            </div>
          </fieldset>

          <div data-worktree-fields hidden>
            <label class="combo">
              <span>Repository</span>
              <input name="repo" autocomplete="off" spellcheck="false" placeholder="Filter or paste a path" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="dync-work-repo-list" />
              <ul id="dync-work-repo-list" class="combo-list" role="listbox" hidden></ul>
            </label>
          </div>

          <div data-folder-fields hidden class="folder-fields">
            <label>
              <span data-folder-label>Folder</span>
              <div class="folder-path-row">
                <button type="button" class="ghost sm" data-folder-up title="Up one level" aria-label="Up one level">↑</button>
                <input name="folder" placeholder="Pick below or type a path" autocomplete="off" spellcheck="false" />
                <button type="button" class="ghost sm" data-folder-go>Go</button>
              </div>
            </label>
            <div class="folder-picker" data-folder-picker>
              <div class="folder-picker-list" role="listbox" aria-label="Folders" data-folder-list></div>
              <p class="muted sm" data-folder-status></p>
            </div>
          </div>

          <div data-worktree-fields hidden>
            <label>
              <span>Base branch</span>
              <input name="base" list="dync-work-base-branches" autocomplete="off" placeholder="main" />
              <datalist id="dync-work-base-branches"></datalist>
            </label>
          </div>

          <label>
            <span>Planner agent</span>
            <select name="agent" data-agent></select>
            <small class="muted">Drafts the graph once. Each node then runs on its own fit.</small>
          </label>

          <label class="check">
            <input type="checkbox" name="autonomy" />
            <span>Run without approval prompts — agents will run commands and edit files without asking.</span>
          </label>

          <div class="work-draft-bar">
            <button type="button" class="secondary" data-draft>Draft graph</button>
            <span class="muted sm" data-draft-status></span>
          </div>

          <div data-graph class="work-draft-panel" hidden>
            <label>
              <span>Title</span>
              <input name="title" autocomplete="off" maxlength="120" />
            </label>
            <div class="work-draft-layout">
              <div class="work-draft-graph">
                <div class="work-draft-canvas-wrap">
                  <div class="work-draft-canvas" data-canvas></div>
                </div>
                <button type="button" class="ghost sm work-draft-add" data-add-node>+ Add node</button>
              </div>
              <aside class="work-draft-inspector" data-inspector>
                <p class="muted sm">Select a node on the graph to edit it.</p>
              </aside>
            </div>
            <p class="error" data-graph-error hidden></p>
            <p class="muted sm" data-folder-parallel-hint hidden>
              Nodes work in this folder itself, on whatever is checked out, one at a time. Use New worktree to run them side by side on their own branches.
            </p>
          </div>

          <p class="error" data-error hidden></p>

          <div class="dialog-actions">
            <button type="submit" value="cancel" class="ghost">Cancel</button>
            <button type="submit" value="ok" class="primary" data-start disabled>Start</button>
          </div>
        </form>
      </dialog>`,
    );

    this.#dialog = this.querySelector("dialog");
    const form = this.querySelector("[data-form]");

    this.on(form, "click", (ev) => {
      const kindBtn = ev.target.closest("[data-kind]");
      if (kindBtn) {
        this.#setKind(kindBtn.dataset.kind);
        return;
      }
      if (ev.target.closest("[data-draft]")) {
        ev.preventDefault();
        this.#draft();
        return;
      }
      if (ev.target.closest("[data-folder-up]")) {
        this.#folderUp();
        return;
      }
      if (ev.target.closest("[data-folder-go]")) {
        this.#browseFolder(form.folder.value.trim());
        return;
      }
      const folder = ev.target.closest("[data-folder-path]");
      if (folder) {
        this.#enterFolder(folder.getAttribute("data-folder-path"));
        return;
      }
      const opt = ev.target.closest("[data-repo-path]");
      if (opt) {
        this.#pickRepo(opt.getAttribute("data-repo-path"));
        return;
      }
      const card = ev.target.closest("[data-graph-node]");
      if (card) {
        this.#selectNode(card.getAttribute("data-graph-node"));
        return;
      }
      if (ev.target.closest("[data-remove-node]")) {
        const id = ev.target.closest("[data-remove-node]").dataset.removeNode;
        this.#nodes = this.#nodes
          .filter((n) => n.id !== id)
          .map((n) => ({ ...n, depends_on: (n.depends_on || []).filter((d) => d !== id) }));
        if (this.#selectedId === id) this.#selectedId = this.#nodes[0]?.id || null;
        this.#paintGraph();
        return;
      }
      if (ev.target.closest("[data-add-node]")) {
        this.#addNode();
      }
    });

    this.on(form.repo, "input", () => this.#filterRepos());
    this.on(form.repo, "keydown", (ev) => this.#repoKey(ev));
    this.on(form.repo, "blur", () => {
      setTimeout(() => this.#hideRepoList(), 150);
    });
    this.on(form.folder, "keydown", (ev) => {
      if (ev.key === "Enter") {
        ev.preventDefault();
        this.#browseFolder(form.folder.value.trim());
      }
    });

    // Inspector edits update the node and redraw the canvas only, so focus stays in the field.
    const onEdit = (ev) => {
      const insp = ev.target.closest("[data-inspector]");
      if (!insp || !this.#selectedId) return;
      const node = this.#nodes.find((n) => n.id === this.#selectedId);
      if (!node) return;
      const v = ev.target.value;
      switch (ev.target.name) {
        case "node_title":
          node.title = v;
          break;
        case "node_kind":
          node.kind = v;
          break;
        case "node_agent":
          node.fit = { ...node.fit, agent: v };
          break;
        case "node_goal":
          node.goal = { ...node.goal, text: v };
          break;
        case "node_criteria":
          node.goal = { ...node.goal, ...criteriaFromLines(v, node.goal) };
          break;
        case "node_brief":
          node.brief = v;
          break;
        case "node_dep":
          node.depends_on = [...insp.querySelectorAll('[name="node_dep"]:checked')].map(
            (el) => el.value,
          );
          break;
        default:
          return;
      }
      this.#paintCanvas();
      this.#syncStart();
    };
    this.on(form, "input", onEdit);
    this.on(form, "change", onEdit);

    this.on(form, "submit", (ev) => {
      const submitter = ev.submitter;
      if (submitter?.value === "ok") {
        ev.preventDefault();
        this.#start();
      }
    });

    openDialog(this.#dialog, { closeOnBackdrop: false });
    this.#fillAgents();
    this.#hydrate();
    this.#loadRepos();
  }

  #saved() {
    return { ...WORK_DEFAULTS, ...(prefs.get("new-work", {}) || {}) };
  }

  #hydrate() {
    const s = this.#saved();
    const form = this.querySelector("[data-form]");
    form.folder.value = s.folder || "";
    form.repo.value = s.repo || "";
    form.base.value = s.base || "";
    form.autonomy.checked = !!s.autonomy;
    const kind =
      s.workspace_kind === "folder" || s.workspace_kind === "worktree"
        ? s.workspace_kind
        : "scratch";
    this.#setKind(kind);
    if (s.agent && [...form.agent.options].some((o) => o.value === s.agent)) {
      form.agent.value = s.agent;
    }
  }

  #persistPrefs() {
    const form = this.querySelector("[data-form]");
    prefs.set("new-work", {
      agent: form.agent.value || "",
      workspace_kind: this.#kind(),
      folder: form.folder.value.trim(),
      repo: form.repo.value.trim(),
      base: form.base.value.trim(),
      autonomy: !!form.autonomy.checked,
    });
  }

  async #loadRepos() {
    try {
      const data = await api.get("/repos");
      this.#repos = data?.repos || [];
    } catch {
      this.#repos = [];
    }
  }

  #fillAgents() {
    const sel = this.querySelector("[data-agent]");
    const agents = (store.meta?.agents || []).filter((a) => a.installed && a.id !== "shell");
    sel.innerHTML = agents
      .map((a) => `<option value="${escapeText(a.id)}">${escapeText(a.label || a.id)}</option>`)
      .join("");
    if (!agents.length) {
      sel.innerHTML = `<option value="">No agent installed</option>`;
    }
  }

  #kind() {
    return this.querySelector("[data-kind].on")?.dataset.kind || "scratch";
  }

  #setKind(kind) {
    for (const btn of this.querySelectorAll("[data-kind]")) {
      btn.classList.toggle("on", btn.dataset.kind === kind);
    }
    const folderFields = this.querySelector("[data-folder-fields]");
    if (folderFields) folderFields.hidden = kind !== "folder" && kind !== "worktree";
    for (const el of this.querySelectorAll("[data-worktree-fields]")) {
      el.hidden = kind !== "worktree";
    }
    const label = this.querySelector("[data-folder-label]");
    if (label) label.textContent = kind === "worktree" ? "Browse for a repository" : "Folder";
    const form = this.querySelector("[data-form]");
    const hint = this.querySelector("[data-folder-parallel-hint]");
    if (hint) hint.hidden = kind !== "folder";
    if (kind === "folder") {
      this.#browseFolder(form?.folder?.value?.trim() || "");
    } else if (kind === "worktree") {
      this.#browseFolder(form?.repo?.value?.trim() || form?.folder?.value?.trim() || "");
    }
  }

  #workspace() {
    const form = this.querySelector("[data-form]");
    const kind = this.#kind();
    if (kind === "worktree") {
      return {
        kind: "worktree",
        repo: form.repo.value.trim() || form.folder.value.trim(),
        base: form.base.value.trim() || null,
      };
    }
    if (kind === "folder") {
      return { kind: "folder", path: form.folder.value.trim() };
    }
    return { kind: "scratch" };
  }

  #workspaceForDraft() {
    const ws = this.#workspace();
    if (ws.kind === "worktree") {
      return {
        kind: "worktree",
        repo: ws.repo,
        base: ws.base || "HEAD",
        branch: "dync/draft",
      };
    }
    return ws;
  }

  #filterRepos() {
    const form = this.querySelector("[data-form]");
    const q = (form.repo.value || "").trim().toLowerCase();
    const list = this.querySelector("#dync-work-repo-list");
    const matches = this.#repos
      .filter((r) => !q || r.name.toLowerCase().includes(q) || r.path.toLowerCase().includes(q))
      .slice(0, 40);
    list.innerHTML = "";
    this.#comboIndex = -1;
    if (!matches.length || this.#kind() !== "worktree") {
      this.#hideRepoList();
      return;
    }
    for (const r of matches) {
      const li = document.createElement("li");
      li.role = "option";
      li.dataset.repoPath = r.path;
      li.innerHTML = `<strong></strong><span></span>`;
      li.querySelector("strong").textContent = r.name;
      li.querySelector("span").textContent = r.path;
      list.appendChild(li);
    }
    list.hidden = false;
    form.repo.setAttribute("aria-expanded", "true");
  }

  #hideRepoList() {
    const list = this.querySelector("#dync-work-repo-list");
    const form = this.querySelector("[data-form]");
    if (list) list.hidden = true;
    form?.repo?.setAttribute("aria-expanded", "false");
    this.#comboIndex = -1;
  }

  #repoKey(ev) {
    const list = this.querySelector("#dync-work-repo-list");
    if (list.hidden) return;
    const items = [...list.querySelectorAll("[data-repo-path]")];
    if (ev.key === "ArrowDown") {
      ev.preventDefault();
      this.#comboIndex = Math.min(this.#comboIndex + 1, items.length - 1);
      items.forEach((el, i) => el.classList.toggle("on", i === this.#comboIndex));
    } else if (ev.key === "ArrowUp") {
      ev.preventDefault();
      this.#comboIndex = Math.max(this.#comboIndex - 1, 0);
      items.forEach((el, i) => el.classList.toggle("on", i === this.#comboIndex));
    } else if (ev.key === "Enter" && this.#comboIndex >= 0 && items[this.#comboIndex]) {
      ev.preventDefault();
      this.#pickRepo(items[this.#comboIndex].getAttribute("data-repo-path"));
    } else if (ev.key === "Escape") {
      this.#hideRepoList();
    }
  }

  async #pickRepo(path) {
    const form = this.querySelector("[data-form]");
    form.repo.value = path;
    this.#hideRepoList();
    await this.#browseFolder(path);
    await this.#loadBranches(path);
  }

  async #browseFolder(path) {
    const list = this.querySelector("[data-folder-list]");
    const status = this.querySelector("[data-folder-status]");
    const up = this.querySelector("[data-folder-up]");
    const form = this.querySelector("[data-form]");
    if (!list) return;
    const seq = ++this.#folderLoad;
    list.innerHTML = "";
    if (status) status.textContent = "Loading…";
    try {
      const q = path ? `?path=${encodeURIComponent(path)}` : "";
      const data = await api.get(`/folders${q}`);
      if (seq !== this.#folderLoad) return;
      this.#folderParent = data.parent ?? null;
      if (data.path) form.folder.value = data.path;
      for (const entry of data.entries || []) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "folder-row";
        btn.role = "option";
        btn.dataset.folderPath = entry.path;
        btn.innerHTML = `<span class="folder-twist" aria-hidden="true">▸</span><span class="folder-name"></span>`;
        btn.querySelector(".folder-name").textContent = entry.name;
        list.appendChild(btn);
      }
      if (this.#kind() === "worktree") {
        await this.#useBrowsedRepo(data.path || "", seq, status);
      } else if (status) {
        if (!(data.entries || []).length) {
          status.textContent = data.path
            ? "No subfolders here. Start uses this folder."
            : "No folder roots found.";
        } else if (data.truncated) {
          status.textContent = "Showing the first 400 folders.";
        } else if (!data.path) {
          status.textContent = "Pick a root, then browse. Start uses the path above.";
        } else {
          status.textContent = "Click a folder to open it. Start uses the path above.";
        }
      }
      if (up) up.disabled = !data.path && this.#folderParent == null;
    } catch (err) {
      if (seq !== this.#folderLoad) return;
      list.innerHTML = "";
      this.#folderParent = null;
      if (up) up.disabled = false;
      if (status) {
        status.textContent =
          err instanceof ApiError
            ? `${err.message} You can still Start with the typed path.`
            : "Could not list folders.";
      }
    }
  }

  async #useBrowsedRepo(path, seq, status) {
    const form = this.querySelector("[data-form]");
    const isRepo = path ? await this.#loadBranches(path) : false;
    if (seq !== this.#folderLoad || !status) return;
    if (isRepo) {
      form.repo.value = path;
      status.textContent = "Git repository. Each node gets its own worktree.";
    } else {
      status.textContent = path
        ? "Not a git repository. Open the folder that holds one."
        : "Pick a root, then open a git repository.";
    }
  }

  async #loadBranches(path) {
    const form = this.querySelector("[data-form]");
    const list = this.querySelector("#dync-work-base-branches");
    if (!path || !list) return false;
    try {
      const data = await api.get(`/repos/branches?path=${encodeURIComponent(path)}`);
      const branches = data?.branches || [];
      list.innerHTML = branches
        .map((b) => `<option value="${escapeText(b)}"></option>`)
        .join("");
      if (!form.base.value && data?.default) form.base.value = data.default;
      this.#branchesFor = path;
      return branches.length > 0 || !!data?.default;
    } catch {
      return false;
    }
  }

  #enterFolder(path) {
    const form = this.querySelector("[data-form]");
    if (form) form.folder.value = path;
    this.#browseFolder(path);
  }

  #folderUp() {
    const form = this.querySelector("[data-form]");
    if (this.#folderParent) {
      form.folder.value = this.#folderParent;
      this.#browseFolder(this.#folderParent);
      return;
    }
    form.folder.value = "";
    this.#browseFolder("");
  }

  #setError(msg) {
    const el = this.querySelector("[data-error]");
    if (!el) return;
    el.hidden = !msg;
    el.textContent = msg || "";
  }

  async #draft() {
    const form = this.querySelector("[data-form]");
    const status = this.querySelector("[data-draft-status]");
    this.#setError("");
    const prompt = form.prompt.value.trim();
    if (!prompt) {
      this.#setError("Write the task prompt first.");
      return;
    }
    const agent = form.agent.value;
    if (!agent) {
      this.#setError("Install an agent CLI first.");
      return;
    }
    const ws = this.#workspace();
    if (ws.kind === "worktree" && !ws.repo) {
      this.#setError("Pick a repository for the worktree.");
      return;
    }
    if (ws.kind === "folder" && !ws.path) {
      this.#setError("Pick a folder first.");
      return;
    }
    setBusy(this.#dialog, true);
    status.textContent = "Drafting… this can take a minute.";
    try {
      const draft = await api.post("/works/draft", {
        agent,
        model: null,
        prompt,
        workspace: this.#workspaceForDraft(),
      });
      this.#title = draft.title || prompt.slice(0, 80);
      this.#nodes = (draft.nodes || []).map((n) => ({
        ...n,
        fit: n.fit || { agent, model: null },
        goal: n.goal || {
          text: n.title,
          criteria: [{ id: "k1", text: n.title }],
          checks: [],
          limits: { rounds: 3, cost_usd: null, minutes: null },
          baseline_on: true,
          reviewer: { on: false, agent: null, model: null },
        },
      }));
      if (!this.#nodes.length) {
        this.#setError("The draft came back empty. Try again, or simplify the task.");
        status.textContent = "";
        return;
      }
      form.title.value = this.#title;
      this.querySelector("[data-graph]").hidden = false;
      this.#selectedId = this.#nodes[0].id;
      this.#paintGraph();
      status.textContent = `${this.#nodes.length} node${this.#nodes.length === 1 ? "" : "s"}`;
    } catch (e) {
      status.textContent = "";
      const msg =
        e instanceof ApiError
          ? e.message
          : "Draft failed. Check the planner agent is signed in and try again.";
      this.#setError(msg);
    } finally {
      setBusy(this.#dialog, false);
      this.#syncStart();
    }
  }

  #selectNode(id) {
    this.#selectedId = id;
    this.#paintGraph();
  }

  #addNode() {
    const used = new Set(this.#nodes.map((n) => n.id));
    let i = 1;
    while (used.has(`n${i}`)) i += 1;
    const id = `n${i}`;
    const agent = this.querySelector("[data-agent]")?.value || "claude";
    this.#nodes.push({
      id,
      title: "New node",
      kind: "fix",
      brief: "",
      depends_on: [],
      fit: { agent, model: null },
      goal: {
        text: "",
        criteria: [{ id: "k1", text: "Describe what must be true" }],
        checks: [],
        limits: { rounds: 3, cost_usd: null, minutes: null },
        baseline_on: true,
        reviewer: { on: false, agent: null, model: null },
      },
      session: null,
      status: "waiting",
      frozen: null,
      gate: null,
    });
    this.#selectedId = id;
    this.#paintGraph();
    this.querySelector('[name="node_title"]')?.select();
  }

  #paintGraph() {
    this.#paintCanvas();
    this.#paintInspector();
    this.#syncStart();
  }

  #paintCanvas() {
    const canvas = this.querySelector("[data-canvas]");
    if (!canvas) return;
    const layout = layoutDraftGraph(this.#nodes);
    const lines = layout.edges
      .map((e) => {
        const a = layout.positions[e.from];
        const b = layout.positions[e.to];
        if (!a || !b) return "";
        const x1 = a.x + layout.nodeW / 2;
        const y1 = a.y + layout.nodeH;
        const x2 = b.x + layout.nodeW / 2;
        const y2 = b.y;
        const mid = (y1 + y2) / 2;
        return `<g class="wg-edge" data-from="draft"><path d="M ${x1} ${y1} C ${x1} ${mid}, ${x2} ${mid}, ${x2} ${y2 - 4}" /><circle cx="${x2}" cy="${y2 - 3}" r="3" /></g>`;
      })
      .join("");
    const cards = this.#nodes
      .map((n) => {
        const p = layout.positions[n.id] || { x: 0, y: 0 };
        const on = n.id === this.#selectedId ? " is-selected" : "";
        const crit = (n.goal?.criteria || []).length;
        return `<button type="button" class="ghost wg-node${on}" data-status="draft" data-graph-node="${escapeText(n.id)}" style="left:${p.x}px;top:${p.y}px;width:${layout.nodeW}px;height:${layout.nodeH}px">
          <span class="wg-node-top">
            <span class="work-kind" data-kind="${escapeText(n.kind || "other")}">${escapeText(n.kind || "other")}</span>
            <span class="wg-node-fit">${escapeText(n.fit?.agent || "")}</span>
          </span>
          <span class="wg-node-title">${escapeText(n.title || n.id)}</span>
          <span class="wg-node-foot">${crit} criteri${crit === 1 ? "on" : "a"}</span>
        </button>`;
      })
      .join("");
    canvas.style.width = `${layout.width}px`;
    canvas.style.height = `${layout.height}px`;
    canvas.innerHTML = `<svg class="wg-svg" width="${layout.width}" height="${layout.height}" aria-hidden="true">${lines}</svg>${cards}`;
  }

  #paintInspector() {
    const inspector = this.querySelector("[data-inspector]");
    if (!inspector) return;
    const node = this.#nodes.find((n) => n.id === this.#selectedId);
    if (!node) {
      inspector.innerHTML = `<p class="muted sm">Pick a node on the graph to edit it.</p>`;
      return;
    }
    const agents = (store.meta?.agents || []).filter((a) => a.installed && a.id !== "shell");
    const kindOpts = KINDS.map(
      (k) => `<option value="${k}"${k === node.kind ? " selected" : ""}>${k}</option>`,
    ).join("");
    const agentOpts = agents
      .map(
        (a) =>
          `<option value="${escapeText(a.id)}"${a.id === node.fit?.agent ? " selected" : ""}>${escapeText(a.label || a.id)}</option>`,
      )
      .join("");
    const deps = this.#nodes
      .filter((d) => d.id !== node.id)
      .map(
        (d) =>
          `<label class="work-dep"><input type="checkbox" name="node_dep" value="${escapeText(d.id)}"${(node.depends_on || []).includes(d.id) ? " checked" : ""} /> ${escapeText(d.title || d.id)}</label>`,
      )
      .join("");
    const criteria = (node.goal?.criteria || []).map((c) => c.text).join("\n");
    inspector.innerHTML = `
      <div class="work-draft-inspector-head">
        <code>${escapeText(node.id)}</code>
        <button type="button" class="ghost sm" data-remove-node="${escapeText(node.id)}">Remove</button>
      </div>
      <label><span>Title</span><input name="node_title" maxlength="80" value="${escapeText(node.title || "")}" /></label>
      <div class="work-draft-pair">
        <label><span>Kind</span><select name="node_kind">${kindOpts}</select></label>
        <label><span>Fit</span><select name="node_agent">${agentOpts}</select></label>
      </div>
      <label><span>Goal</span><textarea name="node_goal" rows="2">${escapeText(node.goal?.text || "")}</textarea></label>
      <label><span>Done when <small class="muted">one per line</small></span><textarea name="node_criteria" rows="3">${escapeText(criteria)}</textarea></label>
      <fieldset class="work-draft-deps">
        <legend>Depends on</legend>
        ${deps || `<span class="muted sm">No other nodes</span>`}
        <small class="muted">No edge means it can run in parallel.</small>
      </fieldset>
      <label><span>Brief</span><textarea name="node_brief" rows="3" maxlength="500">${escapeText(node.brief || "")}</textarea></label>`;
  }

  #syncStart() {
    const start = this.querySelector("[data-start]");
    const err = this.#nodes.length ? validateDraftNodes(this.#nodes) : null;
    start.disabled = !!err || !this.#nodes.length;
    const note = this.querySelector("[data-graph-error]");
    if (note) {
      note.hidden = !err;
      note.textContent = err || "";
    }
  }

  async #start() {
    const form = this.querySelector("[data-form]");
    const title = form.title.value.trim() || this.#title || "Work";
    const prompt = form.prompt.value.trim();
    const msg = validateDraftNodes(this.#nodes);
    if (msg) {
      this.#setError(msg);
      return;
    }
    const ws = this.#workspace();
    if (ws.kind === "worktree" && !ws.repo) {
      this.#setError("Pick a repository for the worktree.");
      return;
    }
    if (ws.kind === "folder" && !ws.path) {
      this.#setError("Pick a folder first.");
      return;
    }
    setBusy(this.#dialog, true);
    this.#setError("");
    try {
      this.#persistPrefs();
      await api.post("/works", {
        title,
        prompt,
        autonomy: !!form.autonomy.checked,
        workspace: ws,
        nodes: this.#nodes,
      });
      showToast("Work started");
      this.#dialog.close();
      this.remove();
    } catch (e) {
      this.#setError(e instanceof ApiError ? e.message : "Could not start work.");
    } finally {
      setBusy(this.#dialog, false);
      this.#syncStart();
    }
  }
}

customElements.define("dync-new-work", DyncNewWork);

export function openNewWork() {
  document.querySelector("dync-new-work")?.remove();
  const el = document.createElement("dync-new-work");
  document.body.appendChild(el);
}
