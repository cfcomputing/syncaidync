import { DyncElement, html } from "../lib/element.js";
import { api, ApiError } from "../lib/api.js";
import { folderProblem, folderStatus, looksLikePath, matchRepos, stepRow } from "../lib/folderpick.js";

const CHECKED_OUT = "What is checked out now";

let made = 0;

/**
 * Pick a repository or a folder: filter the repositories found on this machine, browse folders
 * under the allowed roots, or type a path. For a new worktree it also takes the base branch.
 *
 * It renders into the form around it, with fields named `repo`, `folder` and `base`, and fires
 * `folder-browse` when it opens another folder.
 *
 * Attributes:
 * - `action`: the word on the button that takes the path, for the hints ("Start")
 * - `repo-note`: what happens with a repository, for the hints
 * - `base="checked-out"`: leave the base branch empty and say what empty means; otherwise a
 *   repository fills in its default branch
 */
export class DyncFolderPicker extends DyncElement {
  #kind = "folder";
  #repos = [];
  #index = -1;
  #parent = null;
  /** The last folder that could be listed, to go back to from one that could not. */
  #listed = "";
  #failed = false;
  /** Whether the browse field holds a path that is newer than the repository. */
  #folderNewer = false;
  /** Drops answers that arrive after a newer request. */
  #load = 0;
  /** The repository whose branches the base-branch list holds. */
  #branchesFor = "";

