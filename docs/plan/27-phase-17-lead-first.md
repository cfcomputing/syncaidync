# Phase 17: Lead first

**Status: agreed 2026-12-24. WO-41 to WO-44 built; WO-45 not started.**

## Why

The parts are here (graphs, the lead, the keeper, gates, the journal), but you still move between
them by hand. This phase makes the command center the place you work from:

1. **Talk.** You say what you want to the lead, beside one large, readable graph.
2. **Confirm.** The lead shows its graph before anything runs. You change nodes by hand or by
   telling it, then press Start.
3. **Leave it alone.** Blocks go to the lead and the keeper first. They answer, retry or fix the
   graph.
4. **Get asked well.** What they cannot settle reaches you once, as a notification that opens a
   card with the whole context and a way to answer. The agent then carries on.

## What was in the way

- `start_work` drafted a graph and started its agents in one step.
- A question from the lead changes only the tab title. Raw session blocks do alert, even while
  the lead may be answering them.
- Only the text of an agent's first question is kept, not its options. Any message to the lead
  closes every open question.
- Approval prompts never reach the lead, and it does not see node goals in a running work.
- The lead takes one turn at a time and drafts inside its turn, so it cannot answer meanwhile.

## Decisions

1. Every graph waits for your Start, except a work with one node, which starts right away.
2. The lead may accept a **Cleanup undo** gate when the node's command checks passed. **No undo**
   gates and merges stay yours.
3. The command center becomes the home screen (this answers question 3 of phase 16). The board
   goes away in steps: first a second view, then removed once the command center does everything
   it does.

## Work orders

| WO | Title | Needs |
|---|---|---|
| WO-41 | Drafted works | WO-38a |
| WO-42 | Ask cards | WO-41 |
| WO-43 | The command center as home | WO-41, WO-42 |
| WO-44 | A lead that can manage | WO-42 |
| WO-45 | Retire the board | WO-43 |

---

## WO-41: Drafted works

**Goal.** The lead's graph is saved, shown and changed before anything runs.

**Build.**

- Work status `drafting` is saved. A drafted work has no sessions and nothing in it becomes ready
  until Start. Nodes can be added, edited, rewired and removed; a removed one leaves no record.
- `POST /works/{id}/start` and `PATCH /works/{id}/nodes/{node}`. When no node can start, the work
  stays a draft. A node with no goal refuses Start.
- The lead's `start_work` saves a draft when the graph has more than one node. New actions
  `edit_node`, `drop_node` and `start_draft`, only on drafted works and only in a turn you began.
- UI: the work view edits a draft (`dync-node-editor`, one save per field), with Start and Ask for
  changes. Start is also in the driver, on the map and on the board. Drafts count in Your move.

**Not in this order.** Notifications for drafts (WO-42). Drafting in the background (WO-44).
Changing where a drafted work runs.

## WO-42: Ask cards

**Goal.** When you are needed, you get one notification and can answer from it with full context.

**Build.**

- An **ask** is read from what is already stored: a session's block, a question from the lead, a
  gate or a drafted work (`web/js/lib/asks.js`). There is no second record to fall out of step.
  Answering one leaves the others open.
- Keep every question and option an agent offers, not only the first question's text.
- A node's block alerts you only after the lead has passed it on, or when follow-ups are paused
  or the hourly cap is reached. A block must never go quiet because the lead was busy or failed.
- The card: work and step, what it is about, the question, the recommendation, option buttons and
  a text box. The browser and macOS notifications open that card.
- Gates and drafts use the same card.

**Verified.** Claude's question and approval prompts take answers as keys
([04](04-agent-adapters.md)). Codex, Pi and Cursor report no options, so their cards take words for
a question and open the session for an approval.

## WO-43: The command center as home

**Goal.** Opening SyncAiDync shows the conversation with the lead beside the graph that matters
now.

**Build.** `#/` opens the command center. One work's graph fills the main area with the same node
cards as the work view; the map of everything is the zoomed-out view. Asks sit where you see them
without looking for them. The board moves to `#/board`. Every path back to the board is checked.

## WO-44: A lead that can manage

**Goal.** The lead settles what it can and stays able to answer you.

**Build.** Drafting runs outside the lead's turn. The lead hears approval prompts, sees goals and
finish reports of running works, and gets an `accept` action limited by decision 2, checked on the
server. The keeper and the lead share one view of what was already tried, so a step is not retried
forever.

- Approvals: the lead reads one first and advises you, or refuses it when the journal or the goal
  rules it out. It can never approve. You get these prompts because you chose to be asked.
- `accept` needs a cleanup gate with known paths, a met goal, and at least one command check with
  every command check passed. The server reads all of that again when it accepts.
- The lead retries a node at most twice by itself; your own retry starts the count again. The
  keeper is shown the journal's last lines about the work, so it does not repeat a fix.
- Approvals and gates use at most half of the hourly turns. Without room they are yours at once.

**Not in this order.** Continuing a goal that stopped at its round, cost or time limit: those are
your limits. Codex, Pi and Cursor approvals can be advised on, but not refused from here.

## WO-45: Retire the board

**Goal.** One home.

**Build.** List what only the board does (plain sessions, import, archive, free layout, History)
and move or drop each with Chris before removing it. New work goes when the command center can
draft without the lead.
