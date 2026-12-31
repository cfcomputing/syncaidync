# Architecture

This file is the contract between the server and the UI. Changing a shape or a route here is a
decision, not a detail: stop and ask first.

## 1. Shape

```text
browser tab or mac app window
  │  static files            GET /               (HTML, CSS, JS modules, vendored libs)
  │  JSON API                /api/v1/...         (cookie or bearer key)
  │  event stream (SSE)      GET /api/v1/stream  (session and pull updates)
  │  terminal socket (WS)    GET /api/v1/sessions/{id}/terminal
  ▼
syncaidync serve   (one Rust process, 127.0.0.1 only)
  ├─ registry      sessions in memory, saved to ~/.syncaidync/sessions.json
  ├─ terminals     one PTY per live session, 256 KiB replay buffer each
  ├─ git, gh       run as child processes
  └─ one-shot      runs an agent CLI once for a plan or takeaways
        ▲
        │  POST /agent/v1/signal, /agent/v1/usage  (per-session token)
agent CLI in the PTY ──hook──▶ `syncaidync signal` (same binary, tiny HTTP client)
```

## 2. Repo layout

```text
Cargo.toml                    workspace
Cargo.lock                    committed
LICENSE                       MIT
README.md
AGENTS.md                     short rules for agents working in this repo
THIRD_PARTY_NOTICES.md        vendored libraries and their licences
crates/
  syncaidync-core/            pure logic, no I/O (serde, serde_json, sha2 only)
    src/lib.rs
    src/model.rs              Session, Workspace, Blocked, Usage, ToolUse, AgentId, State
    src/signal.rs             Signal enum and the reducer
    src/agents/{mod,claude,codex,pi,cursor,shell}.rs
    src/startup.rs            startup-prompt detection on terminal text
    src/ring.rs               byte ring buffer
    src/diff.rs               unified diff parser
    src/imports.rs            import extraction and resolution
    src/changemap.rs          groups, map, digests, stamp
    src/readplan.rs           prompt builder and reply validator
    src/notes.rs              review data shapes
    src/pulls.rs              PR reference parsing, draft-review payload
    src/takeaways.rs          prompt, reply parser, file merge
    src/transcript.rs         transcript condenser
    src/version.rs            version compare
    src/time.rs               civil date from epoch millis
    src/goal.rs               Goal, checks, rounds, decide
    src/work.rs               Work, Node, Fit, Gate; draft parse; fit and freeze decide
  syncaidync/                 the binary
    build.rs                  rerun-if-changed for ../../web
    src/main.rs               argument parsing, subcommands
    src/config.rs             home, port, key, roots
    src/http/{mod,router,auth,sse,ws,static_files,error,json}.rs
    src/api/{sessions,files,changes,pulls,takeaways,discovery,misc,agent,margins,works}.rs
    src/registry.rs
    src/pty.rs
    src/store.rs              atomic JSON files
    src/workspaces.rs         worktree, folder, scratch
    src/discovery.rs          repo scan, agent history scan
    src/files.rs              tree, read, write with containment
    src/margins.rs            workspace `.syncaidync/margins` sidecar
    src/git.rs  src/gh.rs     child-process helpers
    src/changes.rs            gathers a ChangeSet from a folder or a commit
    src/pulls.rs              pull request list, fetch, draft review
    src/takeaways.rs          destinations, reading transcripts, writing files
    src/works.rs              work graph: draft, start, freeze, gates
    src/oneshot.rs            run an agent once, get text back
    src/hookcli.rs            `signal` and `usage` subcommands
    src/links.rs  src/update.rs  src/markdown.rs  src/ids.rs  src/load.rs
    tests/                    integration tests (start the server on a free port)
web/
  index.html
  favicon.svg
  css/{tokens,base,chrome,board,canvas,dialogs,workspace,files,changes,markdown,pulls}.css
  js/main.js
  js/lib/                     pure modules, no DOM (tested with node --test)
  js/components/              custom elements, one per file
  vendor/xterm/  vendor/codemirror/  vendor/uigradients/
  test/*.test.js
mac/                          Swift wrapper app (WO-19)
scripts/{check.sh,license-check.sh,dev.sh,vendor-xterm.sh,vendor-codemirror.sh,vendor-uigradients.sh}
docs/plan/
```

## 3. Dependencies

These exact crates and features were resolved and checked on 2026-11-17: 65 crates, every one
offers MIT except the approved `unicode-ident` exception. Do not add crates or features.

`crates/syncaidync-core/Cargo.toml`

```toml
[dependencies]
serde = { version = "1", features = ["derive"] }
serde_json = "1"
sha2 = "0.10"
```

`crates/syncaidync/Cargo.toml`

```toml
[dependencies]
syncaidync-core = { path = "../syncaidync-core" }
tokio = { version = "1", features = ["rt-multi-thread", "macros", "net", "io-util", "sync", "time", "process", "signal", "fs"] }
hyper = { version = "1", features = ["http1", "server"] }
hyper-util = { version = "0.1", features = ["tokio"] }
http-body-util = "0.1"
tokio-tungstenite = { version = "0.29", default-features = false, features = ["handshake"] }
futures-util = { version = "0.3", default-features = false, features = ["sink", "std"] }
serde = { version = "1", features = ["derive"] }
serde_json = "1"
pty-process = { version = "0.5", features = ["async"] }
pulldown-cmark = { version = "0.13", default-features = false, features = ["html"] }
include_dir = "0.7"
getrandom = "0.3"
sha2 = "0.10"
libc = "0.2"
```

What we write ourselves instead of pulling a crate: the router, argument parsing, UUIDs (16
random bytes from `getrandom`, version and variant bits set), hex encoding, dates, percent
decoding of query strings, the tiny HTTP client used by `syncaidync signal`, and constant-time
comparison.

There is no TLS and no HTTP client crate. Anything that needs GitHub goes through `gh` or `git`.

## 4. Command line and environment

```text
syncaidync [serve] [--port N] [--no-open] [--parent-pid PID]
syncaidync signal --agent <id>      reads one JSON object on stdin, reports it, exits 0
syncaidync usage  --agent <id>      same, and prints a one-line status for the agent's status bar
syncaidync --version | --help
```

- `serve` is the default. It prints the loopback address and opens the authenticated URL
  in the default browser unless `--no-open` (macOS `open`, Linux `xdg-open`).
  Wrappers using `--no-open` supply their own launch key.
- If the port is taken, exit 1 with: `Port 7717 is in use. Is SyncAiDync already running? Try --port.`
- `--parent-pid`: exit when that process is gone (checked every 2 s). Used by the mac app.
- Ctrl-C or SIGTERM: stop every terminal (section 9.4), save, exit 0.
- `signal` and `usage` never fail loudly: any error is swallowed, the exit code is 0, and they
  give up after 2 seconds. A broken board must never break an agent.

| Variable | Meaning |
|---|---|
| `SYNCAIDYNC_HOME` | Home folder. Default `~/.syncaidync`. |
| `SYNCAIDYNC_PORT` | Port. Default 7717. `--port` wins. |
| `SYNCAIDYNC_KEY` | Launch key to use instead of a random one (the mac app sets this). At least 32 characters. |
| `SYNCAIDYNC_ROOTS` | Colon-separated folders to scan for repos, replacing the defaults. |
| `SYNCAIDYNC_WEB_DIR` | Serve the UI from this folder on disk instead of the embedded copy. For development. |
| `SYNCAIDYNC_DEBUG_SIGNALS` | `1` appends every raw signal payload to `logs/signals.jsonl`. |
| `SYNCAIDYNC_NO_UPDATE_CHECK` | `1` turns off the daily check for a newer release. |
| `SYNCAIDYNC_BIN_CLAUDE`, `_CODEX`, `_PI`, `_CURSOR` | Full path to an agent CLI, instead of searching `PATH`. |
| `SYNCAIDYNC_GOAL_TICK_MS` | How often goal cost and time limits are checked while an agent works (default 15000). For tests. |

Set for every process started inside a session terminal:

| Variable | Value |
|---|---|
| `SYNCAIDYNC` | `1` |
| `SYNCAIDYNC_URL` | `http://127.0.0.1:<port>` |
| `SYNCAIDYNC_SESSION` | the session id |
| `SYNCAIDYNC_SIGNAL_TOKEN` | that session's callback token (not the launch key) |
| `TERM` | `xterm-256color` |
| `COLORTERM` | `truecolor` |
| `CLICOLOR` | `1`, unless the user's environment already sets `CLICOLOR` or `NO_COLOR` |

## 5. Home folder

```text
~/.syncaidync/                 created with mode 0700
  sessions.json                { "version": 1, "sessions": [Session, ...] }
  pulls.json                   { "version": 1, "pulls": [Pull, ...] }
  reviews.json                 { "version": 1, "reviews": { "<key>": Review } }
  config.json                  { "version": 1, "update": { "checked_at": 0, "latest": null } }
  worktrees/<repo-name>/<branch-slug>/
  scratch/<session-id>/
  notes/everywhere.md          takeaways with scope "note"
  logs/<session-id>.log        raw terminal output, capped at 16 MiB (oldest half dropped)
  logs/signals.jsonl           only with SYNCAIDYNC_DEBUG_SIGNALS=1
  goals/<session-id>.json      GoalRecord rounds and check output (WO-21)
  works.json                   { "version": 1, "works": [Work, ...], "settings": WorkSettings } (WO-29+)
  lead.json                    { "version": 1, "settings": LeadSettings, "journal": [Entry, ...], "thread"?: LeadThread } (WO-32+)
  lead/                        the folder the lead's agent runs in, so it finds its conversation again (WO-38a)
  run/<session-id>/            per-session generated files (for example claude-settings.json)
```

