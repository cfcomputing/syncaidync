import { DyncElement, html, escapeText } from "../lib/element.js";
import { agentLabel } from "../lib/labels.js";
import { openDialog } from "../lib/dialog.js";
import * as prefs from "../lib/prefs.js";
import * as themes from "../lib/themes.js";
import * as appearance from "../lib/appearance.js";
import { playTest } from "../lib/sound.js";
import { store } from "../lib/store.js";
import { DEFAULT_ALERTS } from "../lib/alerts.js";
import { api } from "../lib/api.js";
import { showToast } from "../lib/toast.js";

export class DyncSettings extends DyncElement {
  #dialog = null;

  mount() {
    this.render(
      html`<dialog class="settings-dialog">
        <form method="dialog" class="dialog-body" data-form>
          <h2>Settings</h2>

          <div class="settings-groups">
            <fieldset>
              <legend>Board</legend>
              <label class="row">
                <input type="checkbox" name="show_archived_sessions" />
                <span>Show archived sessions</span>
              </label>
              <label class="row">
                <input type="checkbox" name="show_work_sessions" />
                <span>Show work sessions with the others</span>
              </label>
              <p class="muted sm">Off: a work’s sessions open from its node chips on the work card.</p>
            </fieldset>

            <fieldset>
              <legend>Work</legend>
              <label class="row">
                <input type="checkbox" name="autonomy" />
                <span>Agents run without approval prompts</span>
              </label>
              <p class="muted sm">Every node’s agent starts with its skip-approvals flag, in every work, including the lead’s. They can run any command, reach the network, push and deploy without asking. Gates and checks still stop them. Sessions already running keep how they started.</p>
              <label class="row">
                <input type="checkbox" name="keeper" />
                <span>The keeper keeps works moving</span>
              </label>
              <p class="muted sm">A node’s agent confirms its own manual checks, quoting what it ran and saw, and the keeper reads that evidence before ticking them. When a node stalls, the keeper fixes the work’s graph so it keeps going toward its goal. Off: manual checks wait for you.</p>
              <label class="row">
                <input type="checkbox" name="suggest_upgrades" />
                <span>Suggest upgrades when a work finishes</span>
              </label>
              <p class="muted sm">One agent run reads the finished work and suggests lessons for the next one. They wait on the work until you save or dismiss them. Off: use Compile lessons yourself.</p>
              <label class="row">
                <input type="checkbox" name="auto_accept_cleanup" />
                <span>Auto-accept cleanup gates</span>
              </label>
              <p class="muted sm">When on, cleanup undo gates clear themselves. No-undo gates still need you.</p>
              <label class="row">
                <input type="checkbox" name="auto_merge_when_done" />
                <span>Auto-merge into base when work is done</span>
              </label>
              <p class="muted sm">Worktree nodes only. Merges frozen branches into the base with merge commits. Nothing is pushed. Skips when the repo is not on that base.</p>
              <p class="muted sm">Both run in SyncAiDync itself, so they act even with no tab open.</p>
            </fieldset>

            <fieldset class="settings-lead" data-lead-settings>
              <legend>Lead</legend>
              <div class="lead-grid">
                <label>
                  <span>Agent</span>
                  <select name="lead_agent"></select>
                </label>
                <label>
                  <span>Model</span>
                  <input name="lead_model" list="lead-models" autocomplete="off" spellcheck="false" placeholder="Agent default" />
                  <datalist id="lead-models"></datalist>
                </label>
                <label>
                  <span>New works run in</span>
                  <select name="lead_ws_kind">
                    <option value="scratch">Scratch folder</option>
                    <option value="worktree">New worktree</option>
                    <option value="folder">Existing folder</option>
                  </select>
                </label>
                <label data-lead-ws-path hidden>
                  <span data-lead-ws-path-label>Repository</span>
                  <input name="lead_ws_path" autocomplete="off" spellcheck="false" placeholder="~/code/app" />
                </label>
              </div>
              <p class="muted sm">Used when you do not name a place. The lead runs this agent once per turn.</p>
              <label class="row">
                <input type="checkbox" name="lead_follow_up" />
                <span>Follow up by itself</span>
              </label>
              <p class="muted sm">When a node fails or a node’s agent asks a question, the lead takes a turn without waiting for you.</p>
              <label class="row lead-cap">
                <span>At most</span>
                <input type="number" name="lead_cap" min="0" max="120" step="1" inputmode="numeric" />
                <span>automatic turns an hour</span>
              </label>
            </fieldset>

            <fieldset class="settings-alerts">
              <legend>Alerts</legend>
              <label class="row">
                <input type="checkbox" name="sound" />
                <span>Sounds</span>
              </label>
              <label>
                <span>Volume</span>
                <div class="row gap">
                  <input type="range" name="volume" min="0" max="1" step="0.05" />
                  <button type="button" class="ghost sm" data-action="test-sound">Test</button>
                </div>
              </label>
              <label class="row">
                <input type="checkbox" name="notify" />
                <span>Desktop notifications</span>
              </label>
              <p class="muted sm" data-notify-hint hidden></p>
              <label>
                <span>Reminder</span>
                <select name="remind_minutes">
                  <option value="off">Off</option>
                  <option value="2">Every 2 minutes</option>
                  <option value="5">Every 5 minutes</option>
                  <option value="10">Every 10 minutes</option>
                  <option value="15">Every 15 minutes</option>
                </select>
              </label>
              <label class="row">
                <input type="checkbox" name="on_ready" />
                <span>Alert when ready</span>
              </label>
            </fieldset>

            <fieldset class="settings-appearance">
              <legend>Appearance</legend>
              <div class="segmented" role="radiogroup" aria-label="Appearance">
                <label><input type="radio" name="appearance" value="auto" /><span>Auto</span></label>
                <label><input type="radio" name="appearance" value="day" /><span>Day</span></label>
                <label><input type="radio" name="appearance" value="night" /><span>Night</span></label>
              </div>
            </fieldset>

            <fieldset>
              <legend>Accent theme</legend>
              <label class="row">
                <input type="checkbox" name="theme_cycle" />
                <span>Cycle through themes</span>
              </label>
              <label>
                <span>Search</span>
                <input type="search" name="theme-search" placeholder="Filter themes" autocomplete="off" />
              </label>
              <div class="theme-grid" data-themes role="listbox" aria-label="Accent themes"></div>
            </fieldset>
          </div>

          <section data-update hidden>
            <h3 data-update-title></h3>
            <code data-update-command></code>
            <p class="muted sm">Run the command in a terminal, then restart SyncAiDync.</p>
            <button class="ghost sm" type="button" data-action="copy-update">Copy command</button>
            <span role="status" data-update-status></span>
          </section>
          <p class="muted sm" data-about></p>

          <div class="dialog-actions">
            <button type="submit" value="cancel" class="ghost">Close</button>
          </div>
        </form>
      </dialog>`,
    );

    this.#dialog = this.querySelector("dialog");
    const form = this.querySelector("[data-form]");

    this.on(form, "change", (ev) => {
      if (ev.target.name === "theme-search") {
        this.#paintThemes(ev.target.value);
        return;
      }
      if (ev.target.name === "appearance") {
        appearance.set(ev.target.value);
        // The accent shades differ between day and night; repaint the chips.
        this.#paintThemes(form.elements["theme-search"]?.value || "");
        return;
      }
      if (ev.target.name === "theme_cycle") {
        const on = ev.target.checked;
        themes.setCycleEnabled(on);
        if (on) themes.startCycle();
        else themes.pauseCycle(24 * 60 * 60_000);
        return;
      }
      if (ev.target.name === "show_archived_sessions") {
        prefs.set("show-archived-sessions", ev.target.checked);
        window.dispatchEvent(new Event("dync-show-archived-sessions"));
        return;
      }
      if (ev.target.name === "show_work_sessions") {
        prefs.set("show-work-sessions", ev.target.checked);
        window.dispatchEvent(new Event("dync-show-work-sessions"));
        return;
      }
      if (["auto_accept_cleanup", "auto_merge_when_done", "autonomy", "keeper", "suggest_upgrades"].includes(ev.target.name)) {
        this.#saveWorkSettings(form);
        return;
      }
      if (String(ev.target.name || "").startsWith("lead_")) {
        this.#syncLeadWorkspace(form);
        this.#saveLeadSettings(form);
        return;
      }
      this.#saveFromForm();
    });

    this.on(form, "input", (ev) => {
      if (ev.target.name === "volume") this.#saveFromForm();
      if (ev.target.name === "theme-search") this.#paintThemes(ev.target.value);
    });

    this.on(window, "dync-update", () => this.#paintUpdate());
    this.on(form, "click", async (ev) => {
      if (ev.target.closest('[data-action="copy-update"]')) {
        const status = this.querySelector("[data-update-status]");
        try {
          await navigator.clipboard.writeText(store.update.command);
          status.textContent = "Copied.";
        } catch {
          status.textContent = "Could not copy the command.";
        }
        return;
      }
      if (ev.target.closest('[data-action="test-sound"]')) {
        ev.preventDefault();
        this.#saveFromForm();
        playTest();
        return;
      }
      const swatch = ev.target.closest("[data-theme]");
      if (swatch) {
        themes.pauseCycle();
        themes.setCycleEnabled(false);
        form.elements.theme_cycle.checked = false;
        themes.applyTheme(swatch.getAttribute("data-theme"));
        this.#paintThemes(form.elements["theme-search"]?.value || "");
      }
    });
  }

  open() {
    this.#hydrate();
    this.#paintUpdate();
    openDialog(this.#dialog);
  }

  #syncLeadWorkspace(form) {
    const kind = form.elements.lead_ws_kind.value;
    const row = this.querySelector("[data-lead-ws-path]");
    row.hidden = kind === "scratch";
    this.querySelector("[data-lead-ws-path-label]").textContent = kind === "worktree" ? "Repository" : "Folder";
  }

  async #loadLeadSettings(form) {
    const fields = this.querySelectorAll("[data-lead-settings] input, [data-lead-settings] select");
    for (const f of fields) f.disabled = true;
    try {
      const [lead, meta] = await Promise.all([api.get("/lead"), api.get("/meta").catch(() => null)]);
      const s = lead.settings || {};
      const agents = (meta?.agents || []).filter((a) => a.id !== "shell" && (a.installed || a.id === s.agent));
      const select = form.elements.lead_agent;
      select.innerHTML = (agents.length ? agents : [{ id: s.agent || "claude", label: agentLabel(meta, s.agent || "claude") }])
        .map((a) => `<option value="${escapeText(a.id)}">${escapeText(a.label || agentLabel(meta, a.id))}</option>`)
        .join("");
      select.value = s.agent || "claude";
      const models = agents.find((a) => a.id === select.value)?.models || [];
      this.querySelector("#lead-models").innerHTML = models
        .slice(0, 50)
        .map((m) => `<option value="${escapeText(m)}"></option>`)
        .join("");
      form.elements.lead_model.value = s.model || "";
      const ws = s.workspace || { kind: "scratch" };
      form.elements.lead_ws_kind.value = ws.kind || "scratch";
      form.elements.lead_ws_path.value = ws.kind === "worktree" ? ws.repo || "" : ws.kind === "folder" ? ws.path || "" : "";
      form.elements.lead_follow_up.checked = s.follow_up !== false;
      form.elements.lead_cap.value = String(s.max_auto_turns_per_hour ?? 12);
      this.#syncLeadWorkspace(form);
      for (const f of fields) f.disabled = false;
    } catch {
      /* stays disabled: the server could not be reached */
    }
  }

