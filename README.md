# SyncAiDync

[![Checks](https://github.com/cfcomputing/syncaidync/actions/workflows/check.yml/badge.svg)](https://github.com/cfcomputing/syncaidync/actions/workflows/check.yml)
[![Latest release](https://img.shields.io/github/v/release/cfcomputing/syncaidync)](https://github.com/cfcomputing/syncaidync/releases/latest)
[![MIT licence](https://img.shields.io/badge/licence-MIT-blue)](LICENSE)
![macOS and Linux](https://img.shields.io/badge/platform-macOS%20%7C%20Linux-lightgrey)

See which coding agent needs you next. SyncAiDync runs Claude Code, Codex, Pi, and Cursor Agent
on one local board. Open **Your move** to answer a question or approve the next step, then review
the changes beside the terminal.

[Website and demo](https://syncaidync.com/) · [Latest release](https://github.com/cfcomputing/syncaidync/releases/latest)

![Your move open on a board with three coding sessions](docs/img/board-night.png)

## Install

You need Git and macOS 13+ or Linux (x86_64 or aarch64). Shell works immediately. For an AI
session, install and sign in to the CLI you want to use. Pull requests also use a signed-in
GitHub CLI (`gh`). If `agent --version` reports Grok and you have a separate Cursor Agent
installation, set `SYNCAIDYNC_BIN_CURSOR` to its executable.

<details>
<summary><strong>macOS</strong> · Apple silicon and Intel</summary>

```sh
(
  set -e
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  cd "$tmp"
  asset="syncaidync-macos-universal"
  url="https://github.com/cfcomputing/syncaidync/releases/latest/download"
  curl -fLO "$url/$asset.tar.gz"
  curl -fLO "$url/$asset.tar.gz.sha256"
  shasum -a 256 -c "$asset.tar.gz.sha256"
  tar -xzf "$asset.tar.gz" syncaidync
  mkdir -p "$HOME/.local/bin"
  mv syncaidync "$HOME/.local/bin/"
  cd - >/dev/null
  "$HOME/.local/bin/syncaidync"
)
```

</details>

<details>
<summary><strong>Linux</strong> · x86_64 and aarch64</summary>

```sh
(
  set -e
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  cd "$tmp"
  asset="syncaidync-linux-$(uname -m)"
  url="https://github.com/cfcomputing/syncaidync/releases/latest/download"
  curl -fLO "$url/$asset.tar.gz"
  curl -fLO "$url/$asset.tar.gz.sha256"
  sha256sum -c "$asset.tar.gz.sha256"
  tar -xzf "$asset.tar.gz" syncaidync
  mkdir -p "$HOME/.local/bin"
  mv syncaidync "$HOME/.local/bin/"
  cd - >/dev/null
  "$HOME/.local/bin/syncaidync"
)
```

</details>

The command verifies the archive, installs the binary, and opens the board in your browser.
To launch it again, run `~/.local/bin/syncaidync`. The macOS binary is ad-hoc signed.
For a source install, run `cargo install --git https://github.com/cfcomputing/syncaidync --locked syncaidync`
with a stable Rust toolchain.

## Your first session

Press **Ask** (Alt+N) and tell the lead what you want, for example “Add CSV export to the
reports page in ~/code/app.” The lead drafts a work graph, starts its nodes, and writes what it
did to the **Journal**, where you can pin notes it should always keep in mind. Later messages
go to the same lead, which adds to running works, answers waiting sessions, or asks you.

To do it yourself, choose **New session** or **New work** inside Ask. **New session → Shell →
Scratch folder** tries the terminal; **New work** drafts a graph you edit before **Start**.

Open **Your move** when a session needs attention. Claude Code reports state through hooks.
Codex also uses turn signals. For Codex, Pi, and Cursor Agent, a quiet terminal can suggest
that the agent is ready while a command is still running. Your move labels these estimates.
Activity-based agents stay in the queue quietly when ready. Blocked sessions and finished
goals can still alert you.

## Review the changes

Open a session’s workspace and select **Changes**. Pick a changed file, read its diff, and
leave a note for the agent. The terminal stays within reach while you review.

![A workspace showing the retry limit diff and a review note](docs/img/workspace.png)

## Tour

- **Command center** opens on the graph. Pick a node to see its terminal output and ask the
  lead about it. Each node keeps its own unsent draft while you switch between nodes.
  **Show all** returns to the overview. **Ask** opens the lead conversation on its own.
- **Open** (Alt+O) opens any folder, or makes a new one, with Files beside a terminal and no
  agent. Opening the same folder again returns to the session it has.
- **Board** switches between rows, a grid, and free placement. Open a session for the full
  workspace or use its terminal from the card.
- **Your move** puts sessions that need you in one place. Snooze a session to hide it from
  Your move and Wake it when you want it back.
- **Workspace** opens Terminal, Files, Changes, and Session. Tools can be rearranged, opened
  in a separate window, or put together as tabs in one full-size panel with **Fill**.
- **Changes** compares the workspace with its starting point. Mark files as reviewed, add notes,
  follow the change map, or ask an agent to plan a read-through.
- **Pull requests** opens a GitHub pull request by URL or `owner/repo#number`. Start a review
  session with Terminal and Changes side by side, or add notes and prepare a draft review to
  submit on GitHub.
- **Goals** let you set checks for a session and review its report when it meets them. The report
  offers a local commit and, for a worktree, a merge into its base branch.
- **Work** drafts a graph of nodes from one task, picks a fit (agent) per node, and runs each as
  a goal-backed session. Frozen nodes stop at undo-priced gates; you can compile lessons, edit
  waiting nodes, and merge worktree branches into the base when the work is done.
- **Close out** lets you write or suggest takeaways, choose where to save them, and stop, remove,
  or leave the session running.
- **Import** brings an existing Claude Code conversation onto the board as an ended session that
  can be resumed.

## Keyboard shortcuts

| Shortcut | Action |
|---|---|
| `Alt+]` / `Alt+[` | Focus the next or previous session |
| `Alt+N` | Ask the lead |
| `Alt+O` | Open a folder |
| `Alt+Enter` | Open the focused session’s workspace |
| `Alt+Z` | Snooze or wake the focused session |
| `Alt+0` | Back to the command center or board |
| `Esc` | Close a dialog or menu |
| `Ctrl/Cmd+Enter` | Send the message in the Session tool |
| `Cmd+K` | Clear the focused terminal’s screen and scrollback |
| `Ctrl+Option+Cmd+S` | Show or hide the native macOS app |

## Configuration

| Environment variable | Purpose |
|---|---|
| `SYNCAIDYNC_HOME` | Data folder, defaults to `~/.syncaidync` |
| `SYNCAIDYNC_PORT` | Loopback port, defaults to `7717` |
| `SYNCAIDYNC_ROOTS` | Colon-separated directories to scan for Git repositories |
| `SYNCAIDYNC_NO_UPDATE_CHECK=1` | Disable the once-daily release check |
| `SYNCAIDYNC_BIN_CLAUDE`, `SYNCAIDYNC_BIN_CODEX`, `SYNCAIDYNC_BIN_PI`, `SYNCAIDYNC_BIN_CURSOR`, `SYNCAIDYNC_BIN_GH` | Optional overrides for installed CLI paths |
| `SYNCAIDYNC_WEB_DIR` | Serve local UI files from a folder |
| `SYNCAIDYNC_KEY` | Supply a launch key for a wrapper, generated fresh by default |

Settings checks GitHub for a published SyncAiDync release at most once a day. Set
`SYNCAIDYNC_NO_UPDATE_CHECK=1` to disable it.

## Security

- The server listens on `127.0.0.1` and requires a loopback Host header.
- The launch key stays in memory and signs the browser in from a URL fragment.
- An agent uses a session-scoped credential to report signals and usage for that session.
- The Files tool stays inside the session workspace and excludes `.git`.
- Sessions and logs are stored on this machine. Agent CLIs, Git, and `gh` make their own network
  requests. The release check contacts GitHub.

## macOS app

On macOS 13 or newer, install the Apple command line tools and fetch the Rust dependencies with
`cargo fetch --locked`. Run `mac/build.sh` to build the bundle offline and install it in
`~/Applications`. Use `mac/build.sh --build-only` to build in `target/mac`. The wrapper is
built locally and ad-hoc signed. It uses the same interface with a Dock badge, native notifications,
and a global hotkey.

## Development

The Rust server is in `crates/syncaidync`, pure logic is in `crates/syncaidync-core`, and the
browser UI is in `web/`. Run `scripts/dev.sh` to serve `web/` from disk, and reload the browser
after an edit. Run `scripts/check.sh` for the test suite, formatting, lints, and licence checks. See the [work orders](docs/plan/) for the project spec.

SyncAiDync is [MIT licensed](LICENSE). See the [third-party notices](THIRD_PARTY_NOTICES.md)
for vendored libraries.