- Writes are atomic: write `name.tmp` in the same folder, `fsync`, rename over `name`.
- Saves are debounced: at most one write per file per 250 ms, plus a final write on shutdown.
- A file that fails to parse is renamed to `name.broken-<millis>` and the server starts empty.
  Say so on stderr.
- Callback tokens are not saved. They are made fresh each time a session's process starts.

## 6. Security

1. **Bind:** `127.0.0.1` only. Never `0.0.0.0`.
2. **Host check, every request:** the `Host` header must be `127.0.0.1:<port>`,
   `localhost:<port>` or `[::1]:<port>`. Otherwise 403 `bad_host`.
3. **Launch key:** 32 random bytes as 64 hex characters (or `SYNCAIDYNC_KEY`). Kept in memory.
4. **Getting a cookie:** the UI reads `#key=...` from the URL fragment, immediately removes it
   from the address bar (`history.replaceState`), and calls `POST /api/v1/auth` with
   `{ "key": "..." }`. On a match the server answers 204 with
   `Set-Cookie: syncaidync_<port>=<key>; HttpOnly; SameSite=Strict; Path=/`.
5. **Credential on `/api/v1/*`** (all routes except `POST /api/v1/auth`): the cookie, or
   `Authorization: Bearer <key>`. Otherwise 401 `unauthorized`. Compare in constant time.
6. **Origin check:** for every request that is not `GET`/`HEAD`, and for WebSocket upgrades, an
   `Origin` header, if present, must be `http://127.0.0.1:<port>` or `http://localhost:<port>`.
   Otherwise 403 `bad_origin`.
7. **Agent callbacks** (`/agent/v1/*`): `Authorization: Bearer <signal token>` matching the
   session named in `?session=`. These routes accept nothing else and can only report signals
   and usage for that one session.
8. **Static files** need no credential (they hold no data) but still pass the Host check.
9. **Headers on every HTML response:**
   `Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' ws://127.0.0.1:<port> ws://localhost:<port>; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`
   plus `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer` on everything.
   (`'unsafe-inline'` for styles is needed by the terminal and editor libraries.)
10. **Request bodies** are capped at 4 MiB (413 `too_large`).
11. **Paths from the client** are always relative to a session workspace and go through
    `files.rs` containment (section 11). There is no API that reads an arbitrary path.
12. The key is never logged. Request logging, if any, prints method, path without query, status.

## 7. Data shapes

All JSON is `snake_case`. All times are integer milliseconds since the Unix epoch. `null` means
"not known" or "none"; fields are always present.

### 7.1 Session

```json
{
  "id": "0b9c0c5e-6d0b-4f7e-9a53-3a0f3f1f7c11",
  "title": "Fix the login redirect",
  "agent": "claude",
  "model": null,
  "autonomy": false,
  "prompt": "The login page redirects twice. Find out why.",
  "state": "blocked",
  "blocked": { "kind": "approval", "message": "Bash: rm -rf build" },
  "snoozed": false,
  "archived": false,
  "live": true,
  "exit_code": null,
  "workspace": {
    "kind": "worktree",
    "path": "/Users/me/.syncaidync/worktrees/shop/fix-login-redirect",
    "repo": "/Users/me/code/shop",
    "branch": "dync/fix-login-redirect",
    "base": "main",
    "base_commit": "4f2a9c1e...",
    "owned": true
  },
  "created_at": 1795000000000,
  "updated_at": 1795000050000,
  "state_since": 1795000040000,
  "usage": { "cost_usd": 0.42, "context_pct": 31, "tokens": null },
  "tools": [{ "name": "Bash", "detail": "cargo test", "at": 1795000030000 }],
  "agent_session": "the id the agent CLI uses to resume",
  "transcript": "/Users/me/.claude/projects/.../abc.jsonl",
  "pull": null,
  "goal": null,
  "work": null,
  "node": null
}
```

- `agent`: `claude`, `codex`, `pi`, `cursor`, and `shell` when the dev shell is on.
- `state`: `launching`, `working`, `blocked`, `ready`, `ended`.
- `blocked` is non-null exactly when `state` is `blocked`. `kind`: `approval`, `question`,
  `startup`. `message` may be empty.
- `live`: a terminal process is attached. `ended` implies `live: false`.
- `workspace.kind`: `worktree`, `folder`, `scratch`. `owned` is true when SyncAiDync created the
  folder and may delete it. `repo`, `branch`, `base`, `base_commit` are null when not a git
  repository. `base_commit` is what the Changes tool diffs against: for a worktree, the base
  branch's commit when the worktree was made; for a folder inside a repo, `HEAD` when the
  session was created.
- `tools`: newest last, at most 20. `detail` is at most 160 characters.
- `usage` is null until the agent reports it. `cost_usd` and `context_pct` come from agents
  that report them (Claude). `tokens` is a running sum of per-request token counts (Codex, Pi).
- `pull` is the id of a Pull when the session was started from one.
- `goal` is a Goal (section 7.9) when the session was started with one.
- `work` and `node` are set when the session was spawned from a Work graph (section 7.10).

### 7.2 Meta

```json
{
  "name": "SyncAiDync",
  "version": "0.1.0",
  "home": "/Users/me/.syncaidync",
  "platform": "macos",
  "git": true,
  "gh": true,
  "agents": [
    {
      "id": "claude", "label": "Claude Code", "installed": true, "bin": "/opt/homebrew/bin/claude",
      "observes": "signals", "models": ["opus", "sonnet", "haiku"], "history": true
    }
  ]
}
```

`observes` is `signals` (the agent reports through hooks) or `activity` (state is inferred from
terminal output; the UI shows "approximate" beside the state).

### 7.2a Load

Live process snapshot for the top-bar chip. Not persisted. `agents` sums every live session's
PTY process group (the child is the session leader). Cost stays on each Session's `usage`.

```json
{
  "host": { "cpu_pct": 1.2, "rss_bytes": 67108864 },
  "agents": { "cpu_pct": 38.0, "rss_bytes": 1288490188, "sessions": 2 }
}
```

### 7.3 ChangeSet

```json
{
  "stamp": "sha256 of the raw diff text and the untracked file list",
  "base": { "label": "main", "commit": "4f2a9c1e..." },
  "head": { "label": "dync/fix-login-redirect", "commit": "9e1b...", "dirty": true },
  "truncated": false,
  "files": [
    {
      "path": "src/auth/redirect.ts",
      "old_path": null,
      "status": "modified",
      "binary": false,
      "added": 12,
      "removed": 3,
      "group": "packages/web",
      "language": "typescript",
      "digest": "sha256 of this file's hunk lines",
      "hunks": [
        {
          "id": "src/auth/redirect.ts#a1b2c3d4",
          "old_start": 10, "old_lines": 8, "new_start": 10, "new_lines": 17,
          "heading": "export function redirectAfterLogin(",
          "lines": [
            { "kind": "context", "old": 10, "new": 10, "text": "  const next = params.get('next');" },
            { "kind": "remove",  "old": 11, "new": null, "text": "  return go(next);" },
            { "kind": "add",     "old": null, "new": 11, "text": "  return go(safe(next));" }
          ]
        }
      ]
    }
  ],
  "groups": [{ "name": "packages/web", "manifest": "package.json", "files": ["src/auth/redirect.ts"] }],
  "map": {
    "nodes": [
      { "path": "src/auth/redirect.ts", "changed": true },
      { "path": "src/pages/login.tsx", "changed": false }
    ],
    "edges": [{ "from": "src/pages/login.tsx", "to": "src/auth/redirect.ts" }]
  }
}
```

- `status`: `added`, `modified`, `deleted`, `renamed`.
- A file is identified by `path`. A hunk id is `<path>#<first 8 hex of sha256 of its lines>`; if
  two hunks in a file collide, the later one gets `-2`, `-3`. This keeps notes and plans attached
  across refreshes when a hunk did not change.
- An edge `from → to` means "`from` imports `to`".
- `truncated` is true when a limit in section 12 cut something off.

### 7.4 Review

One per session (`s:<session id>`) or pull (`p:<pull id>`).

```json
{
  "reviewed": { "src/auth/redirect.ts": "<file digest when it was ticked>" },
  "notes": [
    {
      "id": "uuid", "path": "src/auth/redirect.ts", "side": "new", "start": 11, "end": 11,
      "quote": "  return go(safe(next));", "text": "What does safe() do with an absolute URL?",
      "sent": false, "created_at": 1795000060000
    }
  ],
  "overall": "",
  "plan": null,
  "updated_at": 1795000060000
}
```

- A file counts as reviewed only while its current `digest` equals the stored one.
- A note with `path: null` is not possible; the overall note is `overall`. A file-level note has
  `start: null`, `end: null`, `side: "new"`, `quote: ""`.