  async #saveLeadSettings(form) {
    const kind = form.elements.lead_ws_kind.value;
    const path = form.elements.lead_ws_path.value.trim();
    if (kind !== "scratch" && !path) return; // wait until a path is typed
    const workspace =
      kind === "worktree" ? { kind, repo: path } : kind === "folder" ? { kind, path } : { kind: "scratch" };
    const cap = Math.max(0, Math.min(120, Math.round(Number(form.elements.lead_cap.value) || 0)));
    const body = {
      agent: form.elements.lead_agent.value,
      model: form.elements.lead_model.value.trim() || null,
      workspace,
      follow_up: form.elements.lead_follow_up.checked,
      max_auto_turns_per_hour: cap,
    };
    try {
      await api.put("/lead/settings", body);
    } catch (e) {
      showToast(e?.message || "Could not save the lead's settings", { kind: "error" });
      this.#loadLeadSettings(form);
    }
  }

  async #loadWorkSettings(form) {
    const boxes = [form.elements.auto_accept_cleanup, form.elements.auto_merge_when_done, form.elements.autonomy, form.elements.keeper, form.elements.suggest_upgrades];
    for (const b of boxes) b.disabled = true;
    try {
      const s = await api.get("/works/settings");
      form.elements.auto_accept_cleanup.checked = !!s.auto_accept_cleanup;
      form.elements.auto_merge_when_done.checked = !!s.auto_merge_when_done;
      form.elements.autonomy.checked = s.autonomy !== false;
      form.elements.keeper.checked = s.keeper !== false;
      form.elements.suggest_upgrades.checked = s.suggest_upgrades !== false;
      for (const b of boxes) b.disabled = false;
    } catch {
      /* stays disabled: the server could not be reached */
    }
  }

  async #saveWorkSettings(form) {
    const body = {
      auto_accept_cleanup: form.elements.auto_accept_cleanup.checked,
      auto_merge_when_done: form.elements.auto_merge_when_done.checked,
      autonomy: form.elements.autonomy.checked,
      keeper: form.elements.keeper.checked,
      suggest_upgrades: form.elements.suggest_upgrades.checked,
    };
    try {
      await api.put("/works/settings", body);
    } catch (e) {
      showToast(e?.message || "Could not save work settings", { kind: "error" });
      this.#loadWorkSettings(form);
    }
  }

  #paintUpdate() {
    const update = store.update;
    this.querySelector("[data-update]").hidden = !update?.newer;
    if (!update?.newer) return;
    this.querySelector("[data-update-title]").textContent = `Version ${update.latest} is available`;
    this.querySelector("[data-update-command]").textContent = update.command;
  }

  #hydrate() {
    const form = this.querySelector("[data-form]");
    form.elements.show_archived_sessions.checked = prefs.get("show-archived-sessions", false);
    form.elements.show_work_sessions.checked = prefs.get("show-work-sessions", false);
    this.#loadWorkSettings(form);
    this.#loadLeadSettings(form);
    const a = prefs.get("alerts", DEFAULT_ALERTS) || DEFAULT_ALERTS;
    form.elements.sound.checked = !!a.sound;
    form.elements.volume.value = String(a.volume ?? 0.7);
    form.elements.notify.checked = !!a.notify;
    form.elements.on_ready.checked = a.on_ready !== false;
    const remind = a.remind_minutes === false ? "off" : String(a.remind_minutes ?? 5);
    form.elements.remind_minutes.value = remind;

    const mode = appearance.current();
    for (const r of form.elements.appearance) r.checked = r.value === mode;
    form.elements.theme_cycle.checked = themes.cycleEnabled();

    this.#paintNotifyHint();
    this.#paintThemes("");
    form.elements["theme-search"].value = "";

    const about = this.querySelector("[data-about]");
    const meta = store.meta;
    if (about) {
      about.textContent = meta
        ? `SyncAiDync ${meta.version} · home ${meta.home}`
        : "SyncAiDync";
    }
  }

  #paintNotifyHint() {
    const hint = this.querySelector("[data-notify-hint]");
    const form = this.querySelector("[data-form]");
    if (!hint || !form) return;
    if (!form.elements.notify.checked) {
      hint.hidden = true;
      return;
    }
    if (typeof Notification === "undefined") {
      hint.hidden = false;
      hint.textContent = "Notifications are not available in this browser.";
      return;
    }
    if (Notification.permission === "denied") {
      hint.hidden = false;
      hint.textContent =
        "Blocked by the browser. Allow notifications for this site in browser settings.";
      return;
    }
    hint.hidden = true;
  }

  async #saveFromForm() {
    const form = this.querySelector("[data-form]");
    const remindRaw = form.elements.remind_minutes.value;
    const remind_minutes = remindRaw === "off" ? false : Number(remindRaw);
    let notify = !!form.elements.notify.checked;

    if (notify && typeof Notification !== "undefined" && Notification.permission === "default") {
      try {
        const perm = await Notification.requestPermission();
        if (perm !== "granted") notify = false;
      } catch {
        notify = false;
      }
      form.elements.notify.checked = notify;
    }
    if (notify && typeof Notification !== "undefined" && Notification.permission === "denied") {
      notify = false;
      form.elements.notify.checked = false;
    }

    prefs.set("alerts", {
      sound: !!form.elements.sound.checked,
      volume: Number(form.elements.volume.value) || 0,
      notify,
      remind_minutes,
      on_ready: !!form.elements.on_ready.checked,
    });
    this.#paintNotifyHint();
    window.dispatchEvent(new CustomEvent("dync-alerts-prefs"));
  }

  #paintThemes(filter) {
    const host = this.querySelector("[data-themes]");
    if (!host) return;
    const q = String(filter || "").trim().toLowerCase();
    const current = themes.currentName();
    host.innerHTML = "";
    for (const t of themes.usableThemes()) {
      if (q && !t.name.toLowerCase().includes(q)) continue;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "theme-chip";
      btn.dataset.theme = t.name;
      btn.setAttribute("role", "option");
      btn.setAttribute("aria-selected", t.name === current ? "true" : "false");
      if (t.name === current) btn.classList.add("active");
      btn.title = t.name;
      btn.innerHTML = `<span class="theme-chip-swatch" style="background:linear-gradient(135deg,${t.accent},${t.accent2})"></span><span class="theme-chip-name"></span>`;
      btn.querySelector(".theme-chip-name").textContent = t.name;
      host.appendChild(btn);
    }
  }
}

let singleton = null;

export function openSettings() {
  if (!singleton) {
    singleton = document.createElement("dync-settings");
    document.body.appendChild(singleton);
  }
  singleton.open();
}

if (typeof customElements !== "undefined" && !customElements.get("dync-settings")) {
  customElements.define("dync-settings", DyncSettings);
}
