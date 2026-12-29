import { DyncElement, html } from "../lib/element.js";
import { api, ApiError } from "../lib/api.js";
import { store } from "../lib/store.js";
import * as prefs from "../lib/prefs.js";
import { openDialog, setBusy } from "../lib/dialog.js";
import "./dync-folder-picker.js";
import "./dync-goal-setup.js";

const DEFAULTS = {
  agent: "shell",
  model: "",
  model_by_agent: {},
  workspace_kind: "scratch",
  folder: "",
  repo: "",
  base: "",
  branch: "",
  title: "",
  prompt: "",
  autonomy: true,
};

const CUSTOM_MODEL = "__custom__";

export class DyncNewSession extends DyncElement {
  #dialog = null;
  #branchTouched = false;
  #movedForGoal = false;

  mount() {
    this.render(
      html`<dialog class="new-session-dialog">
        <form method="dialog" class="dialog-body" data-form>
          <h2>New session</h2>
          <p class="hint">Pick an agent and where it should work.</p>

          <fieldset data-agents>
            <legend>Agent</legend>
            <div class="choice-row" data-agent-row></div>
            <p class="muted sm" data-agent-missing hidden></p>
          </fieldset>

          <div data-model-fields>
            <label data-model-select-wrap>
              <span>Model</span>
              <select name="model_pick" aria-label="Model"></select>
            </label>
            <label data-model-custom-wrap hidden>
              <span data-model-custom-label>Model</span>
              <input name="model" placeholder="Agent default" autocomplete="off" spellcheck="false" />
            </label>
          </div>

          <fieldset>
            <legend>Where to run</legend>
            <div class="choice-row" role="radiogroup" aria-label="Workspace kind">
              <button type="button" class="choice" data-kind="worktree">New worktree</button>
              <button type="button" class="choice" data-kind="folder">Existing folder</button>
              <button type="button" class="choice" data-kind="scratch">Scratch folder</button>
            </div>
          </fieldset>

          <dync-folder-picker action="Start" repo-note="Start makes a new worktree of it." hidden></dync-folder-picker>

          <div data-worktree-fields hidden>
            <label>
              <span>Branch</span>
              <input name="branch" autocomplete="off" spellcheck="false" />
            </label>
          </div>

          <label>
            <span>Title</span>
            <input name="title" maxlength="120" placeholder="Optional" />
          </label>

          <label>
            <span>First prompt</span>
            <textarea name="prompt" rows="4" placeholder="Optional"></textarea>
          </label>

          <dync-goal-setup data-goal></dync-goal-setup>

          <label class="check">
            <input type="checkbox" name="autonomy" />
            <span>Run without approval prompts — the agent will run commands and edit files without asking.</span>
          </label>

          <p class="error" data-error hidden></p>

          <div class="dialog-actions">
            <button type="submit" value="cancel" class="ghost">Cancel</button>
            <button type="submit" value="start" class="primary">Start</button>
          </div>
        </form>
      </dialog>`,
    );

    this.#dialog = this.querySelector("dialog");
    const form = this.querySelector("[data-form]");
    const goal = this.querySelector("[data-goal]");
    goal.context = () => this.#draftContext(form);
    this.on(goal, "dync-goal-toggle", () => this.#onGoalToggle(form, goal));

    this.on(this, "click", (ev) => {
      const kindBtn = ev.target.closest("[data-kind]");
      if (kindBtn && !kindBtn.disabled) {
        this.#setKind(kindBtn.getAttribute("data-kind"));
        this.#syncGoalNote();
        return;
      }
      const agentBtn = ev.target.closest("[data-agent]");
      if (agentBtn && !agentBtn.disabled) {
        this.#setAgent(agentBtn.getAttribute("data-agent"));
      }
    });

    this.on(form.branch, "input", () => {
      this.#branchTouched = true;
    });
    this.on(form.title, "input", () => {
      if (this.#selectedKind() === "worktree" && !this.#branchTouched) {
        form.branch.value = suggestBranch(form.title.value);
      }
    });
    this.on(form.model_pick, "change", () => this.#onModelPick());

    this.on(form, "submit", async (ev) => {
      const submitter = ev.submitter;
      if (submitter?.value === "cancel") return;
      ev.preventDefault();
      await this.#start(form);
    });
  }

  async open() {
    this.#paintAgents();
    this.#hydrate();
    this.querySelector("[data-goal]")?.reset();
    this.#branchTouched = false;
    this.#movedForGoal = false;
    openDialog(this.#dialog, {
      focus: this.querySelector("[data-agent].on") || this.querySelector("[data-kind].on"),
      closeOnBackdrop: false,
    });
    try {
      const [meta, data] = await Promise.all([
        api.get("/meta").catch(() => null),
        api.get("/repos").catch(() => null),
      ]);
      if (meta) {
        store.meta = meta;
        const agent = this.#selectedAgent();
        this.#paintAgents();
        this.#setAgent(agent);
      }
      const picker = this.querySelector("dync-folder-picker");
      picker.repos = data?.repos;
      picker.showRepos();
    } catch {
      /* the dialog works without them */
    }
  }

  #saved() {
    return { ...DEFAULTS, ...prefs.get("new-session", {}) };
  }

