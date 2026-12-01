# Changelog

## Unreleased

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
