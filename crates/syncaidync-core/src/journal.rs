//! The lead's journal: what was asked, decided and done, and what happened in works.
//! Pure logic only; the binary stores `lead.json` and publishes entries.

use serde::{Deserialize, Serialize};

use crate::agents::AgentId;
use crate::work::{GateClass, NodeStatus, Work, WorkStatus, WorkWorkspace};

/// Past this many entries, the oldest unpinned events are trimmed first.
pub const MAX_ENTRIES: usize = 5_000;
pub const MAX_ENTRY_TEXT: usize = 4_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EntryKind {
    /// Something you asked the lead.
    Message,
    /// What the lead said back.
    Reply,
    /// Something the lead did, with its outcome.
    Action,
    /// Something that happened in a work.
    Event,
    /// A note, written by you or by the lead.
    Note,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Refs {
    #[serde(default)]
    pub work: Option<String>,
    #[serde(default)]
    pub node: Option<String>,
    #[serde(default)]
    pub session: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Entry {
    pub id: String,
    pub at: u64,
    pub kind: EntryKind,
    pub text: String,
    #[serde(default)]
    pub refs: Refs,
    #[serde(default)]
    pub pinned: bool,
    #[serde(default)]
    pub edited_at: Option<u64>,
    /// The lead turn that wrote it, when one did.
    #[serde(default)]
    pub turn: Option<String>,
    /// The lead asked you this. It stays open in Your move until it is `closed`.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub question: bool,
    /// A question you answered or dismissed, or one that no longer matters.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub closed: bool,
    /// Set on a question about which folder to work in: the request it came from. The answer
    /// carries on with that request, after a reload or a restart too.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub folder_for: Option<String>,
}

/// The lead's ongoing conversation with its agent: each turn continues it, so the lead
/// remembers what was said rather than only what the journal keeps.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LeadThread {
    /// The agent that holds the conversation; another agent starts a new one.
    pub agent: AgentId,
    /// The conversation's id in that agent.
    pub id: String,
    /// Turns taken in it so far.
    pub turns: u32,
    /// When it started, in ms.
    pub started_at: u64,
    /// When its last turn started, in ms: journal entries from then on are new to it.
    pub last_at: u64,
}

/// After this many turns the lead starts a new conversation, carrying the journal over.
pub const MAX_THREAD_TURNS: u32 = 60;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LeadSettings {
    #[serde(default = "default_agent")]
    pub agent: AgentId,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default = "default_workspace")]
    pub workspace: WorkWorkspace,
    #[serde(default = "default_true")]
    pub follow_up: bool,
    #[serde(default = "default_auto_turns")]
    pub max_auto_turns_per_hour: u32,
}

fn default_agent() -> AgentId {
    AgentId::Claude
}
fn default_workspace() -> WorkWorkspace {
    WorkWorkspace::Scratch
}
fn default_true() -> bool {
    true
}
fn default_auto_turns() -> u32 {
    12
}

impl Default for LeadSettings {
    fn default() -> Self {
        Self {
            agent: default_agent(),
            model: None,
            workspace: default_workspace(),
            follow_up: true,
            max_auto_turns_per_hour: default_auto_turns(),
        }
    }
}

/// Trim and check entry text. Empty or too long is refused.
pub fn clean_text(text: &str) -> Result<String, String> {
    let t = text.trim();
    if t.is_empty() {
        return Err("Write something first.".into());
    }
    if t.chars().count() > MAX_ENTRY_TEXT {
        return Err(format!("Keep an entry under {MAX_ENTRY_TEXT} characters."));
    }
    Ok(t.to_string())
}