  #hydrate() {
    const s = this.#saved();
    const form = this.querySelector("[data-form]");
    this.querySelector("dync-folder-picker").fill({ repo: s.repo, folder: s.folder, base: s.base });
    form.branch.value = s.branch || "";
    form.title.value = s.title || "";
    form.prompt.value = s.prompt || "";
    form.autonomy.checked = !!s.autonomy;
    const kind =
      s.workspace_kind === "folder" || s.workspace_kind === "worktree"
        ? s.workspace_kind
        : "scratch";
    this.#setKind(kind);
    this.#setAgent(s.agent || "shell");
    this.#setError("");
  }

  #modelPrefs() {
    const s = this.#saved();
    const by = s.model_by_agent && typeof s.model_by_agent === "object" ? s.model_by_agent : {};
    return { by, legacy: s.model || "" };
  }

  #preferredModel(agent) {
    const { by, legacy } = this.#modelPrefs();
    if (Object.prototype.hasOwnProperty.call(by, agent)) return String(by[agent] || "");
    return legacy;
  }

  #agentModels(agent) {
    const info = (store.meta?.agents || []).find((a) => a.id === agent);
    const list = info?.models;
    return Array.isArray(list) ? list.filter((m) => typeof m === "string" && m) : [];
  }

  #paintModel(agent, preferred) {
    const form = this.querySelector("[data-form]");
    const fields = this.querySelector("[data-model-fields]");
    const selectWrap = this.querySelector("[data-model-select-wrap]");
    const customWrap = this.querySelector("[data-model-custom-wrap]");
    const customLabel = this.querySelector("[data-model-custom-label]");
    const pick = form.model_pick;
    const input = form.model;
    if (agent === "shell") {
      fields.hidden = true;
      input.value = "";
      pick.innerHTML = "";
      return;
    }
    fields.hidden = false;
    const models = this.#agentModels(agent);
    const want = preferred == null ? this.#preferredModel(agent) : preferred;

    if (!models.length) {
      selectWrap.hidden = true;
      customWrap.hidden = false;
      customLabel.textContent = "Model";
      input.value = want;
      pick.innerHTML = "";
      return;
    }

    selectWrap.hidden = false;
    pick.innerHTML = "";
    const add = (value, label) => {
      const opt = document.createElement("option");
      opt.value = value;
      opt.textContent = label;
      pick.appendChild(opt);
    };
    add("", "Agent default");
    for (const m of models) add(m, m);
    add(CUSTOM_MODEL, "Custom…");

    if (!want) {
      pick.value = "";
      customWrap.hidden = true;
      input.value = "";
      return;
    }
    if (models.includes(want)) {
      pick.value = want;
      customWrap.hidden = true;
      input.value = want;
      return;
    }
    pick.value = CUSTOM_MODEL;
    customWrap.hidden = false;
    customLabel.textContent = "Custom model";
    input.value = want;
  }

  #onModelPick() {
    const form = this.querySelector("[data-form]");
    const customWrap = this.querySelector("[data-model-custom-wrap]");
    const customLabel = this.querySelector("[data-model-custom-label]");
    const value = form.model_pick.value;
    if (value === CUSTOM_MODEL) {
      customWrap.hidden = false;
      customLabel.textContent = "Custom model";
      form.model.value = "";
      form.model.focus();
      return;
    }
    customWrap.hidden = true;
    form.model.value = value;
  }

  #selectedModel(form) {
    const models = this.#agentModels(this.#selectedAgent());
    if (!models.length) return form.model.value.trim() || null;
    const pick = form.model_pick.value;
    if (pick === CUSTOM_MODEL) return form.model.value.trim() || null;
    return pick.trim() || null;
  }

  #paintAgents() {
    const row = this.querySelector("[data-agent-row]");
    const missing = this.querySelector("[data-agent-missing]");
    const agents = store.meta?.agents || [];
    const installed = new Map(agents.map((a) => [a.id, a]));
    const known = [
      { id: "claude", label: "Claude Code", cmd: "claude" },
      { id: "codex", label: "Codex", cmd: "codex" },
      { id: "pi", label: "Pi", cmd: "pi" },
      { id: "cursor", label: "Cursor Agent", cmd: "agent" },
      { id: "shell", label: "Shell", cmd: "shell" },
    ];
    row.innerHTML = "";
    const unavailable = [];
    for (const a of known) {
      const info = installed.get(a.id);
      const on = !!info?.installed;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "choice";
      btn.dataset.agent = a.id;
      btn.textContent = a.label;
      btn.disabled = !on;
      if (!on) unavailable.push(a.cmd);
      row.appendChild(btn);
    }
    if (unavailable.length && missing) {
      missing.hidden = false;
      missing.textContent = `Not installed yet: ${unavailable.join(", ")}`;
    } else if (missing) {
      missing.hidden = true;
    }
  }

  #setKind(kind) {
    for (const btn of this.querySelectorAll("[data-kind]")) {
      btn.classList.toggle("on", btn.getAttribute("data-kind") === kind);
    }
    for (const el of this.querySelectorAll("[data-worktree-fields]")) {
      el.hidden = kind !== "worktree";
    }
    const picker = this.querySelector("dync-folder-picker");
    picker.hidden = kind === "scratch";
    if (kind !== "scratch") picker.setKind(kind);
  }

  #setAgent(id) {
    for (const btn of this.querySelectorAll("[data-agent]")) {
      btn.classList.toggle("on", btn.getAttribute("data-agent") === id);
    }
    this.#paintModel(id);
  }

  #selectedKind() {
    return this.querySelector("[data-kind].on")?.getAttribute("data-kind") || "scratch";
  }

  #selectedAgent() {
    return this.querySelector("[data-agent].on")?.getAttribute("data-agent") || "shell";
  }

  #setError(msg) {
    const el = this.querySelector("[data-error]");
    if (!el) return;
    el.hidden = !msg;
    el.textContent = msg || "";
  }

  /**
   * Turning a goal on while "Existing folder" points at a git checkout moves the session to a
   * new worktree of it, so the agent's rounds never land on the checkout itself.
   */
  async #onGoalToggle(form, goal) {
    if (!goal.enabled || this.#selectedKind() !== "folder") {
      this.#syncGoalNote();
      return;
    }
    const folder = form.folder.value.trim();
    if (!folder) {
      this.#syncGoalNote();
      return;
    }
    let data = null;
    try {
      data = await api.get(`/repos/branches?path=${encodeURIComponent(folder)}`);
    } catch {
      data = null;
    }
    if (!data || !goal.enabled || this.#selectedKind() !== "folder") {
      this.#syncGoalNote();
      return;
    }
    this.querySelector("dync-folder-picker").setRepo(folder, {
      branches: data.branches,
      base: data.current || data.default || "main",
    });
    if (!this.#branchTouched || !form.branch.value.trim()) {
      form.branch.value = suggestBranch(form.title.value || goal.goalText || "goal");
    }
    this.#setKind("worktree");
    this.#movedForGoal = true;
    this.#syncGoalNote();
  }

  #syncGoalNote() {
    const goal = this.querySelector("[data-goal]");
    if (!goal) return;
    const kind = this.#selectedKind();
    let note = "";
    if (goal.enabled && kind === "worktree" && this.#movedForGoal) {
      const base = this.querySelector("[data-form]")?.base?.value?.trim() || "the base branch";
      note = `Goal sessions start in a new worktree, so the agent’s rounds stay off your checkout. It starts from the last commit on ${base}, without uncommitted changes. Pick Existing folder to run in the checkout instead.`;
    } else if (goal.enabled && kind === "folder") {
      note = "This runs in the folder itself: the agent’s changes land there directly.";
    }
    goal.workspaceNote = note;
  }

  /** What a goal draft needs from the dialog: the agent and where the session will run. */
  #draftContext(form) {
    const kind = this.#selectedKind();
    const agent = this.#selectedAgent();
    if (kind === "folder") {
      const path = form.folder.value.trim();
      return path
        ? { agent, workspace: { kind: "folder", path } }
        : { agent, error: "Pick a folder first so the draft can read it." };
    }
    if (kind === "worktree") {
      const repo = form.repo.value.trim();
      if (!repo) return { agent, error: "Pick a repository first so the draft can read it." };
      return {
        agent,
        workspace: {
          kind: "worktree",
          repo,
          base: form.base.value.trim() || "main",
          branch: form.branch.value.trim() || "dync/session",
        },
      };
    }
    return { agent, workspace: { kind: "scratch" } };
  }

  async #start(form) {
    const agent = this.#selectedAgent();
    const kind = this.#selectedKind();
    const model = this.#selectedModel(form);
    const title = form.title.value.trim() || null;
    const prompt = form.prompt.value.trim() || null;
    const autonomy = !!form.autonomy.checked;
    const folder = form.folder.value.trim();
    const repo = form.repo.value.trim();
    const base = form.base.value.trim() || "main";
    let branch = form.branch.value.trim();
    if (kind === "worktree" && !branch) {
      branch = suggestBranch(title || "");
      form.branch.value = branch;
    }

    const { by } = this.#modelPrefs();
    const model_by_agent = { ...by, [agent]: model || "" };
    prefs.set("new-session", {
      agent,
      model: model || "",
      model_by_agent,
      workspace_kind: kind,
      folder,
      repo,
      base,
      branch,
      title: title || "",
      prompt: prompt || "",
      autonomy,
    });

    let workspace;
    if (kind === "folder") {
      if (!folder) {
        this.#setError("Pick or type a folder path.");
        form.folder.focus();
        return;
      }
      workspace = { kind: "folder", path: folder };
    } else if (kind === "worktree") {
      if (!repo) {
        this.#setError("Pick or type a repository path.");
        form.repo.focus();
        return;
      }
      workspace = { kind: "worktree", repo, base, branch };
    } else {
      workspace = { kind: "scratch" };
    }

    const goalSetup = this.querySelector("[data-goal]");
    const goalError = goalSetup?.validate() || "";
    if (goalError) {
      this.#setError(goalError);
      return;
    }
    const goal = goalSetup?.payload() || null;
    const sessionTitle =
      title || (goal && !prompt ? goal.text.slice(0, 60) : null);

    this.#setError("");
    setBusy(form, true);
    try {
      await api.post("/sessions", {
        agent,
        model,
        title: sessionTitle,
        prompt,
        autonomy,
        workspace,
        ...(goal ? { goal } : {}),
      });
      this.#dialog.close();
    } catch (err) {
      const msg =
        err instanceof ApiError ? err.message : "Could not start the session.";
      this.#setError(msg);
    } finally {
      setBusy(form, false);
    }
  }
}

function suggestBranch(title) {
  const slug = String(title || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60);
  return `dync/${slug || "session"}`;
}

if (typeof customElements !== "undefined" && !customElements.get("dync-new-session")) {
  customElements.define("dync-new-session", DyncNewSession);
}

export function openNewSession() {
  let el = document.querySelector("dync-new-session");
  if (!el) {
    el = document.createElement("dync-new-session");
    document.body.appendChild(el);
  }
  el.open();
}
