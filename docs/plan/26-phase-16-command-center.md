# Phase 16: The command center

**Status: agreed 2026-12-15. WO-37 built; WO-38's first step (the driver) built 2026-12-16; the rest of WO-38 and WO-39 to WO-40 wait on the open questions below.**

## Why

The lead already routes everything, but you still meet it in a dialog and meet your works on a
board of cards. This phase makes the lead the center of the screen and of the way you work. The
lead is the core. Each work grows out of it as an arm with its nodes clustered at the end.
Finished works drift to a dim outer ring, where you can wake them or recall them. You can dive
into any work or node and open it in full, and you always type through one driver console that
belongs to the lead.

## Words (added to ground rules §5)

| Concept | Word in code | Words on screen |
|---|---|---|
| The map with the lead at the core and every work around it | `center` | Command center (button: Center) |
| The lead's spot in the middle of the map | `core` | Lead |
| A work's line out from the core | `arm` | — |
| How strongly something on the map asks for attention | `glow`: `you`, `working`, `failed`, `done`, `idle` | (color only; the panel says the state in words) |
| The console that is always docked and always talks through the lead | `driver` | Driver |
| Reopen a finished work with a new node or Keep working | `wake` | Wake |
| Bring a past prompt, question or work into the driver as a quoted reference | `recall` | Recall |

## Layout (WO-37, built)

- `#/center`, a canvas filling the main area, with a topbar button **Center**.
- The core sits at the origin. Running and gated works sit evenly on a ring (radius 420),
  oldest at the top, going clockwise. Each work's nodes fan out past it along its arm: depth
  along `depends_on` moves outward, siblings spread sideways. Plain sessions orbit on an inner
  ring (150). The 24 most recently finished works (done, merged or dropped) sit on an outer ring
  (780). Drafting works are not shown.
- Glow: a node is `failed` or `done` (frozen) by status, `you` when its session needs you
  (`nodeWaitLabel`), `working` while its agent works, else `idle`. A work takes its strongest
  node glow; a pending gate makes it `you`; all nodes frozen makes it `done`. Colors: you = warn,
  working = accent, failed = danger, done = muted, idle = accent-2.
- Motion: arms sway, live arms carry pulses, the core's rings turn (faster while the lead
  thinks), live items breathe. With reduced motion everything is still and the canvas redraws at
  most once a second.
- Input: scroll zooms at the pointer, drag pans, click selects (a work or node dives into its
  cluster), double-click or Enter opens (session if the node has one, else the work), clicking
  the core opens Ask the lead, arrows move to the nearest item that way, Esc backs out one
  level (node → work → everything), 0 shows everything. A visually hidden list of links carries
  the same items for screen readers.
- Pure layout and state live in `web/js/lib/center.js` with tests in `web/test/center.test.js`.

## Next work orders

| WO | What | Needs |
|---|---|---|
| WO-38 | Driver console: docked on every screen, replaces the Ask dialog, shows its target (`lead ›`, `lead → work/node ›`), streams the lead's turn, verbs `open`, `back`, `wake`, `recall` | Answers to questions 1 and 2 |
| WO-39 | Wake and Recall: wake a finished work (new node or Keep working), recall a work, prompt or question into the driver as a fenced reference; the prompt and question bank behind Recall | WO-38; the bank's scope (which prompts, which questions, own store or Journal view) |
| WO-38a | Driver, first step (built): the Ask dialog becomes one running conversation with the lead, typed into like a terminal. Docked at the bottom left of the command center (folds to its prompt line; the map fits beside it), and in a window from every other screen. Enter sends, Shift+Enter starts a line, the up and down arrows walk earlier prompts, `/` on the map jumps to it. It points at what is selected on the map, or the session or work on screen (`› → api tests`, × or Esc to clear); messages still go to the lead with those ids (answer to question 1). The lead keeps one conversation across turns (claude, pi), shown as "N turns" with New and `/new`; the glow follows its state (ready, thinking with a timer, asks you); `/help`, `/journal`; ↺ puts an earlier message back in the prompt. | — |
| WO-40 | Polish: tilt and depth on the map, data rails along live arms, color cycling with the accent theme | WO-37 |

## Open questions for Chris

1. ~~When the driver targets a session, does typing go straight into that session's terminal,
   or always through the lead?~~ **Answered 2026-12-16: always through the lead, with the
   session's id noted.**
2. ~~Does the lead stay a server-run turn per message, or become a long-running agent
   session?~~ **Answered 2026-12-16: turns stay server-run but continue one conversation
   (WO-38a); a live lead session is left for later, if it still feels needed.**
3. ~~Does the center replace the board as the home screen, or stay beside it?~~ **Answered
   2026-12-24: it becomes home, and the board is retired in steps ([phase 17](27-phase-17-lead-first.md)).**
