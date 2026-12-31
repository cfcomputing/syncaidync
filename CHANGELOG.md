# Changelog

## Unreleased

- **Open any folder**: **Open** in the top bar (Alt+O) opens a folder with Files beside a terminal,
  for editing and ad-hoc work without an agent. Browse to a folder, pick a recent one, or name a
  new one to make it. A folder that is already open goes back to its session.
- **Open session** is back beside a node's terminal output, so its files and changes are one click
  away. In 0.1.9 it was only under **Details**.
- **Lessons reach every agent**: a session or node that starts with a prompt now gets the saved
  takeaways that fit it best, whichever agent they were saved from, in new worktrees too. Up to 8,
  after your prompt, marked as notes.
- **Takeaways say where they came from and expire**: each one is saved with its session or work and
  a date 180 days on. After that, new prompts leave it out until you save it again. Take the date
  out of the file to keep one for good. Takeaways you saved before have no date and stay.
- **Upgrades suggested when a work finishes**: one agent run reads the finished work, and **Review
  upgrades** appears on it. Nothing is saved until you save it. Turn this off in **Settings**.
- **Looking at a folder runs nothing from it**: a repository's own git settings can name programs
  for git to run. SyncAiDync now turns those off when it reads a folder's status and changes. Your
  hooks, content filters and commit signing work as before.
- **Cursor Agent is only offered when it is Cursor**: other CLIs also install a command named
  `agent`, and SyncAiDync could start one of those instead.

## 0.1.9

- **Pick a node to focus on it**: the command center opens on the graph, with the conversation
  closed until you want it. Pick a node on a work's graph or on the map to see its terminal output
  with the lead's prompt below it. The terminal there is for reading; what you type goes to the
  lead, about that node. Each node keeps its own unsent draft while you switch between nodes.
- **Ask** opens the conversation on its own. Esc or **Close** goes back to the graph.
- A work's graph fits the window, with zoom buttons and **Show all**. A graph you zoomed stays
  where you left it when a node changes. **Details** opens a node's goal, checks and gate.
- **Open work** shows the same view for one work, in place of the separate terminal pane under
  its graph.
- Names on the map no longer cover each other.

## 0.1.8

- **Browse for where works run**: **Browse repositories and folders…** in the conversation's
  **where** menu opens the folder picker from New session and New work, in place of a bare path
  field. Filter your repositories, browse folders, or type a path, and pick a base branch for new
  worktrees; left empty, they start from what is checked out, as before. A path that is missing or
  cannot be read says so before it is used.
- **The lead chooses the folder**: the **where** menu is now a default. Name another folder or
  repository in your message and the work runs there. When the lead cannot tell where to work, or
  a path does not exist, it starts nothing and its question shows the folder picker in the
  conversation. Pick a folder and it carries on with what you asked, after a reload too.
- Every work shows the folder it runs in: in the conversation, above its graph and on its card.
- The folder picker works by keyboard everywhere: arrow keys, Home, End and letters move, Enter or
  Right opens a folder, and Left goes up.

## 0.1.7

- **The lead manages more by itself**: it stays free to answer while a new graph is drawn. It reads
  approvals before you do, and either tells you what it would do or refuses one your notes rule
  out; it can never approve. It accepts a cleanup gate when every command check passed and the
  change fits the goal. Changes with no undo, and merges, stay yours. It retries a failed node at
  most twice, then asks, and the keeper sees what was already tried.
- **The command center is home**: the conversation with the lead sits beside one large graph, with
  your works as tabs and what needs you above it. A new graph shows itself when the lead drafts it.
  Pick a node to change it or to talk about it. **Everything** is the map. The board moved to its
  own button (`#/board`), and Back returns to whichever of the two you came from.
- **Settings** uses wide screens: its groups sit side by side in two or three columns, so more
  shows at once. Phones and small windows keep the single column.
- Fixed: the conversation's labels and states could be too dark to read in day mode.
- **Ask cards**: when something needs you, a notification or banner opens a card with what it is
  about, what the agent was doing, the lead's advice, and a way to answer. Pick an option, use your
  own words, approve or refuse a command, accept a gate, or start a drafted work, and the agent
  carries on. The lead gets a question first, so you hear only about what it could not settle.
  Answering one question from the lead no longer closes the others.
- Fixed: a question from Claude turned into an approval a moment later.
- **Confirm the graph before it runs**: when the lead plans a work with more than one node, it is
  saved as a draft and nothing starts until you press **Start** (in the driver, on the map, on the
  board or in the work view). Open it to change any node: title, kind, agent, goal, done when, and
  what it depends on. Or tell the lead what to change, such as "split step 2", or to start it. A
  drafted work counts in Your move and survives a restart. A work with one node still starts right
  away.