- `plan` is a ReadPlan or null. The UI never writes `plan`; only the plan endpoint does.

### 7.5 ReadPlan

```json
{
  "stamp": "the ChangeSet stamp it was made for",
  "agent": "claude", "model": null, "created_at": 1795000070000,
  "summary": "One paragraph on what this change does.",
  "checkpoints": [
    {
      "id": "c1", "title": "Redirect target is now validated",
      "why": "This is the behaviour change everything else supports.",
      "look_for": ["Absolute URLs", "Empty next parameter"],
      "hunks": ["src/auth/redirect.ts#a1b2c3d4"]
    }
  ]
}
```

### 7.6 Pull

```json
{
  "id": "uuid", "owner": "cfcomputing", "repo": "shop", "number": 123,
  "url": "https://github.com/cfcomputing/shop/pull/123",
  "title": "Validate the redirect target", "author": "octocat",
  "body_html": "<p>sanitized HTML made by the server from the PR's markdown</p>",
  "state": "open", "draft": false,
  "base_ref": "main", "head_ref": "fix/redirect",
  "base_commit": "merge-base sha", "head_commit": "sha",
  "clone": "/Users/me/code/shop",
  "status": "active", "session": null,
  "added_at": 1795000000000, "fetched_at": 1795000000000,
  "progress": { "files": 12, "reviewed": 4 }
}
```

`state`: `open`, `closed`, `merged`. `status`: `active`, `done`.

### 7.7 Takeaway

```json
{ "title": "Run the migration check before pushing", "body": "One short paragraph.", "scope": "project" }
```

`scope`: `everywhere`, `project`, `note`.

On disk a takeaway is one line under `## Takeaways (SyncAiDync)`:

```text
- **Title**: body _(2026-12-31, from “the session or work title”, until 2027-06-29)_
```

- `until` is 180 days after it was saved. After that day new sessions no longer get it, but the
  line stays in the file, where the agent CLI that owns the file still reads it. Saving a takeaway
  with the same title moves the dates on and keeps the text. A line with no `until` is kept for
  good.
- An agent's first prompt (never a shell's, never on resume, never one starting with `/` or `!`)
  ends with up to 8 saved takeaways, at most 3,000 characters, fenced and labelled as notes: those
  sharing the most words with the prompt first, then the repository's, then the newest. They come
  from every agent's files, less the ones this agent reads by itself where it starts. A session
  with no first prompt gets none.

### 7.8 Errors

Every non-2xx JSON response:

```json
{ "error": { "code": "not_found", "message": "No session with that id." } }
```

Codes: `bad_request` 400, `unauthorized` 401, `bad_host` 403, `bad_origin` 403, `forbidden` 403,
`not_found` 404, `conflict` 409, `stale` 409, `too_large` 413, `unprocessable` 422,
`unavailable` 503 (a needed CLI is missing or signed out), `internal` 500. `message` is a full
sentence a person can act on.

### 7.9 Goal

```json
{
  "text": "The login page redirects exactly once",
  "criteria": [{ "id": "k1", "text": "Signing in lands on the dashboard after one redirect" }],
  "checks": [
    {
      "id": "c1", "criterion": "k1", "title": "Login flow test", "kind": "command",
      "stage": "quick", "command": "cargo test --test login", "guards": ["tests/login.rs"],
      "timeout_s": 300,
      "why": "Drives the real sign-in and counts redirects.",
      "done": false,
      "last": { "passed": false, "exit_code": 1, "timed_out": false, "tampered": false, "skipped": false, "duration_ms": 4200, "at": 1795000060000 }
    }
  ],
  "limits": { "rounds": 3, "cost_usd": 5.0, "minutes": 60 },
  "baseline_on": true,
  "baseline": [{ "check": "c1", "passed": false }],
  "reviewer": { "on": true, "agent": "claude", "model": "fable" },
  "verdict": null,
  "status": "working",
  "paused": null,
  "round": 1,
  "running": null,
  "cost_at_start": 0.0,
  "working_ms": 120000,
  "started_at": 1795000000000,
  "report": null
}
```

- `kind`: `command`, `manual`. `command` is null for `manual`; its `title` is the instruction.
- `stage`: `quick` (tests, build, lint) or `full` (an end-to-end run). Full checks run only when
  every quick check passed in that round; otherwise their result is `skipped`.
  `done` matters only for `manual`.
- `guards` are workspace-relative paths (files or folders). Their hashes are kept on the server
  and are not part of this shape.
- `last` is null until the check has run. `tampered` means a guarded path changed since the goal
  started or since the change was accepted.
- `limits.cost_usd` and `limits.minutes` may be null (no limit). `minutes` counts only time in
  `working`.
