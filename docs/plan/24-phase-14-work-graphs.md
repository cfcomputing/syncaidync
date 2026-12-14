# Phase 14: Work graphs

After 0.1, SyncAiDync can take one task, draft a graph of nodes with a fit per node, let you
approve it, and run each node as a goal-backed session. Passing nodes freeze; humans only stop
at undo-priced gates.

Goals (Phase 11) stay the Loop inside each node. This phase adds the Graph layer (topology,
fit, freeze, gates). Stage 7 learning and auto-merge across nodes are out of scope.

---

## WO-28: Spec: work graphs

**Goal.** Product, architecture and vocabulary name Work, Node, Fit, Freeze and Gate the same
way everywhere.

**Depends on.** WO-20 (0.1 release pass may still have human follow-ups; do not reshape 0.1).

**Read first.** `00-ground-rules.md` §5; `01-product.md` §2.3; `02-architecture.md` §7.9.

**Build.** Docs only:

- Vocabulary rows in `00-ground-rules.md` §5 for work, node, edge, fit, freeze, gate classes and
  statuses.
- `01-product.md` §2.4 Work; board top bar and Your-move mention work gates and New work.
- `02-architecture.md`: `work.rs` / `works.rs` in the layout; `works.json`; Session `work` /
  `node`; §7.10 Work shape and decide rules; `/works` routes; SSE `work` / `work_gone` and
  `works` on `state`.
- This file and the README work-order table.

**Tests.** None.

**Done when.** An agent can implement WO-29 from the docs alone.

**Not in this order.** Code.

---

## WO-29: Core: Work types, draft, fit, freeze, gate

**Goal.** Pure logic for work graphs lives in `syncaidync-core` with no I/O.

**Depends on.** WO-28.

**Read first.** `02-architecture.md` §7.10; `00-ground-rules.md` §5–6.

**Build** (`work.rs`):

- Types: `Work`, `Node`, `NodeKind`, `NodeStatus`, `WorkStatus`, `Fit`, `Frozen`, `Gate`,
  `GateClass`, `PendingGate`, `WorkWorkspace` (the request shape: worktree/folder/scratch
  without a resolved path), `NodeGoal` (NewGoal-compatible fields for spawn).
- `build_draft_prompt(prompt, context) -> String`: ask for title and nodes JSON
  `{ "title", "nodes": [{ "id", "title", "kind", "brief", "depends_on", "fit": { "agent", "model" }, "goal": { "text", "criteria": [{ "id", "text" }], "checks": [...] } }] }`;
  at most 8 nodes; prefer parallel when Early-Start allows; say reply JSON only.
- `parse_draft(text) -> Result<Draft, String>`: extract_json; caps; unique ids; DAG check;
  kinds; fit agents (not shell).
- `apply_fit(nodes, installed: &[AgentId]) -> Vec<Node>`: clamp per kind rules in product §2.4;
  audit/review prefer a different agent than their first dependency's fit when possible.
- `classify_gate(paths: &[String]) -> GateClass` with the default globs in architecture.
- `ready_nodes(work) -> Vec<&Node>`: waiting nodes whose depends_on are all frozen.
- `freeze_node(work, node_id, fingerprint, paths, at) -> Result<(), String>`: set frozen,
  classify gate, auto-accept one_click, else push pending gate; refresh work status.
- `accept_gate(work, node_id, at) -> Result<(), String>`; `drop_work(work, at)`;
  `validate_start(work) -> Result<(), String>`; `refresh_status(work)`.
- Export from `lib.rs`.

**Tests.** parse_draft limits and cycles; apply_fit independence; classify_gate severity;
freeze unlocks ready; accept clears gated→done; drop marks dropped.

**Done when.** Core tests green; no I/O in the module.

**Not in this order.** HTTP, UI, spawning sessions.

---

## WO-30: Server: works routes and freeze hook

**Goal.** Draft, start, spawn sessions when deps freeze, freeze on goal met, accept gates.

**Depends on.** WO-29, WO-21, WO-14 (oneshot), WO-06 (workspaces).

**Read first.** `02-architecture.md` §5, §7.10, §8 Works, §9.1; `04-agent-adapters.md`.

**Build.**

- Persist `works.json`; load on boot; SSE `state` includes `works`; publish `work` /
  `work_gone`.
- `POST /works/draft`: gather repo context like goals draft; oneshot; parse; apply_fit with
  installed agents; return draft.
- `POST /works`: validate; create Work `running`; for each ready node create workspace (branch
  `dync/<work-slug>-<id6>/<node-id>` for worktrees) and session with goal, fit, `work`/`node`;
  mark node `working`. A node that cannot start is `failed`; if none can start, no work is kept.
- Every change to a work (freeze, accept, edit, drop) runs under one lock, so two nodes meeting
  their goals at once never lose a freeze.
- On goal `Decision::Met` for a session with `work`/`node`: gather changed paths (Changes),
  fingerprint, `freeze_node`, publish work, spawn any newly ready nodes.
- `accept` / `drop` / `GET` / `DELETE` as architecture.
- Session model carries `work` and `node` (optional strings).

**Tests.** Integration with fake agent: two parallel nodes both freeze; one audit depending on
fix waits then starts; no_undo path leaves work gated until accept.

**Done when.** A multi-node work reaches `done` only through freeze and gates.

**Not in this order.** UI.

---

## WO-31: UI: New work, graph, board, gates

**Goal.** You can draft and start a work from the board and handle its gates in Your move.

**Depends on.** WO-30, WO-07, WO-09.

**Read first.** `01-product.md` §2.4, §3; `03-design-system.md`.

**Build.**

- Top bar **New work**; dialog: prompt, workspace, Draft graph, editable node list (title, kind,
  fit, depends-on, goal text/criteria), Start.
- `store` holds works; SSE `work` / `work_gone` / `works` on state.
- Board: work group with node graph (simple SVG or CSS nodes + edges), status, Accept gate /
  Drop work.
- Your-move menu includes pending work gates; queue helpers count them.
- Session tool shows work title and node when set.
- Pure helpers in `web/js/lib/work.js` with `node --test`.

**Tests.** work.js: gate labels, ready detection from a fixture graph, queue merge with sessions.

**Manual check.** Draft a two-node work on a scratch or this repo; start; watch freeze; accept a
cleanup gate.

**Done when.** From the board alone you can run a work and clear its gates.

**Follow-ups after WO-31.** Stage 7 compile-lessons, live topology edit, and optional
auto-merge into base (Settings) shipped after the phase cut. Auto-accept cleanup gates and
auto-merge are server work settings (`GET`/`PUT /works/settings`, saved in `works.json`), so they
act with no tab open.