  mount() {
    const id = `dync-folder-picker-${(made += 1)}`;
    this.render(
      html`<label class="combo" data-pick-worktree>
          <span>Repository</span>
          <input name="repo" autocomplete="off" spellcheck="false" placeholder="Filter or paste a path" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="${id}-repos" />
          <ul id="${id}-repos" class="combo-list" role="listbox" aria-label="Repositories" data-repo-list hidden></ul>
        </label>
        <div class="folder-fields">
          <label>
            <span data-folder-label>Folder</span>
            <div class="folder-path-row">
              <button type="button" class="ghost sm" data-folder-up title="Up one level" aria-label="Up one level">↑</button>
              <input name="folder" placeholder="Pick below or type a path" autocomplete="off" spellcheck="false" aria-describedby="${id}-status" />
              <button type="button" class="ghost sm" data-folder-go>Go</button>
            </div>
          </label>
          <div class="folder-picker">
            <div class="folder-picker-list" role="listbox" aria-label="Folders" data-folder-list></div>
            <p class="muted sm" id="${id}-status" role="status" data-folder-status></p>
          </div>
        </div>
        <label data-pick-worktree>
          <span>Base branch</span>
          <input name="base" list="${id}-branches" autocomplete="off" spellcheck="false" />
          <datalist id="${id}-branches" data-branches></datalist>
        </label>`,
    );
    const repo = this.#field("repo");
    const folder = this.#field("folder");
    const list = this.querySelector("[data-folder-list]");
    this.on(this, "click", (ev) => {
      const opt = ev.target.closest("[data-repo-path]");
      if (opt) {
        // The list sits in the field's label: without this the click lands on the field again.
        ev.preventDefault();
        this.#pickRepo(opt.dataset.repoPath);
        return;
      }
      if (ev.target.closest("[data-folder-up]")) return void this.#up();
      if (ev.target.closest("[data-folder-go]")) return void this.#browse(folder.value.trim());
      const row = ev.target.closest("[data-folder-path]");
      if (row) this.#browse(row.dataset.folderPath);
    });
    this.on(repo, "input", () => {
      this.#folderNewer = false;
      this.showRepos();
    });
    this.on(folder, "input", () => (this.#folderNewer = true));
    this.on(repo, "click", () => this.showRepos());
    this.on(repo, "keydown", (ev) => this.#repoKey(ev));
    this.on(repo, "blur", () => setTimeout(() => this.#hideRepos(), 150));
    this.on(folder, "keydown", (ev) => {
      if (ev.key === "Enter") {
        ev.preventDefault();
        this.#browse(folder.value.trim());
      } else if (ev.key === "ArrowDown" && list.firstElementChild) {
        ev.preventDefault();
        this.#focusRow(0);
      }
    });
    this.on(list, "keydown", (ev) => this.#rowKey(ev));
    if (this.getAttribute("base") === "checked-out") this.#field("base").placeholder = CHECKED_OUT;
    this.#showKind();
  }

  #field(name) {
    return this.querySelector(`[name="${name}"]`);
  }

  get #action() {
    return this.getAttribute("action") || "Start";
  }

  // ---- for the dialog around it ----

  /** The repositories to filter. */
  set repos(list) {
    this.#repos = Array.isArray(list) ? list : [];
  }

  /** Fill the fields, without listing anything yet. */
  fill({ repo = "", folder = "", base = "" } = {}) {
    this.#branchesFor = "";
    this.#listed = "";
    this.#folderNewer = false;
    this.#field("repo").value = repo;
    this.#field("folder").value = folder;
    this.#field("base").value = base;
  }

  /** Show the fields for a new worktree or an existing folder, and list where they point. */
  setKind(kind) {
    this.#kind = kind === "worktree" ? "worktree" : "folder";
    this.#showKind();
    this.#hideRepos();
    const folder = this.#field("folder").value.trim();
    // The list follows the repository, so browsing starts where the last one lives.
    return this.#browse(this.#kind === "worktree" ? this.#field("repo").value.trim() || folder : folder);
  }

  /** Take a repository whose branches are already known. */
  setRepo(path, { branches, base }) {
    this.#field("repo").value = path;
    this.#field("base").value = base;
    this.#branchesFor = path;
    this.#paintBranches(branches);
  }

  /** Put the caret in the first field. */
  get firstField() {
    return this.#field(this.#kind === "worktree" ? "repo" : "folder");
  }

  /** What is picked. The path is empty when nothing is. */
  workspace() {
    const folder = this.#field("folder").value.trim();
    if (this.#kind === "folder") return { kind: "folder", path: folder };
    return {
      kind: "worktree",
      repo: (this.#folderNewer && folder) || this.#field("repo").value.trim() || folder,
      base: this.#field("base").value.trim() || null,
    };
  }

  /** Why what is picked may not work, or "" when it looks fine. */
  async check() {
    const ws = this.workspace();
    try {
      if (ws.kind === "folder") {
        await api.get(`/folders?path=${encodeURIComponent(ws.path)}`);
        return "";
      }
      const data = await api.get(`/repos/branches?path=${encodeURIComponent(ws.repo)}`);
      const known = data?.branches || [];
      return ws.base && !known.includes(ws.base) ? `That repository has no local branch named ${ws.base}.` : "";
    } catch (err) {
      return err instanceof ApiError ? err.message : "Could not check that path.";
    }
  }

  #showKind() {
    const worktree = this.#kind === "worktree";
    for (const el of this.querySelectorAll("[data-pick-worktree]")) el.hidden = !worktree;
    this.querySelector("[data-folder-label]").textContent = worktree ? "Browse for a repository" : "Folder";
  }

  // ---- repositories ----

  /** List the repositories that match what is typed. */
  showRepos() {
    const list = this.querySelector("[data-repo-list]");
    const repo = this.#field("repo");
    const matches = this.#kind === "worktree" ? matchRepos(this.#repos, repo.value) : [];
    list.replaceChildren();
    this.#index = -1;
    if (!matches.length) return void this.#hideRepos();
    matches.forEach((r, i) => {
      const li = document.createElement("li");
      li.id = `${list.id}-${i}`;
      li.setAttribute("role", "option");
      li.dataset.repoPath = r.path;
      li.title = r.path;
      const name = document.createElement("strong");
      name.textContent = r.name;
      const path = document.createElement("span");
      path.textContent = r.path;
      li.append(name, path);
      list.appendChild(li);
    });
    list.hidden = false;
    repo.setAttribute("aria-expanded", "true");
    repo.removeAttribute("aria-activedescendant");
  }

  #hideRepos() {
    const repo = this.#field("repo");
    this.querySelector("[data-repo-list]").hidden = true;
    repo.setAttribute("aria-expanded", "false");
    repo.removeAttribute("aria-activedescendant");
    this.#index = -1;
  }

  #repoKey(ev) {
    const list = this.querySelector("[data-repo-list]");
    const items = list.hidden ? [] : [...list.children];
    if (ev.key === "Enter") {
      // Never the form's own button: Enter here opens what is typed or highlighted.
      ev.preventDefault();
      const typed = this.#field("repo").value.trim();
      const item = items[this.#index] || (typed && !looksLikePath(typed) ? items[0] : null);
      const path = item ? item.dataset.repoPath : typed;
      if (path) this.#pickRepo(path);
      return;
    }
    if (ev.key === "Escape" && items.length) {
      // Close the list, not the dialog around it.
      ev.preventDefault();
      ev.stopPropagation();
      this.#hideRepos();
      return;
    }
    if (ev.key !== "ArrowDown" && ev.key !== "ArrowUp") return;
    ev.preventDefault();
    if (!items.length) return void this.showRepos();
    this.#index = stepRow(ev.key, this.#index, items.length);
    items.forEach((el, i) => {
      el.classList.toggle("on", i === this.#index);
      el.setAttribute("aria-selected", i === this.#index ? "true" : "false");
    });
    items[this.#index].scrollIntoView({ block: "nearest" });
    this.#field("repo").setAttribute("aria-activedescendant", items[this.#index].id);
  }

  #pickRepo(path) {
    this.#field("repo").value = path;
    this.#hideRepos();
    this.#browse(path);
  }

  // ---- folders ----

  async #browse(path, from = "") {
    const list = this.querySelector("[data-folder-list]");
    const status = this.querySelector("[data-folder-status]");
    const up = this.querySelector("[data-folder-up]");
    const folder = this.#field("folder");
    const seq = ++this.#load;
    folder.value = path;
    // A repository typed while this loads is newer than what comes back.
    const repoBefore = this.#field("repo").value;
    const repoSame = () => this.#field("repo").value === repoBefore;
    status.textContent = "Loading…";
    this.dispatchEvent(new CustomEvent("folder-browse", { bubbles: true }));
    let data;
    try {
      data = await api.get(`/folders${path ? `?path=${encodeURIComponent(path)}` : ""}`);
    } catch (err) {
      if (seq !== this.#load) return;
      this.#failed = true;
      up.disabled = false;
      const hadFocus = list.contains(document.activeElement);
      list.replaceChildren();
      if (hadFocus) up.focus();
      const problem = folderProblem(err instanceof ApiError ? err.message : "", this.#action);
      if (this.#kind === "worktree" && path) {
        const repo = this.#field("repo");
        if (repoSame()) this.#folderNewer = path !== repo.value.trim();
        // A repository outside the folders that can be browsed still works when it is typed.
        const isRepo = await this.#loadBranches(path);
        if (seq !== this.#load) return;
        if (isRepo && repoSame()) {
          repo.value = path;
          this.#folderNewer = false;
          status.textContent = `Git repository, outside the folders you can browse. ${this.getAttribute("repo-note") || ""}`;
          return;
        }
      }
      status.textContent = problem;
      return;
    }
    if (seq !== this.#load) return;
    const at = data.path || "";
    const entries = data.entries || [];
    this.#failed = false;
    this.#folderNewer = false;
    this.#parent = data.parent ?? null;
    this.#listed = at;
    folder.value = at;
    folder.title = at;
    // A long path shows its end, which tells folders apart.
    folder.scrollLeft = folder.scrollWidth;
    this.#paintRows(entries, from, !at);
    const about = { kind: this.#kind, path: at, count: entries.length, truncated: data.truncated, action: this.#action };
    if (this.#kind === "worktree") {
      const isRepo = at ? await this.#loadBranches(at) : false;
      if (seq !== this.#load) return;
      if (isRepo && repoSame()) this.#field("repo").value = at;
      status.textContent = folderStatus({ ...about, isRepo, repoNote: this.getAttribute("repo-note") || "" });
      return;
    }
    status.textContent = folderStatus({ ...about, repoNote: "" });
  }

  #paintRows(entries, from, atRoots) {
    const list = this.querySelector("[data-folder-list]");
    const up = this.querySelector("[data-folder-up]");
    const hadFocus = list.contains(document.activeElement) || (atRoots && document.activeElement === up);
    const rows = entries.map((entry) => {
      const row = document.createElement("button");
      row.type = "button";
      row.className = "folder-row";
      row.setAttribute("role", "option");
      row.dataset.folderPath = entry.path;
      row.title = entry.path;
      row.tabIndex = -1;
      const twist = document.createElement("span");
      twist.className = "folder-twist";
      twist.setAttribute("aria-hidden", "true");
      twist.textContent = "▸";
      const name = document.createElement("span");
      name.className = "folder-name";
      name.textContent = entry.name;
      row.append(twist, name);
      return row;
    });
    list.replaceChildren(...rows);
    list.scrollTop = 0;
    up.disabled = atRoots;
    // Going up lands on the folder you came from.
    const start = Math.max(0, rows.findIndex((r) => r.dataset.folderPath === from));
    if (rows[start]) rows[start].tabIndex = 0;
    if (!hadFocus) return;
    if (rows.length) this.#focusRow(start);
    else (atRoots ? this.#field("folder") : up).focus();
  }

  #focusRow(index) {
    const rows = [...this.querySelector("[data-folder-list]").children];
    rows.forEach((r, i) => (r.tabIndex = i === index ? 0 : -1));
    rows[index]?.focus();
  }

  #rowKey(ev) {
    const row = ev.target.closest("[data-folder-path]");
    if (!row || ev.metaKey || ev.ctrlKey || ev.altKey) return;
    const rows = [...row.parentElement.children];
    const index = rows.indexOf(row);
    if (ev.key === "ArrowRight") {
      ev.preventDefault();
      this.#browse(row.dataset.folderPath);
      return;
    }
    if (ev.key === "ArrowLeft" || ev.key === "Backspace") {
      ev.preventDefault();
      if (!this.querySelector("[data-folder-up]").disabled) this.#up();
      return;
    }
    let next = stepRow(ev.key, index, rows.length);
    if (next < 0 && ev.key.length === 1 && ev.key !== " ") {
      // A letter jumps to the next folder that starts with it.
      const letter = ev.key.toLowerCase();
      const starts = (r) => r.textContent.replace("▸", "").toLowerCase().startsWith(letter);
      next = rows.findIndex((r, i) => i > index && starts(r));
      if (next < 0) next = rows.findIndex(starts);
    }
    if (next < 0) return;
    ev.preventDefault();
    this.#focusRow(next);
  }

  #up() {
    // From a folder that could not be listed, go back to the last one that could.
    if (this.#failed) return void this.#browse(this.#listed);
    this.#browse(this.#parent || "", this.#listed);
  }

  // ---- branches ----

  #paintBranches(branches) {
    const options = (branches || []).map((name) => {
      const opt = document.createElement("option");
      opt.value = name;
      return opt;
    });
    this.querySelector("[data-branches]").replaceChildren(...options);
  }

  /** @returns {Promise<boolean>} whether `path` is a git repository */
  async #loadBranches(path) {
    const base = this.#field("base");
    const seq = this.#load;
    let data;
    try {
      data = await api.get(`/repos/branches?path=${encodeURIComponent(path)}`);
    } catch {
      /* a typed path may still work when it is used */
      return false;
    }
    if (seq !== this.#load) return false;
    // A different repository gets its own base; the first load keeps the saved one.
    const keep = !this.#branchesFor || this.#branchesFor === path;
    const same = this.#branchesFor === path;
    this.#branchesFor = path;
    if (this.getAttribute("base") === "checked-out") {
      base.placeholder = data.current ? `${data.current} (checked out now)` : CHECKED_OUT;
      if (!keep) base.value = "";
    } else if (!same && (!keep || !base.value)) {
      base.value = data.default || data.current || "main";
    }
    if (!same) this.#paintBranches(data.branches);
    return true;
  }
}

if (typeof customElements !== "undefined" && !customElements.get("dync-folder-picker")) {
  customElements.define("dync-folder-picker", DyncFolderPicker);
}