- **Where** in Ask picks where new works run: let the lead decide (it says its default), a
  scratch folder, a new worktree of a recent repository, or any other repository or folder.
  The choice is remembered, and the line under it shows where work will land, including the
  real scratch folder under `~/.syncaidync/scratch/`. The journal says where each new work
  started.
- **Driver**: Ask the lead is now one running conversation, typed into like a terminal:
  what you said, what the lead replied and did, what happened in your works, and its open
  questions, oldest at the top. Enter sends, Shift+Enter starts a new line, and the up arrow
  brings back earlier prompts. In the command center it is always there, and `/` jumps
  to it. From other screens it opens in a window. It points at what you select on the map, or at the session or work on
  screen (`→ api tests`; × or Esc to clear): what you type still goes to the lead, with that
  session's, node's or work's ids attached, and the message keeps a link to it.
- **The lead remembers**: with Claude or pi as the lead's agent, every turn continues one
  conversation, so the lead remembers what you said and what it thought, not only what the
  journal keeps. Later turns send only what is new. The driver shows "N turns"; **New** (or
  `/new`) starts over, and the lead still reads the journal. Codex still gets the whole context
  each turn.
- **Agents run without approval prompts by default**: a new Work setting, on unless you turn
  it off, starts every node's agent with its skip-approvals flag (Claude
  `--dangerously-skip-permissions`, Codex `--dangerously-bypass-approvals-and-sandbox`), in
  every work including the lead's. Codex nodes could otherwise sit at a sandbox approval prompt
  the board cannot see, and could not fetch, push or deploy. New session, New work and pull
  sessions start with it ticked too. Gates and checks still stop agents.
- **Results come back to the driver**: when a work is done, the lead reads each step's finish
  report and replies with the result: the outcome first, then the facts that matter, then
  anything left for you. The reply links to the work. It runs even with follow-ups paused.
- **Steps stay in their lane**: each step's agent now starts with its own part first, the
  work's goal marked as context only, the other steps listed as not its job, and what finished
  steps reported, to use instead of checking again. Planning asks for steps that do not overlap.
  Before, every step got the whole work's prompt and often did other steps' parts too.
- **Driver: Now and History**: in the command center the driver folds each work into a couple
  of rows (its steps done, whether it needs you, its newest entries; click to unfold), split by
  day, and shows only today: works still going with nothing new today keep one line on top,
  an unanswered question stays, and everything older is in History. History is a week calendar: each day lists the works that
  moved and what you said; pick a day to read it. `/now` and `/history` switch. Drag the
  driver's top-right corner to resize it (arrow keys work on the grip; double-click resets).
- **The keeper fixes the graph**: when a node stalls, or freezes with steps still to start, the
  keeper reads the work's graph and may add a step, give a step that has not started a clearer
  goal, or rewire what waits on what, so the work keeps moving toward its goal. What it does
  shows in the journal and the driver as "Keeper …". The lead still talks to the agents and
  retries; the keeper never ticks gates, drops or merges.
- **The keeper ticks manual checks**: when a node's command checks pass and manual checks are
  left, it no longer waits for you. Its agent confirms each one itself with
  `syncaidync confirm <check> '<what it ran and saw>'`, and the keeper reads that evidence
  against the agent's terminal before ticking it, or sends it back with the reason. The goal
  panel shows each claim and who ticked it. A Work setting turns the keeper off; with no round
  left, checks still wait for you.
- **Codex approvals show on the board**: when a Codex session stops at an approval prompt in its
  terminal, it now shows as needing you (Your move, the lead and the map all see it) instead of
  looking busy, and goes back to working once you answer.
- **Existing folder means in place**: a work in an existing folder now runs every node in that
  folder itself, on whatever branch is checked out, one node at a time, instead of giving each
  node a worktree on a `dync/…` branch. Pushes and deploys then act on the branch you expect.
  New worktree still runs nodes side by side, each on its own branch.
- **Driver touches**: the glow follows the lead (ready, thinking with a running timer, amber
  when it asks you); `/help` and `/journal`; ↺ on any earlier message puts it back in the
  prompt; times on hover.
- **Command center** (Center in the top bar): the lead at the core and every work around it as
  an arm with its nodes clustered at the end. Plain sessions orbit close in; finished works
  drift to a dim outer ring. Things that need you glow amber, working ones pulse, failed ones
  glow red. Click a cluster to dive in, double-click or Enter to open a node's session or a
  work, click the core to talk to the lead, Esc to back out. Arrow keys move around; reduced
  motion keeps it still.
- When new works default to a scratch folder and a task is about code in a repository you did
  not name, the lead asks which repository instead of starting in an empty folder.

## 0.1.6

- **Journal** keeps a record of what happens in your works: starts, freezes, failures, gates,
  merges. Add notes of your own, pin what matters, and edit or delete any entry. It is the
  memory the lead reads before it acts.
