//! Pure logic for SyncAiDync.
//!
//! This crate has no I/O: no file system, no network, no process, no clock.
//! Callers pass in text and the current time.

#![forbid(unsafe_code)]

pub mod agents;
pub mod ask;
pub mod changemap;
pub mod diff;
pub mod goal;
pub mod imports;
pub mod journal;
pub mod json_extract;
pub mod keeper;
pub mod lead;
pub mod model;
pub mod pulls;
pub mod readplan;
pub mod review;
pub mod ring;
pub mod signal;
pub mod startup;
pub mod takeaways;
pub mod time;
pub mod transcript;
pub mod version;
pub mod work;

pub use agents::{
    adapter_for, claude_ids, shell_question, ActivityEvent, ActivityWatcher, Adapter, AgentId,
    ClaudeAdapter, CodexAdapter, CursorAdapter, LaunchPlan, LaunchRequest, Observes, OneShotPlan,
    PiAdapter, ShellAdapter,
};
pub use changemap::{
    build_map, file_digest, groups, hunk_id, language_for, stamp, untracked_file, ChangeBase,
    ChangeGroup, ChangeHead, ChangeMap, ChangeSet, MapEdge, MapNode, MAX_FILES, MAX_IMPORTER_NODES,
    MAX_LINES_PER_FILE, MAX_UNTRACKED, MAX_UNTRACKED_BYTES,
};
pub use diff::{parse as parse_diff, DiffLine, FileDiff, FileStatus, Hunk, LineKind};
pub use goal::{CheckOutcome, Decision, Goal, GoalStatus, NewGoal, PauseReason};
pub use journal::{
    clean_text as clean_entry_text, edit_entry, trim as trim_journal, work_events, Entry,
    EntryKind, LeadSettings, LeadThread, Refs, WorkEvent, MAX_ENTRIES, MAX_ENTRY_TEXT,
    MAX_THREAD_TURNS,
};
pub use json_extract::extract_json;
pub use lead::{
    action_summary, approval_input, asks_folder, build_next_turn_prompt as build_lead_next_prompt,
    build_turn_prompt as build_lead_prompt, check_chosen_workspace, check_draft_rights,
    describe_about, describe_workspace, entries_since, folder_answer_input,
    folder_problem_question, follow_up_input, gate_input, node_from_action,
    parse_reply as parse_lead_reply, pause_event, pause_input, question_input, repo_by_name,
    result_input, select_journal, take_approval_turn, take_auto_turn,
    validate_action as validate_lead_action, LeadAction, LeadReply, LeadState, NodeBrief,
    SessionBrief, TurnWorkspace as LeadTurnWorkspace, WorkBrief, JOURNAL_BUDGET, MAX_PLANNING,
};
pub use model::{
    default_title, mark_ended, mark_launching, mark_startup_blocked, push_tool, set_title, Blocked,
    BlockedKind, NewSession, Session, State, ToolUse, Usage, Workspace, WorkspaceKind,
};
pub use pulls::{
    draft_payload, parse_ref, progress_for, remote_matches, Pull, PullProgress, PullRef,
};
pub use readplan::{
    build_prompt, parse_reply, Checkpoint, ReadPlan, DEFAULT_BUDGET as READPLAN_BUDGET,
};
pub use review::{Review, ReviewNote, MAX_NOTES, MAX_NOTE_CHARS, MAX_OVERALL_CHARS};
pub use ring::ByteRing;
pub use signal::{apply, Signal};
pub use startup::{find_marker, normalize_tail, strip_ansi, Marker};
pub use takeaways::{
    build_prompt as build_takeaways_prompt, destination as takeaway_destination, lesson_lines,
    merge as merge_takeaways, normalize_takeaway, parse_reply as parse_takeaways_reply,
    pick_lessons, read_lessons, stamp as takeaway_stamp, title_key, with_lessons, DestCtx, Lesson,
    Takeaway, MAX_SESSION_LESSONS, MAX_SESSION_LESSON_CHARS,
};
pub use transcript::{condense_claude, condense_terminal, DEFAULT_BUDGET as TRANSCRIPT_BUDGET};
pub use work::{
    accept_cleanup_gates, accept_gate, add_node, adopt_session, apply_fit,
    build_draft_prompt as build_work_draft_prompt, build_postmortem_prompt, classify_gate,
    draft_work, drop_node, drop_work, edit_node, edit_node_goal, freeze_node, lead_may_accept,
    mark_node_failed, mark_ready, mark_working, new_cleanup_gates, new_work, node_autonomy,
    node_prompt, parse_draft as parse_work_draft, ready_nodes, refresh_status, resume_node,
    retry_node, retry_node_by_lead, set_node_deps, start_draft, summarize_work, validate_start,
    wants_auto_merge, DoneNote, Draft as WorkDraft, Fit, Frozen, Gate, GateClass, Node, NodeEdit,
    NodeKind, NodeStatus, PendingGate, Work, WorkSettings, WorkStatus, WorkWorkspace,
    MAX_LEAD_RETRIES, MAX_LESSONS,
};
