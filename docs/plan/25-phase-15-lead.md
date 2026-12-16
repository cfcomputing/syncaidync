# Phase 15: The lead

**Status: agreed and built 2026-12-14 (WO-32 to WO-36).** Chosen: the server-run lead (to be judged once it is real;
a long-running agent terminal stays the fallback), every new session goes through the lead,
the words Lead and Journal, and the Journal (WO-32) first.

## Why

Today you drive SyncAiDync by hand: start a session, draft a work, answer each session, accept
each gate. The parts exist (sessions, goals, works, gates, takeaways) but you are the glue.

This phase adds one entry point. You talk to a single **lead**. Every message you send, and
every answer coming back from a session, goes through it. The lead keeps everything in graphs:
it starts works, adds nodes to the right existing work, sends follow-ups to the right session,
and retries or asks you when something fails. It keeps a **journal** of what it was asked, what
it decided and what happened, and it reads that journal before every decision. You can read,
edit, pin and delete journal entries, so you steer what it remembers.

## Words (proposed additions to ground rules §5)

| Concept | Word in code | Words on screen |
|---|---|---|
| The single agent you talk to, which routes everything | `lead` | Lead |
| One message to the lead | `ask` | Ask the lead |
| One decision round of the lead | `turn` (lead) | — |
| What the lead decides to do in a turn | `action` | (shown as chips under its reply) |
| The lead's record, which you can edit | `journal`, `entry` | Journal |
| Journal entry kinds | `message`, `reply`, `action`, `event`, `note` | You / Lead / Did / Happened / Note |
| An entry the lead always reads | `pinned` | Pinned |
| A plain session taken into a one-node work | `adopt` | Make it a work |

"History" stays the word for the board's list of finished, merged and dropped works.

## How the lead works (recommended design)

The lead is **run by the server**, not a long-lived agent terminal. Each turn is one one-shot
run (the same runner as Draft graph and Compile lessons) that gets:

1. Every pinned entry, then the most recent journal entries up to a budget.
2. A compact state summary: works and their nodes (status, gate, fit), sessions that need you,
   and which session belongs to which node.
3. The new message or event.

It must reply with JSON: `{ reply, actions: [...] }`. Pure code in `syncaidync-core` checks
every action against the current state before the server runs it, so the lead can only do what
the board could already do:

| Action | Does |
|---|---|
| `start_work { prompt, workspace, title? }` | Drafts a graph (existing planner) and starts it |
| `add_node { work, node }` | Adds a node to a running work (existing route) |
| `send { session, text }` | Types a follow-up into a session that is Ready for you |
| `more { session, text }` | Keep working… on a met goal |
| `retry { work, node }` | Retries a failed node |
| `adopt { session }` | Makes a plain session a one-node work (added in WO-36) |
| `ask_user { question }` | Puts a question in Your move instead of guessing |
| `note { text, pinned? }` | Writes a note to its own journal |

Hard limits the lead cannot get around: it never accepts a No-undo gate, never merges or pushes
unless the existing Settings say so, never starts more than a set number of nodes per turn,
and never turns on autonomy. Per turn: at most 6 actions, at most 2 new works. Every action it takes is written to the journal with its outcome,
so you can see why something happened and undo it by hand.

Why not a long-running agent terminal as the lead: it would need new powers on the
`/agent/v1` callback channel (today agents can only report signals and usage), its memory would
live inside one CLI's context rather than in a journal you can edit, and it would stop working
the moment that terminal ends. The one-shot design keeps the security model as it is.

## Data (new)

`~/.syncaidync/lead.json`:

```json
{
  "version": 1,
  "settings": { "agent": "claude", "model": null, "workspace": { "kind": "scratch" },
                "follow_up": true, "max_auto_turns_per_hour": 12 },
  "journal": [
    { "id": "e1", "at": 1797300000000, "kind": "message", "text": "Add CSV export to reports",
      "refs": { "work": null, "node": null, "session": null },
      "pinned": false, "edited_at": null, "turn": "t1" }
  ]
}
```

Routes (all under `/api/v1`, credential as today): `GET /lead`, `POST /lead/ask { text, workspace? }`,
`PATCH /lead/journal/{id} { text?, pinned? }`, `DELETE /lead/journal/{id}`,
`PUT /lead/settings`. SSE: `lead_entry`, `lead_entry_gone`, `lead_turn { state }`.

## Events the lead hears

The server writes an `event` entry when, in any work: a node freezes, fails or raises a gate; a
work is done or merged; a work's session becomes blocked or ready. With **follow-up** on, some
events start a lead turn by themselves (a node failed, a node session is ready for an answer),
capped per hour. Plain sessions started by hand stay quiet until adopted.

## Work orders

| WO | Title | Builds |
|---|---|---|
| WO-32 | Journal | `lead.json`, journal entries in core, the routes above minus `ask`, event entries from works, a Journal panel where you edit, pin and delete entries |
| WO-33 | Lead turn | The turn prompt and budget, the action schema and core validation, running actions through existing works and sessions code, reply and action entries |
| WO-34 | One entry point | An "Ask the lead" bar at the top of every screen, the lead's replies with action chips that open the work or session, the turn in progress, Your move items for `ask_user` |
| WO-35 | Follow-ups | Events that start turns, hourly cap, pause button, Settings for the lead's agent, model and default workspace |
| WO-36 | Graph first | Adopt a plain session into a one-node work; the board groups sessions under their work's graph; a Graph panel in a node session's workspace showing its siblings, gates and the lead's entries for that work |

Each work order ships on its own and is useful alone. The journal (WO-32) is useful even before
the lead exists.

## Decisions

1. Words: `lead` and `journal`, as above.
2. The lead is server-run. Revisit after WO-33 is in use.
3. Every new session goes through the lead and lands in a graph. In WO-34 the New session and
   New work buttons become **Ask the lead**; sessions from before (and imports) can be adopted
   into one-node works (WO-36).
4. Build in order, starting with WO-32.

## WO-32: Journal

**Goal.** SyncAiDync keeps a journal of what happens in works, and you can read and steer it.

**Build.**

- Core `journal.rs` (pure): `Entry`, `EntryKind`, `Refs`, `LeadSettings`; text limits; the edit
  rules; trimming (oldest unpinned `event` entries go first past `MAX_ENTRIES`); and
  `work_events(before, after, at)`, which turns one change to a work into event entries
  (node started, frozen, failed, retried, added or dropped; gate raised or accepted; work done,
  gated, dropped, merged).
- Server `lead.rs`: load and save `lead.json`; add, edit, pin, delete; publish SSE. Works call it
  on every stored change with the work before and after.
- Routes: `GET /lead`, `POST /lead/journal { text, pinned? }` (a note you write),
  `PATCH /lead/journal/{id} { text?, pinned? }`, `DELETE /lead/journal/{id}`,
  `PUT /lead/settings`.
- UI: a **Journal** view (top bar button and `#/journal`): pinned entries first, then newest
  first; a filter by kind; an Add note box; each entry shows its kind, time, text and links to
  its work, node or session; Pin, Edit and Delete on each. Event text is generated; editing it is
  allowed and marks the entry edited.
- Session events (blocked, ready) wait for WO-35, where they can start turns.

**Tests.** Core: every event kind from `work_events`, edit limits, trimming keeps pinned
entries. Server: a work's freeze and gate show up as entries; PATCH and DELETE round-trip and
persist; bad bodies are refused. Web: pure helpers for grouping and filtering entries.