- `status`: `baseline`, `working`, `checking`, `reviewing`, `paused`, `met`, `dropped`.
- `running` is the id of the check running now, or null.
- `reviewer.on` adds a reviewer: once every command check passes, a one-shot run of
  `reviewer.agent` (default: the session's agent) with `reviewer.model` reads the goal, the diff
  and the evidence. `verdict` is its last answer: `{ approved, concerns: [text], round, at }`.
  Concerns go back to the agent as a round.
- Manual checks and the keeper: with the `keeper` work setting on and the session an agent (not
  a shell), a goal whose command checks pass with manual checks left does not pause for you.
  The agent gets a round listing them and the command to confirm each one,
  `'<syncaidync>' confirm <check id> '<what you ran and saw>'`, which posts to
  `/agent/v1/confirm` with its own token. That sets the check's `claim`:
  `{ evidence, at, rejected }`. Once every manual check left has a claim that was not turned
  down, a one-shot run (the reviewer's agent and model, default the session's agent) reads the
  goal, the claims and the end of the agent's terminal, and rules on each: `{"checks":[{"id",
  "accepted", "why"}]}`. Accepted checks become `done` with `ticked_by: "keeper"`; turned-down
  claims keep the reason in `rejected` and go back to the agent as a round. With no round left,
  or when the keeper cannot run, the goal pauses for you with `manual` as before. A claim made
  while the goal is paused for its manual checks goes straight to the keeper. Keep going on such
  a pause asks the agent. `ticked_by` is `person` when you ticked the check. Both fields are left
  out when unset.
- `paused` is non-null exactly when `status` is `paused`:
  `{ "reason": "rounds", "message": "2 of 5 checks still fail after 3 rounds." }`. `reason`:
  `rounds`, `cost`, `time`, `guard`, `manual`, `ended`, `review` (the reviewer could not run).
- `baseline` is empty when `baseline_on` is false or before it has run.
- `report` is null until the goal is met, then the finish report:
  `{ state, at, round, files: [{ path, status, added, removed }], more_files, summary,
  concerns: [text], commit_message, error, committed }`. `state`: `writing` (the facts are in,
  the summary is coming from a one-shot run of the session's agent that reads the diff and the
  transcript), `ready`, `failed` (`error` says why; `commit_message` falls back to one built from
  the goal). `files` leaves out the workspace's `.syncaidync/` sidecar and lists at most 200;
  `more_files` counts the rest. `committed` is the short hash once Commit ran, or the agent's
  own last commit when it committed everything itself. `merged` is the merge commit's short
  hash after Merge. Keep working clears the report.

GoalRecord (`GET /sessions/{id}/goal`): `{ "goal": Goal, "rounds": [{ "round": 1, "at": 0,
"results": [{ "check": "c1", "passed": false, "exit_code": 1, "timed_out": false, "tampered":
false, "skipped": false, "duration_ms": 4200, "changed": [], "created": [], "output": "…" }] }] }`:
the baseline (round 0) and the last 10 rounds, oldest first. `changed` lists the guarded paths
that changed; `created` those of them that did not exist when the goal started. A round re-run
after accepting a guard replaces that round.
`output` keeps the last 16 KiB.

### 7.10 Work

A multi-node effort. Edges are the `depends_on` lists on nodes (never stored twice).

```json
{
  "id": "a1b2c3d4-…",
  "title": "Fix webhook double-credit and audit ledger",
  "prompt": "Issue #1047: …",
  "status": "running",
  "autonomy": false,
  "workspace": {
    "kind": "worktree",
    "repo": "/Users/me/code/shop",
    "base": "main"
  },
  "nodes": [
    {
      "id": "n1",
      "title": "Fix webhook idempotency",
      "kind": "fix",
      "brief": "Patch billing/webhooks.py and add a concurrency test.",
      "depends_on": [],
      "fit": { "agent": "claude", "model": null },
      "goal": {
        "text": "Webhook retries no longer double-credit",
        "criteria": [{ "id": "k1", "text": "Concurrency test fails on main and passes after the patch" }],
        "checks": [],
        "limits": { "rounds": 3, "cost_usd": null, "minutes": null },
        "baseline_on": true,
        "reviewer": { "on": false, "agent": null, "model": null }
      },
      "session": null,
      "status": "working",
      "frozen": null,
      "gate": null
    }
  ],
  "gates": [],
  "merged_at": null,
  "upgrades": [],
  "created_at": 1795000000000,
  "updated_at": 1795000050000
}
```

- `status`: `drafting`, `running`, `gated`, `done`, `dropped`. A `drafting` work (WO-41) is saved
  and can be edited; it has no sessions, its nodes stay `waiting`, and removing a node leaves no
  record. Start makes it `running`. Works from `POST /works` start as `running`.
- `merged_at` is set after a successful Merge into base (manual or Settings auto-merge).
  Auto-merge runs on the server when a worktree work becomes `done` with `auto_merge_when_done`
  on; it is tried once per work per run and skipped (with a `work_notice`) when blocked.
- `upgrades` (Takeaways, 7.7; left out when empty) are suggested by one agent run when a work
  becomes `done` with `suggest_upgrades` on. They wait there until saved or dismissed; nothing is
  written to a file before that. A `work_notice` says they are ready, or why the run failed.
- A `failed` node whose own session is resumed goes back to `working`. At startup, a `working`
  or `ready` node whose session ended with the last run is marked `failed`.
- Node `kind`: `fix`, `audit`, `docs`, `review`, `other`.
- Where nodes run: a `worktree` work gives each node its own worktree and branch, so nodes
  whose dependencies are frozen run side by side. A `folder` work runs every node in the folder
  itself, on whatever is checked out (git or not), one node at a time: a node becomes `ready`
  only when no other node is `ready` or `working`, the first in graph order. A `scratch` work
  gives each node its own scratch folder.
- A node's session starts with a prompt for its own step: "YOUR STEP" (its brief, or its
  goal), the work's prompt marked as context only, the other nodes (id, title, done, running,
  failed or comes later, and goal) as not its job, and the finish-report summary of each frozen
  node under "WHAT FINISHED STEPS FOUND", then the goal brief.
- Each node's session runs with `autonomy` when the work's own `autonomy` or the `autonomy`
  work setting is on.
- Codex sessions have no hooks for approvals: while Codex titles its terminal "Action
  Required" the session is `blocked` with kind `approval`, and it goes back to `working` once
  the title moves on.
- Node `status`: `waiting`, `ready`, `working`, `frozen`, `failed`, `dropped`.
- `fit.agent` is an AgentId (`claude`, `codex`, `pi`, `cursor`); never `shell` for a work node.
- `goal` on a node is the NewGoal payload used when the session starts (same fields as
  NewSession's `goal`). Empty `checks` is allowed at draft time; Start requires every node to
  have at least one criterion and SyncAiDync may leave checks empty only when the person will
  rely on the node's brief — prefer at least one check. Validation: 1–12 nodes; each id unique;
  `depends_on` names existing ids and forms a DAG (no cycles); title 1–80; brief ≤ 500.
- `frozen` when status is `frozen`: `{ at, fingerprint, paths: [rel] }`. `fingerprint` is the
  tip commit sha when known, else a sha256 of the sorted `path NUL` list. When the changed paths
  cannot be known (a workspace without git), `paths` is empty and the gate is `cleanup`, never
  `one_click`.
- Worktree nodes get the branch `dync/<work-slug>-<6 hex of the work id>/<node-id>`; a retried
  node whose old branch still exists gets `-2`, `-3`, … appended.
- `gate` on a node after freeze (before accept): `{ class, paths, accepted: false, at }`.
  `class`: `one_click`, `cleanup`, `no_undo`. Accepted gates keep `accepted: true`.
- `gates` on the work is the list of pending (not yet accepted) gates: `{ node, class, paths, at }`.
- Default path globs for `classify_gate` (first match wins, highest severity):
  - `no_undo`: `migrations/**`, `**/migrations/**`, `infra/**`, `**/terraform/**`,
    `**/refunds.*`, `.env*`
  - `cleanup`: `src/**`, `lib/**`, `crates/**`, `app/**`, `billing/**`, `auth/**`,
    `schemas/**`, `*.rs`, `*.py`, `*.go`, `*.ts`, `*.js`
  - else `one_click`

Work decide rules (pure):

1. A node with every `depends_on` frozen (or empty) and status `waiting` becomes `ready`.
2. Spawning a session moves it to `working` and sets `session`.
3. On goal met: freeze (set `frozen`, status `frozen`), run `classify_gate` on `paths`;
   `one_click` is auto-accepted; `cleanup` and `no_undo` append to `gates`. With the
   `auto_accept_cleanup` work setting on, the server accepts `cleanup` gates as they appear;
   `no_undo` always waits for a person.
4. Freezing never unfreezes other nodes. A failed or dropped node does not reopen frozen ones.
5. Work `status` is `done` when every node is `frozen` or `dropped` and `gates` is empty;
   `gated` when `gates` is non-empty and no node is still `waiting`/`ready`/`working` (or when
   every remaining non-frozen node is blocked only on gates — v1: `gated` whenever `gates` is
   non-empty and nothing is `working`/`ready`); otherwise `running` while active; `dropped`
   after Drop.

### 7.11 Journal (WO-32)

```json
{
  "id": "uuid",
  "at": 1797300000000,
  "kind": "event",
  "text": "Node “Write CSV serializer” met its goal and froze.",
  "refs": { "work": "uuid", "node": "n2", "session": "uuid" },
  "pinned": false,
  "edited_at": null,
  "turn": null
}
```

- `kind`: `message` (you asked the lead), `reply` (the lead answered), `action` (the lead did
  something, with its outcome), `event` (something happened in a work), `note` (written by you
  or the lead).
- `text` is 1–4000 characters after trimming. Editing text sets `edited_at`; pinning alone does
  not. Pinned entries are never trimmed.
- Past 5000 entries the oldest unpinned `event` entries are dropped first, then the oldest
  unpinned entries of any kind.
- Works write `event` entries on every stored change, by comparing the work before and after:
  work started; node started, added, dropped, frozen, failed, working again, or to be retried;
  gate raised (with class and path count) or accepted; work gated, done, dropped or merged.
- LeadSettings: `{ agent, model, workspace, follow_up, max_auto_turns_per_hour }`, defaults
  `claude`, null, scratch, true, 12. `agent` is never `shell`; the hourly cap is at most 120.

### 7.12 Lead turn

**Who hears of a block first.** When a session in a work asks a question or for an approval, or a node
waits at a cleanup gate the lead may accept, and follow-ups are on, the lead holds it: the page counts and alerts it only once the lead lets go, 1.5 s after its turn or
after 120 s at most. With follow-ups off, at the hourly cap, or after a restart it is yours at
once. Approvals and gates use at most half of the hourly cap. An answer or refusal from the lead
reaches only the prompt it was shown. What the lead asks in that turn carries the session's refs, so
its card shows it as the lead's advice.

A question from the lead is open until its entry is `closed`: you answered it (`answers` names
it, or it was the only open one), dismissed it, or the session it is about moved on.

**Folder questions.** `ask_user` with `folder: true` asks where to work. Its entry carries
`folder_for`, the request it came from (at most 8000 characters), so the conversation and the ask
card can show the folder picker, after a reload or a restart too. In such a turn a `start_work`
that names no workspace does not run. Answer with `POST /lead/ask { answers, workspace }`; `text`
may be left out. The workspace is checked first: a bad one is a 400 and the question stays open.
The turn's input is then the original request plus the pick, which every `start_work` of the turn
uses. If that turn fails, or a graph it
asked for cannot be drawn, the question opens again. Words typed in the conversation answer it too;
the picker sent with them stays a default.

**Paths.** Before a graph is drawn the workspace must pass the checks that starting a node
applies: a full path (`/` or `~/`) to a folder that exists and, for a worktree, a git repository
in which the base resolves. A bare name in place of the path is looked up among the repositories
`GET /repos` finds; exactly one must match. When a `start_work` fails these checks, its `action`
entry says why and a folder question for the request follows (at most one a turn).

`POST /lead/ask` writes a `message` entry with a new turn id and returns 202 at once. An optional
`workspace` (the Where picker in Ask: worktree, folder or scratch) is the default for that
turn; follow-up turns never carry one. A `start_work` runs in, first match wins: the folder you
picked to answer a folder question; the workspace the lead names, because the message or the
journal does; the picker's; the default from Settings. An optional `about { work?, node?, session? }` says what the driver points at; ids
must be on the board (a node needs its work; a session alone gets its work and node filled in),
each at most 64 characters. They are stored as the message's `refs`, and the prompt gains an
ABOUT line naming them with titles before the message. Messages always go to the lead, never
straight into a session's terminal. The turn runs in the background, one at a time (later asks wait). It is one one-shot
run of the lead's agent with this prompt:

1. Fixed rules and the action shapes below.
2. Journal: every pinned entry, then the newest others up to 24 000 characters, oldest first.
   The turn's own message is not repeated here.
3. State (JSON): works that are not dropped (newest 20) with each node's id, title, status,
   session, the class of its gate and how often the lead retried it, and while the work runs its
   goal, agent, why its goal paused and its finish report, and where each work runs (`runs_in`); titles of graphs being drawn; sessions that are not archived (most recently changed
   40) with state, live, blocked kind, whether a goal is met, and work/node; installed agents.
4. ABOUT, when the driver points at something: its titles and ids.
5. The message.

**Ongoing conversation (WO-38a).** When the lead's agent can keep a conversation across print
runs (`Adapter::lead_plan`: claude with `--session-id` then `--resume`, pi with `--session-id`;
still no tools), turns run in `~/.syncaidync/lead/` and continue one conversation, recorded as
`LeadThread { agent, id, turns, started_at, last_at }` in `lead.json`. The first turn of a
conversation sends the prompt above. Later turns send only: a one-line reminder of the reply
shape, the workspace line, the action, event and note entries written since the last turn
started (up to 24 000 characters, newest kept), the state, ABOUT and the message. If continuing
fails, the same turn starts a new conversation with the full prompt. A conversation ends after
60 turns, when the lead's agent changes, or on `DELETE /lead/thread`. Other agents (codex,
cursor) send the full prompt every turn.

The answer must hold one JSON object `{ reply, actions: [Action] }`; unknown action types or
fields are refused. At most 6 actions run, at most 2 of them `start_work`. Core checks each
action against the state the lead was shown before the server runs it through the same code as
the board:

| Action | Allowed when | Runs |
|---|---|---|
| `start_work { prompt, title?, workspace? }` | prompt 1–20 000 chars | Draft graph in the given or default workspace (autonomy off), apart from the turn, at most 3 at a time. The action entry is written when it is done. One node starts right away; more are saved as a `drafting` work that waits for Start |
| `add_node { work, title, kind?, goal, done_when?, depends_on?, agent? }` | work drafting, running or gated, not merged; deps exist and are not dropped; agent installed | Add node (next free `nN`, 3 rounds) |
| `edit_node { work, node, title?, kind?, goal?, done_when?, depends_on?, agent? }` | work drafting | Change the node |
| `drop_node { work, node }` | work drafting | Remove the node |
| `start_draft { work }` | work drafting | Start it |
| `answer { session, answers }` | session live and Blocked on a question | One string per question: an option's label, or words |
| `send { session, text }` | session live and Ready, or Blocked on a question | Type the text and submit |
| `more { session, text }` | session live with a met goal | Keep working… |
| `refuse { session, text }` | session live and Blocked on an approval that can be answered from outside | Refuse it and type what to do instead |
| `accept { work, node }` | cleanup gate with known paths; the goal is met and every command check passed (at least one), read again on the server | Accept the gate |
| `retry { work, node }` | node failed; at most 2 times by itself since your last retry | Retry |
| `adopt { session }` | session has no work | Make it a work (§7.13) |
| `ask_user { question, folder? }` | non-empty | Nothing; recorded. `folder: true` asks where to work |
| `note { text, pinned? }` | 1–4000 chars | A `note` entry |

A drafted work changes or starts only in a turn a `message` began; in a turn the lead takes by
itself those actions are refused. After a graph action the works part of the state is read again,
so a later action in the same turn can use a node an earlier one added.

The lead cannot accept gates, merge, push, drop, or turn on autonomy (only your `autonomy` work
setting does that). Its reply becomes a
`reply` entry; each action becomes an `action` entry with its outcome ("— not done: why" when
refused or failed), all carrying the turn id. If the run fails or the answer cannot be read, a
`reply` entry says so and nothing runs. `lead_turn` SSE says when a turn starts and ends.

An `ask_user` action writes an `action` entry whose text is the question and which carries
`question: true` (the field is left out when false). A question is open until a later
`message` entry exists; open questions count in Your move.

Follow-ups (WO-35). With `follow_up` on, the lead starts a turn by itself, with no `message`
entry, when:

- a node fails (its `event` entry carries the work's events' follow-up flag), or
- a live session that belongs to a work becomes Blocked on a question; the server writes an
  `event` entry "Session “T” asks: …" (first 240 characters), once per session and block, or
- a live session that belongs to a work has its goal pause for any reason but `ended` (most
  often `manual`: every command check passes and manual checks are left). The `event` entry
  reads "Node “T” finished its turn and waits for you to tick N checks: …" (or "Node “T”
  paused and waits for you: …"), once per session, goal and round. The lead cannot tick checks
  or freeze, so its input asks it to tell you what to look at with `ask_user`.

Results. When a work turns `done`, the lead starts a turn by itself whether or not
`follow_up` is on (it still counts toward `max_auto_turns_per_hour`). Its input is the work's
prompt and each node's finish-report summary; it answers in a `reply` entry whose
`refs.work` is the work, leading with the outcome, then the facts that matter, then what is
left for the person.

The triggering entry gets the new turn's id. The turn's input says no one wrote it, fences the
agent's own words, and asks the lead to answer from the journal or ask you. At most
`max_auto_turns_per_hour` such turns run per rolling hour; past that, one `event` entry per
hour says a follow-up was skipped. Failures found by the startup check never start one.

The keeper. With the `keeper` work setting on (the default), a one-shot run of the lead's agent
and model looks at a work's graph, before the lead's follow-up when there is one, when:

- a node fails, or its goal pauses for any reason but `ended` or `manual`; it reads the reason
  and the last 8 KB of the node's terminal, or
- a node freezes while the work still has `waiting` or `ready` nodes.

It may reply with up to 4 fixes: `add_node { title, node_kind, goal, done_when, depends_on,
before, agent }` (`before` lists nodes that must now also wait for the new one), `edit_node
{ node, goal, done_when }` and `rewire { node, depends_on }`, the last two only for `waiting`,
`ready` or `failed` nodes. It cannot talk to agents, tick checks, accept gates, retry, drop or
merge. The fixes to one work are made in one change. The journal gets a `note` "Keeper: …"
with its reply, an `action` entry per fix ("Keeper added node “T” to “W”: n4, claude", or "Keeper
did not apply a fix (…): why"), and an `event` for each fix it could not read. A reply with no
fixes writes nothing. At most one run per work at a time and 8 per work per rolling hour. The
lead's prompt says the keeper exists so it does not redo its fixes.

### 7.13 Adopting a session

`POST /sessions/{id}/adopt` makes a plain agent session (not a shell, not in a work) into a
work with one node `n1` whose `session` is that session; the session gets `work` and `node`.
Title and prompt come from the session; the workspace maps worktree → `worktree { repo, base }`
(folder when the repo is unknown), folder → `folder`, scratch → `scratch`; fit is the
session's agent and model. The session's goal becomes the node's goal; without one the goal is
the title with the criterion "You say it is done." A live session's node is working (already
met: frozen at once), an ended one's failed. Nothing is spawned.

## 8. HTTP API

Base path `/api/v1`. JSON in, JSON out, unless noted. `{id}` is a session id, `{pid}` a pull id.

### Auth and basics

| Method and path | Body | Returns |
|---|---|---|
| `POST /auth` | `{ key }` | 204 and the cookie, or 401 |
| `GET /auth` | | 204 if the cookie is good, else 401 |
| `GET /meta` | | Meta |
| `GET /stream` | | Server-sent events (section 9.1) |
| `GET /update` | | `{ current, latest, newer, command }` (`latest` may be null) |
| `GET /load` | | Load (live process CPU and memory; not stored) |
| `POST /markdown` | `{ text, source_lines? }` | `{ html }` — sanitized, no session media rewrite; optional `data-source-line` on blocks |

### Sessions

| Method and path | Body | Returns |
|---|---|---|
| `GET /sessions` | | `{ sessions: [Session] }` |
| `POST /sessions` | NewSession (below) | 201 Session |
| `DELETE /sessions/{id}?workspace=keep\|remove` | | 204 |
| `POST /sessions/{id}/resume` | | Session |
| `POST /sessions/{id}/stop` | | Session |
| `POST /sessions/{id}/archive` | `{ archived: bool }` | Session. Archive requires an ended session. Restore before resuming. |
| `POST /sessions/{id}/snooze` | `{ snoozed: bool }` | Session |
| `POST /sessions/{id}/title` | `{ title }` (1–120 chars after trim) | Session |
| `POST /sessions/{id}/send` | `{ text, submit: bool }` | 204; 409 if not live. Submitted text answers a single question with options; with several questions, 409 |
| `POST /sessions/{id}/answer` | `{ since, message, answers: [{ choices, text }] }` or `{ since, message, approve, text? }` | 204. `since` is the session's `state_since` and `message` the `blocked.request` (or `blocked.message`) you saw; 409 when the session moved on, 400 when the answer does not fit |
| `GET /sessions/{id}/terminal[?mode=view]` | | WebSocket (section 9.2) |
| `GET /sessions/{id}/links` | | `{ repo_url, branch_url, pull: { number, url, state } \| null }` (any may be null) |
| `GET /sessions/{id}/removal` | | `{ owned, dirty, unpushed, path }`, for the remove dialog |

NewSession:

```json
{
  "agent": "claude", "model": null, "title": null, "prompt": null, "autonomy": false,
  "workspace": { "kind": "worktree", "repo": "/Users/me/code/shop", "base": "main", "branch": "dync/fix-login-redirect" }
}
```

`workspace` is one of `{ kind: "worktree", repo, base, branch }`, `{ kind: "folder", path, create? }`,
`{ kind: "scratch" }`. With `create: true` a missing folder is made first: one folder, inside one
that exists, never in `.git`. It is not `owned`, so removing the session never deletes it.

NewSession may also carry `goal`: `{ text, criteria: [{ id, text }], checks: [{ id, criterion,
title, kind, stage, command, guards, timeout_s, why }], limits, baseline_on, reviewer }`. The
server fills in the rest of the Goal. With `baseline_on`, the response comes back with
`live: false` and `goal.status: "baseline"`; the agent starts once the checks have run.

### Goals

| Method and path | Body | Returns |
|---|---|---|
| `POST /goals/draft` | `{ agent, model, text, criteria, answers: [{ question, answer }], workspace }` (`workspace` as in NewSession) | `{ checks, questions, missing_guards }`: `missing_guards` are guarded paths that do not exist in the workspace (for a worktree: at the base) |
| `GET /sessions/{id}/goal` | | GoalRecord |
| `POST /sessions/{id}/goal/run` | | Session; 409 while checking |
| `POST /sessions/{id}/goal/continue` | `{ limits }` | Session; 422 if the paused reason still holds |
| `POST /sessions/{id}/goal/accept` | `{ check }`, or `{}` for every flagged check | Session; 409 when nothing is flagged. Clearing the last flag on a goal paused for `guard` re-runs that round's checks and carries on |
| `POST /sessions/{id}/goal/manual` | `{ check, done }` | Session |
| `POST /sessions/{id}/goal/drop` | | Session |
| `POST /sessions/{id}/goal/report` | | Session; writes the finish report again. 409 unless met, or while writing |
| `GET /sessions/{id}/goal/commit` | | `{ branch, workspace, files }`: what Commit would take in. 409 unless met; 422 outside git |
| `POST /sessions/{id}/goal/commit` | `{ message }` | Session with `report.committed`. Runs `git add -A -- <files>` then `git commit -m <message> -- <files>` on the uncommitted paths (tracked changes against HEAD and untracked files, never `.syncaidync/`). 409 when there is nothing to commit. Never pushes |
| `GET /sessions/{id}/goal/merge` | | `{ repo, base, branch, commits, uncommitted, checked_out, blocked }` for a worktree session; `blocked` is a sentence when the merge cannot run (uncommitted files in the worktree, nothing to merge, the repository folder on another branch, or uncommitted changes to tracked files there). 422 for other workspaces |
| `POST /sessions/{id}/goal/merge` | | Session with `report.merged`. Runs `git merge --no-ff -m "Merge <branch>…" <branch>` in the repository folder; a conflict is aborted and reported (422). 409 when blocked. Never pushes |
| `POST /sessions/{id}/goal/more` | `{ text, rounds }` | Session; sends `text` to the agent and sets the goal back to `working` with `limits.rounds = rounds` (default: rounds used + 2, at most 10). 409 unless met; 422 if the session is not live |

All goal routes on a session without a goal → 404.

### Works

| Method and path | Body | Returns |
|---|---|---|
| `GET /works` | | `{ works: [Work] }` |
| `POST /works/draft` | `{ agent, model, prompt, workspace }` (`workspace` as in NewSession; `agent`/`model` for the planner one-shot) | `{ title, nodes }` draft (not persisted); nodes include fit clamped to installed agents |
| `POST /works` | `{ title, prompt, autonomy, workspace, nodes }` | 201 Work (`running`); starts ready nodes as sessions |
| `GET /works/settings` | | WorkSettings `{ auto_accept_cleanup, auto_merge_when_done, autonomy, keeper, suggest_upgrades }` (the first two default false; `suggest_upgrades` defaults true, see 7.10; `keeper` defaults true, see 7.9 and the keeper below; `autonomy` defaults true: every node starts with its agent's skip-approvals flag, in every work, unless you turn it off; a work's own `autonomy` still turns it on for that work) |
| `PUT /works/settings` | WorkSettings (`auto_accept_cleanup` and `auto_merge_when_done` required; `autonomy`, `keeper` and `suggest_upgrades` kept when left out) | WorkSettings; applied to every work at once (waiting cleanup gates clear, finished works merge) |
| `GET /works/{id}` | | Work |
| `POST /works/{id}/accept` | `{ node }` | Work; accepts that node's pending gate; may unlock `done` |
| `POST /works/{id}/retry` | `{ node }` | Work; failed node → waiting/ready and spawn again |
| `POST /works/{id}/freeze` | `{ node }` | Work; a working node frozen because you say it is done, then ready nodes start (422 if not working) |
| `POST /sessions/{id}/adopt` | | 201 Work: the plain session as node `n1` of a new work (§7.13) |
| `POST /works/{id}/start` | | Work (`running`); starts a drafted work. 422 when it already started, a node has no goal, or no node could start (it stays a draft) |
| `PATCH /works/{id}/nodes/{node}` | `{ title?, kind?, agent?, goal?, done_when?, brief?, depends_on? }` (at least one) | Work; changes a waiting/ready/failed node, all of it or nothing. An unchanged `done_when` line keeps its checks; a new `goal` with no `brief` becomes the brief; a new `agent` clears the model |
| `POST /works/{id}/nodes` | `{ node }` | Work; add a waiting node to a drafting/running/gated/done work; may spawn (never while drafting) |
| `POST /works/{id}/nodes/drop` | `{ node }` | Work; drop a waiting/ready/failed node (not working/frozen) |
| `POST /works/{id}/nodes/deps` | `{ node, depends_on }` | Work; rewire edges for a waiting/ready/failed node |
| `POST /works/{id}/drop` | | Work (`dropped`); drops unfinished node goals |
| `POST /works/{id}/lessons/suggest` | `{ agent, model }` | `{ takeaways }` — Stage 7 upgrades from the work summary |
| `POST /works/{id}/lessons/save` | `{ takeaways }` | `{ written }` — same destinations as session takeaways |
| `POST /works/{id}/lessons/dismiss` | | Work with no `upgrades`; saving clears them too |
| `GET /works/{id}/merge` | | `{ repo, base, branches, blocked }` for frozen worktree nodes; 422 if not `done` |
| `POST /works/{id}/merge` | | `{ repo, base, merged }` — merges each branch into base (`--no-ff`); never pushes |
| `DELETE /works/{id}` | | 204; removes the work record (sessions stay unless removed separately) |
| `GET /lead` | | `{ version, settings, journal: [Entry], thinking, holding, planning, thread: { turns, started_at } \| null }` (journal oldest first) |
| `POST /lead/ask` | `{ text, workspace?, about?, answers? }` | 202 `{ turn }` (§7.12); 409 when `answers` is settled; 400 when a picked workspace has no path, when one that answers a folder question cannot be used, or when `about` names something not on the board |
| `POST /lead/journal` | `{ text, pinned?, refs? }` | 201 Entry (`note`) |
| `PATCH /lead/journal/{id}` | `{ text?, pinned? }` (at least one) | Entry |
| `DELETE /lead/journal/{id}` | | 204 |
| `POST /lead/journal/{id}/dismiss` | | 204; closes a question from the lead. 409 when it is already closed |
| `PUT /lead/settings` | LeadSettings | LeadSettings |
| `DELETE /lead/thread` | | 200 `{ thread: null }`; the next turn starts a new conversation and an event says so |

Starting a work creates one session per initially ready node with that node's fit and goal,
`work`/`node` set on the Session. Further nodes start when their dependencies freeze (server
hook on goal `met`).

### Files (session workspace only)

| Method and path | Body | Returns |
|---|---|---|
| `GET /sessions/{id}/tree?path=<rel>` | | `{ path, entries: [{ name, kind, size, ignored }], truncated }`, one level, folders first, then by name |
| `GET /sessions/{id}/find?q=<text>` | | `{ paths: [rel], truncated }`, up to 200 matches |
| `GET /sessions/{id}/file?path=<rel>` | | `{ path, text, revision, size }` |
| `PUT /sessions/{id}/file` | `{ path, text, revision, force }` | `{ revision }`, or 409 `stale` |
| `POST /sessions/{id}/markdown` | `{ text, base_path, source_lines? }` (`base_path` may be null) | `{ html }` sanitized for the page; optional `data-source-line` on blocks |
| `GET /sessions/{id}/media?path=<rel>` | | image bytes (`png`, `jpeg`, `gif`, `webp`, `svg`); at most 2 MiB |

`kind` is `dir`, `file` or `link`. `revision` is the sha256 of the bytes on disk. Markdown
rendering uses section 14; when `base_path` is set, relative **image** URLs are rewritten to the
session media route. Media uses the same path containment as files (section 11).

### Margins (workspace sidecar)

Stored under `<workspace>/.syncaidync/margins/`, never under `~/.syncaidync`. Gitignored by
default via `.syncaidync/.gitignore` (`*` plus `!.gitignore`). Opt-in share: edit that ignore
or `git add -f`.

```text
.syncaidync/
  .gitignore
  margins/
    index.json                 catalog for the UI and for regenerating INDEX.md
    INDEX.md                   short list agents can open on demand
    entries/<id>.json          full margin
    media/<id>/<filename>      attached images
```

Margin (full):

```json
{
  "id": "uuid", "path": "src/auth/redirect.ts", "start": 11, "end": 14,
  "quote": "  return go(safe(next));", "title": "Redirect flow",
  "body": "Markdown; images as ![x](media/diagram.png)",
  "media": ["diagram.png"], "updated_at": 1795000060000
}
```

Index entry: `{ id, path, start, end, quote, title, updated_at }` (no body; `quote` is
for relocating marks when lines slide).

| Method and path | Body | Returns |
|---|---|---|
| `GET /sessions/{id}/margins[?path=<rel>]` | | `{ margins: [index entry] }` |
| `GET /sessions/{id}/margins/{mid}` | | Margin |
| `PUT /sessions/{id}/margins/{mid}` | Margin fields (id must match) | Margin; rewrites `INDEX.md` |
| `DELETE /sessions/{id}/margins/{mid}` | | 204 |
| `PUT /sessions/{id}/margins/{mid}/media/{name}` | raw image bytes (≤2 MiB) | `{ name }` |
| `GET /sessions/{id}/margins/{mid}/media/{name}` | | image bytes |
| `DELETE /sessions/{id}/margins/{mid}/media/{name}` | | 204 |

Rendering a margin body uses the markdown pipeline with image destinations under
`media/<name>` rewritten to the margin media route (`/sessions/{id}/…` or `/pulls/{id}/…`).
Caps: 500 margins per workspace, body ≤20,000 chars, title ≤120 chars.

Pull request margins use the same sidecar on the pull's local clone (the discovered repo or
`~/.syncaidync/pull-clones/…`). Routes mirror the session table with `/pulls/{pid}/` instead of
`/sessions/{id}/`.

### Changes and reviews

| Method and path | Body | Returns |
|---|---|---|
| `GET /sessions/{id}/changes` | | ChangeSet; 422 if the workspace is not a git repository |
| `GET /sessions/{id}/review` | | Review |
| `PUT /sessions/{id}/review` | `{ reviewed, notes, overall }` | Review |
| `POST /sessions/{id}/changes/plan` | `{ agent, model }` | ReadPlan (also saved into the review) |

### Takeaways

| Method and path | Body | Returns |
|---|---|---|
| `GET /sessions/{id}/takeaways/destinations` | | `{ everywhere, project, note }`: the file each scope would write to (`project` is null outside a repo) |
| `POST /sessions/{id}/takeaways/suggest` | `{ agent, model }` | `{ takeaways: [Takeaway] }` |
| `POST /sessions/{id}/takeaways/save` | `{ takeaways: [Takeaway] }` | `{ written: [{ scope, path, count }] }` |

### Discovery

| Method and path | Body | Returns |
|---|---|---|
| `GET /repos` | | `{ repos: [{ path, name }] }` |
| `GET /repos/branches?path=<abs>` | | `{ default, current, branches: [name] }`; the path must be one returned by `/repos` or a git repository the user typed |
| `GET /folders[?path=<abs>]` | | `{ path, parent, entries: [{ name, path }], truncated }`; empty path lists configured roots; otherwise one level of subfolders under a path inside those roots |
| `GET /history` | | `{ items: [{ agent, agent_session, cwd, first_prompt, last_active, transcript }] }` |
| `POST /history/import` | `{ agent, agent_session }` | 201 Session |

### Pull requests

| Method and path | Body | Returns |
|---|---|---|
| `GET /pulls` | | `{ pulls: [Pull] }` |
| `POST /pulls/open` | `{ ref }` (URL or `owner/repo#n`) | Pull (existing one if already listed) |
| `GET /pulls/{pid}/changes[?refresh=1]` | | ChangeSet |
| `GET /pulls/{pid}/file?path=<rel>` | | `{ path, text }` at the PR head (UTF-8, ≤1 MiB) |
| `GET /pulls/{pid}/margins[?path=<rel>]` | | `{ margins: [index entry] }` on the clone |
| `GET /pulls/{pid}/margins/{mid}` | | Margin |
| `PUT /pulls/{pid}/margins/{mid}` | Margin fields (id must match) | Margin; rewrites `INDEX.md` |
| `DELETE /pulls/{pid}/margins/{mid}` | | 204 |
| `PUT /pulls/{pid}/margins/{mid}/media/{name}` | raw image bytes (≤2 MiB) | `{ name }` |
| `GET /pulls/{pid}/margins/{mid}/media/{name}` | | image bytes |
| `DELETE /pulls/{pid}/margins/{mid}/media/{name}` | | 204 |
| `GET /pulls/{pid}/review` | | Review |
| `PUT /pulls/{pid}/review` | `{ reviewed, notes, overall }` | Review |
| `POST /pulls/{pid}/plan` | `{ agent, model }` | ReadPlan |
| `POST /pulls/{pid}/draft` | | `{ url }` of the pending review |
| `POST /pulls/{pid}/session` | `{ agent, model, autonomy }` | 201 Session |
| `PATCH /pulls/{pid}` | `{ status }` | Pull |
| `DELETE /pulls/{pid}` | | 204 |

### Agent callbacks

Base path `/agent/v1`. Bearer signal token.

| Method and path | Body | Returns |
|---|---|---|
| `POST /signal?session={id}` | `{ agent, payload }` (payload is the hook's raw JSON) | 204 |
| `POST /usage?session={id}` | `{ agent, payload }` | `{ line }`, the text to print in the status bar |
| `POST /confirm?session={id}` | `{ check, evidence }` (unknown fields refused; evidence at most 2000 characters) | `{ message }`; 422 with a sentence when the check is not a manual check left to tick or the goal is finished |

## 9. Live channels

### 9.1 Event stream

`GET /api/v1/stream`, `Content-Type: text/event-stream`, `Cache-Control: no-store`.

| Event | Data |
|---|---|
| `state` | `{ sessions: [Session], pulls: [Pull], works: [Work] }`, sent first on every connection |
| `session` | Session (created or changed) |
| `session_gone` | `{ id }` |
| `pull` | Pull |
| `pull_gone` | `{ id }` |
| `work` | Work (created or changed) |
| `work_gone` | `{ id }` |
| `work_settings` | WorkSettings |
| `lead_entry` | Entry (added or changed) |
| `lead_entry_gone` | `{ id }` |
| `lead_settings` | LeadSettings |
| `lead_thread` | `{ turns, started_at }` or null |
| `lead_turn` | `{ turn, state }` (`thinking` or `idle`) |
| `lead_holding` | `[{ key, since }]`: what the lead is dealing with; `key` is a session id or `gate:<work>:<node>` (also `holding` in `GET /lead`) |
| `lead_planning` | `[{ id, title, at }]`: graphs being drawn (also `planning` in `GET /lead`) |
| `work_notice` | `{ id, kind, message }` — auto-merge outcome for a toast (`kind`: `ok`, `error`, or empty) |

A comment line `: ping` goes out every 20 seconds. Events are fanned out through one
`tokio::sync::broadcast` channel of pre-serialized strings. If a subscriber falls behind
(`Lagged`), send it a fresh `state` and carry on. Usage-only changes are coalesced: at most one
`session` event per session per 500 ms for those.

### 9.2 Terminal socket

`GET /api/v1/sessions/{id}/terminal` upgrades to a WebSocket. Same credential and Origin rules.

Server to client:

- **Binary frame:** raw bytes from the PTY.
- **Text frame:** one JSON object: `{ "t": "size", "cols": 120, "rows": 32 }`,
  `{ "t": "replay_done" }`, `{ "t": "exit", "code": 0 }`.

Client to server:

- **Binary frame:** bytes to write to the PTY (keystrokes, paste).
- **Text frame:** `{ "t": "resize", "cols": 120, "rows": 32 }`.

On attach the server sends `size`, then the replay buffer as binary frames, then `replay_done`,
then live output. For a session that is not live, it sends the replay (from the retained log when no PTY is running), `replay_done`, `exit`, and keeps the socket open until the client
leaves or the session is resumed, at which point live output continues on the same socket.

Several sockets may attach to one session (board card, workspace panel, pop-out window). With
`?mode=view`, the server ignores `resize` from that socket. The PTY size is the size last sent by
a non-view socket. Every socket is told the new `size` when it changes, so a viewer can scale.

### 9.3 Replay buffer

An editable terminal replays the retained log on attach. A view-only terminal uses the newest
256 KiB, backed by a byte ring per live session (`core::ring`). An already connected terminal
receives only the new process's recent output on resume. When cutting old bytes, skip leading
UTF-8 continuation bytes.

### 9.4 Stopping a terminal

Send `SIGHUP` to the child's process group; after 3 seconds, `SIGKILL` if it is still there. The
child is a session leader (the PTY library calls `setsid`), so its pid is its group id.

## 10. Finding repos

- Roots: `SYNCAIDYNC_ROOTS`, else these under the home directory when they exist: `code`, `src`,
  `dev`, `work`, `projects`, `repos`, `git`, `Developer`, `Documents/GitHub`, and the home
  directory itself (depth 1 only).
- A repo is a folder containing `.git` (a folder or a file). Do not descend into a repo.
- Depth 3 below each root. Skip names starting with `.`, and `node_modules`, `target`, `dist`,
  `build`, `vendor`, `Library`, `Applications`.
- Skip SyncAiDync's own `worktrees` folder.
- At most 500 repos. Sorted by name. Cached for 30 seconds.

## 11. File access rules (`files.rs`)

Given a workspace root and a client path:

1. Reject absolute paths, empty segments, `.` and `..` segments, NUL bytes, and any segment
   equal to `.git`. 400 `bad_request`.
2. Canonicalize the root once. Join, then canonicalize the parent folder of the target; it must
   start with the root. 403 `forbidden` otherwise. (This catches symlinked folders that lead
   outside.)
3. Open the final file with `O_NOFOLLOW` (`OpenOptionsExt::custom_flags(libc::O_NOFOLLOW)`), so a
   symlink as the last segment is refused, not followed.
4. Read: regular files only, at most 1 MiB, must be valid UTF-8. Otherwise 422 with a message
   that includes the size.
5. Write: the file must already exist or its parent folder must exist. Compare `revision` unless
   `force`. Write to a temp file in the same folder, rename. Keep the file's mode.
6. Listing: one level. At most 2,000 entries (`truncated: true` beyond). `ignored` is true for
   names in the fixed skip list (`node_modules`, `target`, `dist`, `build`, `.venv`,
   `__pycache__`, `.next`, `.turbo`) and for dotfolders.
7. Find: in a git repository use `git ls-files -co --exclude-standard`; otherwise walk (depth
   32, 10,000 files, skip list applies). Match is case-insensitive substring on the path.

## 12. Limits for Changes

| Limit | Value |
|---|---|
| Files in a ChangeSet | 200 |
| Untracked files included | 100, each at most 256 KiB and UTF-8 |
| Lines per file diff | 5,000 (then the file is marked truncated with no hunks past the limit) |
| Unchanged importer nodes in the map | 40 |
| Checkpoints in a plan | 8 |
| Diff command | `git diff --no-color --no-ext-diff -M -U5 <base_commit>` (working tree against base) |

## 13. The web app

### 13.1 Files

```text
web/index.html              loads css, then <script type="module" src="/js/main.js">
web/js/main.js              auth handshake, defines elements, mounts <dync-app>
web/js/lib/element.js       DyncElement base class, escapeText, html tagged template
web/js/lib/api.js           fetch wrapper: JSON, error shape, 401 handling
web/js/lib/store.js         sessions, pulls, meta; subscribes to /stream; emits "change"
web/js/lib/route.js         hash routing
web/js/lib/queue.js         queue order, counts, labels             (pure)
web/js/lib/layout.js        rows, grid, free rectangles             (pure)
web/js/lib/tabgroups.js     panel and tab model                     (pure)
web/js/lib/notes.js         compose the notes message               (pure)
web/js/lib/diffview.js      rows for unified and side-by-side views (pure)
web/js/lib/themes.js        accent themes, contrast                 (pure)
web/js/lib/time.js          "3m", "2h 05m" formatting               (pure)
web/js/lib/prefs.js         typed localStorage access
web/js/lib/drag.js          pointer move, resize, chip drag
web/js/lib/appearance.js    auto, day, night
web/js/lib/sound.js         synthesized tones
web/js/lib/alerts.js        title, favicon, notifications, reminders
web/js/lib/markdown.js      the one place server HTML is inserted
web/js/lib/native.js        bridge to the mac app when present
web/js/components/dync-*.js
```

### 13.2 Routes (URL hash)

| Hash | Screen |
|---|---|
| `#/` | Command center (`#/center` and anything unknown too) |
| `#/board` | Board |
| `#/s/<session id>` | Workspace view |
| `#/s/<session id>/<tool>?solo=1` | One tool alone, for pop-out windows |
| `#/pulls` | Pull request list |
| `#/p/<pull id>` | Pull request review |

A pop-out window is a normal second window on the same origin. It opens its own event stream
and its own terminal socket. DOM is never moved between windows.

### 13.3 The store

`store.js` exports one object with `sessions` (a `Map` by id), `pulls`, `meta`, `connected`, and
`subscribe(fn)`. It applies `state`, `session`, `session_gone`, `pull`, `pull_gone` events.
`EventSource` reconnects on its own; while disconnected the top bar shows "Reconnecting…". On a
401 from any call, the app shows the "Open SyncAiDync from the link it printed" screen.

### 13.4 Browser storage keys

All under `syncaidync:`. `prefs.js` owns reading and writing; nothing else touches
`localStorage`.

| Key | Value |
|---|---|
| `syncaidync:appearance` | `auto`, `day`, `night` |
| `syncaidync:theme` | accent theme name |
| `syncaidync:alerts` | `{ sound, volume, notify, remind_minutes, on_ready }` |
| `syncaidync:show-archived-sessions` | boolean, defaults to false |
| `syncaidync:board` | `{ layout, collapsed: [id], free: { <id>: { x, y, w, h, z } } }` |
| `syncaidync:new-session` | last agent, model per agent, workspace kind, repo |
| `syncaidync:workspace:<id>` | panel groups and rectangles for that session |
| `syncaidync:changes` | `{ view: "unified" \| "split" }` |
| `syncaidync:goal-defaults` | last goal limits, baseline switch and reviewer choice |

Entries for sessions that no longer exist are pruned when the store first loads.

## 14. Building blocks that were checked

These patterns were compiled against the crate versions above on 2026-11-17. The WebSocket
handshake, the event stream and the markdown filter were also run. The PTY part compiled but was
not run (the checking environment could not open a PTY), so WO-03 starts by proving it. They show
how the crates fit together; write the real code to the work order, do not paste these.

**Serving and upgrading without a framework**

```rust
type Body = http_body_util::combinators::BoxBody<Bytes, Infallible>;

// accept loop
let (stream, _) = listener.accept().await?;
tokio::spawn(async move {
    let conn = hyper::server::conn::http1::Builder::new()
        .serve_connection(TokioIo::new(stream), service_fn(handle))
        .with_upgrades();                       // required for WebSockets
    let _ = conn.await;
});

// inside the handler, for a WebSocket route (req: Request<Incoming>, mutable)
let accept = derive_accept_key(key.as_bytes()); // key = the Sec-WebSocket-Key header value
tokio::spawn(async move {
    if let Ok(upgraded) = hyper::upgrade::on(&mut req).await {
        let ws = WebSocketStream::from_raw_socket(TokioIo::new(upgraded), Role::Server, None).await;
        // ws.split() gives a sink and a stream of tungstenite Messages
    }
});
// then answer 101 with: Connection: Upgrade, Upgrade: websocket, Sec-WebSocket-Accept: <accept>
```

`derive_accept_key` is `tokio_tungstenite::tungstenite::handshake::derive_accept_key`; `Role` is
`tungstenite::protocol::Role`. Also check `Sec-WebSocket-Version: 13` and `Upgrade: websocket`
before upgrading.

**A streaming body for server-sent events**

```rust
let stream = futures_util::stream::unfold(rx, |mut rx| async move {
    let text = rx.recv().await?;                      // rx: mpsc::Receiver<String>
    Some((Ok::<_, Infallible>(Frame::data(Bytes::from(text))), rx))
});
let body = BodyExt::boxed(StreamBody::new(stream));   // Content-Type: text/event-stream
```

**A PTY**

```rust
let (pty, pts) = pty_process::open()?;
pty.resize(pty_process::Size::new(rows, cols))?;      // rows first
let mut child = pty_process::Command::new(bin).args(args).envs(env).current_dir(cwd).spawn(pts)?;
let (mut reader, mut writer) = pty.into_split();      // AsyncRead / AsyncWrite; writer.resize(...)
// child is a tokio::process::Child; child.id() is the pid and the process group id
```

**Markdown to safe HTML**

Parse with `pulldown_cmark::Parser::new_ext` (tables, strikethrough, task lists). Drop every
`Event::Html` and `Event::InlineHtml`. For `Tag::Link` and `Tag::Image`, replace the destination
with `#` unless it starts with `https://`, `http://`, `mailto:` or `#` (compare lower-cased and
trimmed). Then `html::push_html`. No sanitizer library is needed because no raw HTML survives.

When rendering for a session with a `base_path`, relative **image** destinations are instead
resolved against the directory of `base_path` (POSIX-style `.` / `..` segments, no absolute
paths) and rewritten to `/api/v1/sessions/{id}/media?path=<resolved>`. Relative **links**
become `#dync-open:<resolved>` so the Files View can open that workspace path. Remote `https`
image URLs may appear in the HTML but the page CSP (`img-src 'self' data:`) blocks them in the
browser; local media is the supported path. The shared prose surface is `.md-body` in
`web/css/markdown.css`. Mermaid (and similar diagram engines) are not vendored: their
dependency trees are not MIT-only; use attached SVG/PNG diagrams in margins instead.

## 15. Tests

- `syncaidync-core`: unit tests beside each module. This is where most logic is tested.
- `syncaidync/tests`: start the real server on port 0 with a temp home, use the
  `shell` agent, talk to it over real sockets using a small test client written with
  `tokio` (plain HTTP/1.1 requests; for WebSockets, do the handshake by hand and wrap the stream
  with `WebSocketStream::from_raw_socket(..., Role::Client, None)`).
- `web/test`: `node --test "web/test/*.test.js"` on the pure modules in `web/js/lib`. Use the
  quoted glob: passing the folder fails on Node 24. Test files use `import` with no
  `package.json`; Node detects ES modules by syntax.
- UI behaviour: a manual pass in the browser, with screenshots in the work order report.
- `scripts/check.sh` runs, in order: `cargo fmt --all --check`,
  `cargo clippy --workspace --all-targets -- -D warnings`, `cargo test --workspace`,
  `node --test "web/test/*.test.js"`, `scripts/license-check.sh`.