/// Change an entry's text and/or pin. Text edits mark it edited; pinning alone does not.
pub fn edit_entry(
    entry: &mut Entry,
    text: Option<&str>,
    pinned: Option<bool>,
    at: u64,
) -> Result<bool, String> {
    let mut changed = false;
    if let Some(t) = text {
        let t = clean_text(t)?;
        if t != entry.text {
            entry.text = t;
            entry.edited_at = Some(at);
            changed = true;
        }
    }
    if let Some(p) = pinned {
        if p != entry.pinned {
            entry.pinned = p;
            changed = true;
        }
    }
    Ok(changed)
}

/// Close the questions that have a message to the lead after them: how a journal written
/// before questions were answered one by one says they are settled.
pub fn close_answered(entries: &mut [Entry]) {
    let Some(last) = entries.iter().rposition(|e| e.kind == EntryKind::Message) else {
        return;
    };
    for e in &mut entries[..last] {
        e.closed |= e.question;
    }
}

/// Keep the journal under `max`: drop the oldest unpinned events, then the oldest unpinned
/// entries of any kind. Pinned entries always stay. Returns the ids removed.
pub fn trim(entries: &mut Vec<Entry>, max: usize) -> Vec<String> {
    let mut removed = Vec::new();
    for only_events in [true, false] {
        if entries.len() <= max {
            break;
        }
        let mut excess = entries.len() - max;
        // Entries are kept oldest first, so the first matches are the oldest.
        entries.retain(|e| {
            let drop = excess > 0 && !e.pinned && (!only_events || e.kind == EntryKind::Event);
            if drop {
                excess -= 1;
                removed.push(e.id.clone());
            }
            !drop
        });
    }
    removed
}

/// One event a change to a work produced: its text and what it points at.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WorkEvent {
    pub text: String,
    pub refs: Refs,
    /// The lead should look at this one by itself (when follow-ups are on).
    pub follow_up: bool,
}

fn gate_label(class: GateClass) -> &'static str {
    match class {
        GateClass::OneClick => "one-click undo",
        GateClass::Cleanup => "cleanup undo",
        GateClass::NoUndo => "no undo",
    }
}

fn started_text(title: &str, nodes: usize) -> String {
    format!(
        "Work “{title}” started with {nodes} node{}.",
        if nodes == 1 { "" } else { "s" }
    )
}