- **Ask the lead** from the Journal. The lead reads your pinned notes, the recent journal and
  the board, then starts works, adds nodes to running works, answers waiting sessions, retries
  failed nodes, or asks you. Each thing it does is checked first and written down with its
  outcome. It never accepts gates, merges or drops work.
- **Ask** (Alt+N) replaces New and Work in the top bar: one place to tell the lead what you
  want, see its last turn, and answer its questions. Questions from the lead wait in Your move.
  New session and New work are still there inside it.
- **Follow-ups**: when a node fails or a node's agent asks a question, the lead takes a turn by
  itself, up to a cap per hour. Pause it from Ask; set the lead's agent, model, default
  workspace and cap in **Settings → Lead**.
- **Graph first**: a work's sessions sit under its card on the board, where node chips open
  them and show when they need you. **Make it a work** turns a plain session into a one-node
  work (the lead can do it too), **Freeze** marks a working node done, and a node session's
  Session tool shows its work: sibling nodes, gates, and the lead's entries.
- **Nodes that wait on you say so**: when a node's agent finishes and only your checks are
  left, the graph, the work card and Your move say "Needs your check", the work view lists the
  checks to tick (the last tick freezes the node and starts the next), and the lead asks you.
  Before, such a node still read "Working" and the work sat still.
- **Terminal in the graph**: the work view shows the selected node's live terminal under the
  graph, so you can watch and type while you move around it. Resize or hide it.

## 0.1.5

- **New work** drafts a multi-node graph with a fit per node, then runs each node as a
  goal-backed session. Frozen nodes raise undo-priced gates; failed nodes can Retry; waiting
  nodes can be added, removed, or rewired while the work runs.
- Draft graph reads saved SyncAiDync takeaways as lessons. Compile lessons turns a finished
  work into upgrades you can save like takeaways.
- **Merge into base…** merges frozen worktree branches when the work is done. Settings can
  auto-merge when done (repo must already be on that base). Nothing is pushed.
- Settings can auto-accept cleanup gates. Both work settings run in SyncAiDync itself, so they
  act with no tab open. Start fills a manual check for any bare criterion.
- Finished, merged, and dropped works move off the board into a History list under Works. Open
  one to see its graph read-only (a finished worktree work keeps Merge into base…), or remove it
  from history (its sessions, branches, and files stay).
- The work graph works from the keyboard: arrow keys move between nodes, Home and End jump to the
  ends, and Alt+Enter opens the selected node's session. The graph is one tab stop.
- A failed node goes back to working when its session is resumed, and a node whose session ended
  when SyncAiDync last quit shows as failed instead of working.
- Long lines in a diff scroll sideways within their hunk, and added and removed lines keep their
  colour across the full width.

## 0.1.4

- Margins show as a brace rail beside their lines in Files View and Source, with a peek card on
  hover. Add a margin from any block in View, or take its lines from the selection in Source.
  The margin card floats over the file and closes on Esc, asking first if you have unsaved edits.
  Margins keep their full line range when the file around them moves.
- Changes compares against the base branch when a session’s start commit is gone, and says so.
- The top bar uses small icons with labels, and a workspace shows the session as a two-line title.
- **Fill** puts every tool as tabs in one panel that fills the window. **Panels** brings your
  arrangement back.
- Dragging or resizing a panel near the edge of the workspace keeps scrolling and makes room.

## 0.1.3

- Your move labels activity-based readiness. Quiet terminals can appear in the queue without
  triggering a ready alert. Claude Code and Cursor workspace trust prompts appear as Needs a look. Cursor’s run-once command prompt
  appears as Needs approval.
- Settings offers updates from published releases with matching downloads and checksums.
  The macOS app rebuilds the signed bundle when you run its update command.
- Release packaging checks the embedded web UI and starts and resumes a Shell from the archive.

## 0.1.2

- Shell is always offered as an agent, so every machine has a plain terminal session.
- Files keeps its tree current: it reloads when a session changes state, when you come back to
  the window, and from a reload button, so files an agent or terminal adds show up.
- New worktree has the folder picker; opening a git repository fills in Repository and its
  branches.
- The update notice in Settings gives the download command for your platform, replacing the
  running binary, instead of `cargo install`.

## 0.1.1

- Highlight TypeScript, TSX, and JSX files with their own grammar. Long `.ts` and `.tsx` files
  no longer lose their colours partway down.

## 0.1.0

- Start and resume Claude Code, Codex, Pi, and Cursor Agent sessions in local terminals.
- See which sessions are blocked on you or ready for you in Your move, with snooze, sounds,
  and desktop notifications.
- Use new worktrees, existing folders, or scratch folders with Terminal, Files, Changes,
  and Session tools.
- Review changes with a change map, notes, and a suggested read-through.
- Open and review GitHub pull requests, and save a draft review.
- Close out a session and save takeaways for future sessions.
- Import Claude Code history, open GitHub links from sessions, and check for new releases.
- Build an optional macOS app with native notifications, a Dock badge, and a global hotkey.