/// Turn one stored change to a work into journal events, by comparing it with how it was.
/// `before` is None for a work that was just started.
pub fn work_events(before: Option<&Work>, after: &Work) -> Vec<WorkEvent> {
    let mut out = Vec::new();
    let title = &after.title;
    let refs = |node: Option<&str>, session: Option<&str>| Refs {
        work: Some(after.id.clone()),
        node: node.map(str::to_string),
        session: session.map(str::to_string),
    };

    let Some(before) = before else {
        let n = after.nodes.len();
        out.push(WorkEvent {
            follow_up: false,
            text: if after.status == WorkStatus::Drafting {
                format!("Work “{title}” is drafted with {n} nodes. It waits for your Start.")
            } else {
                started_text(title, n)
            },
            refs: refs(None, None),
        });
        return out;
    };

    if before.status == WorkStatus::Drafting && after.status != WorkStatus::Dropped {
        // Editing a draft is not news; starting it is.
        if after.status == WorkStatus::Drafting {
            return out;
        }
        out.push(WorkEvent {
            follow_up: false,
            text: started_text(title, after.nodes.len()),
            refs: refs(None, None),
        });
    }

    for node in &after.nodes {
        let name = &node.title;
        let session = node.session.as_deref();
        let Some(prev) = before.nodes.iter().find(|p| p.id == node.id) else {
            out.push(WorkEvent {
                follow_up: false,
                text: format!("Node “{name}” added to “{title}”."),
                refs: refs(Some(&node.id), session),
            });
            continue;
        };
        if prev.status != node.status {
            let text = match node.status {
                NodeStatus::Working
                    if prev.status == NodeStatus::Failed && prev.session != node.session =>
                {
                    Some(format!("Node “{name}” was retried in a new session."))
                }
                NodeStatus::Working if prev.status == NodeStatus::Failed => {
                    Some(format!("Node “{name}” is working again."))
                }
                NodeStatus::Working => Some(format!("Node “{name}” started.")),
                NodeStatus::Frozen => Some(format!("Node “{name}” met its goal and froze.")),
                NodeStatus::Failed => Some(format!(
                    "Node “{name}” failed: its session ended before the goal was met."
                )),
                NodeStatus::Dropped => Some(format!("Node “{name}” was dropped.")),
                NodeStatus::Waiting if prev.status == NodeStatus::Failed => {
                    Some(format!("Node “{name}” will be retried."))
                }
                _ => None,
            };
            if let Some(text) = text {
                out.push(WorkEvent {
                    follow_up: node.status == NodeStatus::Failed,
                    text,
                    refs: refs(Some(&node.id), session),
                });
            }
        }
        let was_open = before.gates.iter().any(|g| g.node == node.id);
        let is_open = after.gates.iter().find(|g| g.node == node.id);
        match (was_open, is_open) {
            (false, Some(g)) => {
                let paths = match g.paths.len() {
                    0 => "changed paths unknown".to_string(),
                    1 => "1 path changed".to_string(),
                    n => format!("{n} paths changed"),
                };
                out.push(WorkEvent {
                    follow_up: false,
                    text: format!("Gate on “{name}”: {} ({paths}).", gate_label(g.class)),
                    refs: refs(Some(&node.id), session),
                });
            }
            (true, None) if node.gate.as_ref().is_some_and(|g| g.accepted) => {
                out.push(WorkEvent {
                    follow_up: false,
                    text: format!("Gate on “{name}” accepted."),
                    refs: refs(Some(&node.id), session),
                });
            }
            _ => {}
        }
    }

    if before.status != after.status {
        let text = match after.status {
            WorkStatus::Done => Some(format!("Work “{title}” is done.")),
            WorkStatus::Gated => Some(format!("Work “{title}” is waiting at a gate.")),
            WorkStatus::Dropped => Some(format!("Work “{title}” was dropped.")),
            _ => None,
        };
        if let Some(text) = text {
            out.push(WorkEvent {
                follow_up: false,
                text,
                refs: refs(None, None),
            });
        }
    }
    if before.merged_at.is_none() && after.merged_at.is_some() {
        out.push(WorkEvent {
            follow_up: false,
            text: format!("Work “{title}” was merged into its base."),
            refs: refs(None, None),
        });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::goal::NewGoal;
    use crate::work::{Fit, Frozen, Gate, Node, NodeKind, PendingGate};

    fn node(id: &str, status: NodeStatus) -> Node {
        Node {
            id: id.into(),
            title: format!("Title {id}"),
            kind: NodeKind::Fix,
            brief: String::new(),
            depends_on: vec![],
            fit: Fit {
                agent: AgentId::Claude,
                model: None,
            },
            goal: serde_json::from_value::<NewGoal>(serde_json::json!({
                "text": "t", "criteria": [{ "id": "k1", "text": "x" }], "checks": [],
                "limits": { "rounds": 3, "cost_usd": null, "minutes": null },
                "baseline_on": false,
                "reviewer": { "on": false, "agent": null, "model": null }
            }))
            .unwrap(),
            session: Some(format!("s-{id}")),
            status,
            frozen: None,
            gate: None,
            lead_retries: 0,
        }
    }

    fn work(nodes: Vec<Node>, status: WorkStatus) -> Work {
        Work {
            id: "w1".into(),
            title: "Export".into(),
            prompt: "p".into(),
            status,
            autonomy: false,
            workspace: WorkWorkspace::Scratch,
            nodes,
            gates: vec![],
            merged_at: None,
            upgrades: vec![],
            created_at: 1,
            updated_at: 1,
        }
    }

    fn texts(ev: &[WorkEvent]) -> Vec<&str> {
        ev.iter().map(|e| e.text.as_str()).collect()
    }

    #[test]
    fn a_new_work_is_one_started_event() {
        let w = work(vec![node("n1", NodeStatus::Working)], WorkStatus::Running);
        let ev = work_events(None, &w);
        assert_eq!(texts(&ev), ["Work “Export” started with 1 node."]);
        assert_eq!(ev[0].refs.work.as_deref(), Some("w1"));
    }

    #[test]
    fn freeze_with_a_gate_then_accept_then_done_and_merged() {
        let before = work(vec![node("n1", NodeStatus::Working)], WorkStatus::Running);
        let mut frozen = before.clone();
        frozen.nodes[0].status = NodeStatus::Frozen;
        frozen.nodes[0].frozen = Some(Frozen {
            at: 2,
            fingerprint: "f".into(),
            paths: vec![],
        });
        frozen.nodes[0].gate = Some(Gate {
            class: GateClass::Cleanup,
            paths: vec![],
            accepted: false,
            at: 2,
        });
        frozen.gates = vec![PendingGate {
            node: "n1".into(),
            class: GateClass::Cleanup,
            paths: vec![],
            at: 2,
        }];
        frozen.status = WorkStatus::Gated;
        let ev = work_events(Some(&before), &frozen);
        assert_eq!(
            texts(&ev),
            [
                "Node “Title n1” met its goal and froze.",
                "Gate on “Title n1”: cleanup undo (changed paths unknown).",
                "Work “Export” is waiting at a gate.",
            ]
        );
        assert_eq!(ev[0].refs.node.as_deref(), Some("n1"));
        assert_eq!(ev[0].refs.session.as_deref(), Some("s-n1"));

        let mut accepted = frozen.clone();
        accepted.gates.clear();
        accepted.nodes[0].gate.as_mut().unwrap().accepted = true;
        accepted.status = WorkStatus::Done;
        assert_eq!(
            texts(&work_events(Some(&frozen), &accepted)),
            ["Gate on “Title n1” accepted.", "Work “Export” is done."]
        );

        let mut merged = accepted.clone();
        merged.merged_at = Some(9);
        assert_eq!(
            texts(&work_events(Some(&accepted), &merged)),
            ["Work “Export” was merged into its base."]
        );
        assert!(work_events(Some(&merged), &merged).is_empty());
    }

    #[test]
    fn failure_retry_resume_add_and_drop() {
        let before = work(
            vec![
                node("n1", NodeStatus::Working),
                node("n2", NodeStatus::Waiting),
            ],
            WorkStatus::Running,
        );
        let mut failed = before.clone();
        failed.nodes[0].status = NodeStatus::Failed;
        assert_eq!(
            texts(&work_events(Some(&before), &failed)),
            ["Node “Title n1” failed: its session ended before the goal was met."]
        );
        let mut resumed = failed.clone();
        resumed.nodes[0].status = NodeStatus::Working;
        assert_eq!(
            texts(&work_events(Some(&failed), &resumed)),
            ["Node “Title n1” is working again."]
        );
        let mut respawned = failed.clone();
        respawned.nodes[0].status = NodeStatus::Working;
        respawned.nodes[0].session = Some("s-new".into());
        assert_eq!(
            texts(&work_events(Some(&failed), &respawned)),
            ["Node “Title n1” was retried in a new session."]
        );
        let mut retried = failed.clone();
        retried.nodes[0].status = NodeStatus::Waiting;
        assert_eq!(
            texts(&work_events(Some(&failed), &retried)),
            ["Node “Title n1” will be retried."]
        );
        let mut grown = before.clone();
        grown.nodes.push(node("n3", NodeStatus::Waiting));
        grown.nodes[1].status = NodeStatus::Dropped;
        assert_eq!(
            texts(&work_events(Some(&before), &grown)),
            [
                "Node “Title n2” was dropped.",
                "Node “Title n3” added to “Export”."
            ]
        );
    }

    fn entry(id: &str, kind: EntryKind, pinned: bool) -> Entry {
        Entry {
            question: false,
            closed: false,
            folder_for: None,
            id: id.into(),
            at: 1,
            kind,
            text: id.into(),
            refs: Refs::default(),
            pinned,
            edited_at: None,
            turn: None,
        }
    }

    #[test]
    fn trimming_drops_old_events_first_and_never_pinned() {
        let mut v = vec![
            entry("a", EntryKind::Event, true),
            entry("b", EntryKind::Message, false),
            entry("c", EntryKind::Event, false),
            entry("d", EntryKind::Note, false),
            entry("e", EntryKind::Event, false),
        ];
        assert_eq!(trim(&mut v, 3), ["c", "e"]);
        assert_eq!(trim(&mut v, 2), ["b"]);
        assert_eq!(trim(&mut v, 1), ["d"]);
        assert_eq!(v.len(), 1);
        assert_eq!(trim(&mut v, 0), Vec::<String>::new());
        assert_eq!(v[0].id, "a");
    }

    #[test]
    fn edits_trim_text_mark_edited_and_refuse_bad_text() {
        let mut e = entry("a", EntryKind::Event, false);
        assert!(edit_entry(&mut e, Some("  new text "), None, 5).unwrap());
        assert_eq!(e.text, "new text");
        assert_eq!(e.edited_at, Some(5));
        assert!(edit_entry(&mut e, None, Some(true), 6).unwrap());
        assert_eq!(e.edited_at, Some(5));
        assert!(!edit_entry(&mut e, Some("new text"), Some(true), 7).unwrap());
        assert!(edit_entry(&mut e, Some("   "), None, 8).is_err());
        assert!(edit_entry(&mut e, Some(&"x".repeat(MAX_ENTRY_TEXT + 1)), None, 8).is_err());
    }

    #[test]
    fn settings_default_and_fill_missing_fields() {
        let s: LeadSettings = serde_json::from_str("{}").unwrap();
        assert_eq!(s, LeadSettings::default());
        assert!(s.follow_up);
    }

    #[test]
    fn a_drafted_work_is_news_when_drafted_and_when_started() {
        let two = || {
            vec![
                node("n1", NodeStatus::Waiting),
                node("n2", NodeStatus::Waiting),
            ]
        };
        let draft = work(two(), WorkStatus::Drafting);
        let ev = work_events(None, &draft);
        assert_eq!(ev.len(), 1);
        assert!(ev[0].text.ends_with("It waits for your Start."), "{ev:?}");

        let mut edited = draft.clone();
        edited.nodes.push(node("n3", NodeStatus::Waiting));
        assert!(work_events(Some(&draft), &edited).is_empty());

        let mut running = draft.clone();
        running.status = WorkStatus::Running;
        running.nodes[0].status = NodeStatus::Working;
        let ev = work_events(Some(&draft), &running);
        let t = texts(&ev);
        assert_eq!(t.len(), 2, "{t:?}");
        assert!(t[0].contains("started with 2 nodes"), "{t:?}");

        let mut dropped = draft.clone();
        crate::work::drop_work(&mut dropped, 5);
        let ev = work_events(Some(&draft), &dropped);
        assert!(texts(&ev).iter().any(|t| t.contains("was dropped")));
    }

    #[test]
    fn questions_before_your_last_message_are_settled() {
        let mut list: Vec<Entry> = ["q", "m", "q"]
            .iter()
            .map(|k| Entry {
                id: "e".into(),
                at: 1,
                kind: if *k == "m" {
                    EntryKind::Message
                } else {
                    EntryKind::Action
                },
                text: "x".into(),
                refs: Refs::default(),
                pinned: false,
                edited_at: None,
                turn: None,
                question: *k == "q",
                closed: false,
                folder_for: None,
            })
            .collect();
        close_answered(&mut list);
        let closed: Vec<bool> = list.iter().map(|e| e.closed).collect();
        assert_eq!(closed, [true, false, false]);
    }
}
