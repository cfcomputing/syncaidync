//! The lead's journal and settings, saved in `lead.json`.

use std::path::Path;
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use syncaidync_core::{
    action_summary, build_lead_prompt, clean_entry_text, edit_entry, node_from_action,
    parse_lead_reply, select_journal, trim_journal, validate_lead_action, work_events, AgentId,
    Entry, EntryKind, GoalStatus, LeadAction, LeadSettings, LeadState, Node, NodeBrief, Refs,
    SessionBrief, Work, WorkBrief, WorkStatus, JOURNAL_BUDGET, MAX_ENTRIES, MAX_ENTRY_TEXT,
};
use tokio::sync::Mutex;

use crate::http::error::ApiError;
use crate::http::sse::Hub;
use crate::ids::uuid_v4;
use crate::registry::Registry;
use crate::store::{self, Saver};
use crate::works::{self, Works};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LeadFile {
    pub version: u32,
    #[serde(default)]
    pub settings: LeadSettings,
    #[serde(default)]
    pub journal: Vec<Entry>,
}

impl Default for LeadFile {
    fn default() -> Self {
        Self {
            version: 1,
            settings: LeadSettings::default(),
            journal: Vec::new(),
        }
    }
}

pub struct Lead {
    inner: Mutex<LeadFile>,
    saver: Saver<LeadFile>,
    hub: Hub,
    /// One turn at a time; asks made during a turn wait their turn.
    turn: Mutex<()>,
    thinking: std::sync::atomic::AtomicBool,
}

impl Lead {
    pub fn load(home: &Path, hub: Hub) -> Arc<Self> {
        let path = home.join("lead.json");
        let file = match store::load::<LeadFile>(&path) {
            Ok(Some(f)) => f,
            _ => LeadFile::default(),
        };
        Arc::new(Self {
            inner: Mutex::new(file),
            saver: Saver::new(path),
            hub,
            turn: Mutex::new(()),
            thinking: std::sync::atomic::AtomicBool::new(false),
        })
    }

    pub fn thinking(&self) -> bool {
        self.thinking.load(std::sync::atomic::Ordering::Relaxed)
    }

    fn set_thinking(&self, on: bool, turn: &str) {
        self.thinking
            .store(on, std::sync::atomic::Ordering::Relaxed);
        self.hub.publish(
            "lead_turn",
            &serde_json::json!({ "turn": turn, "state": if on { "thinking" } else { "idle" } }),
        );
    }

    /// Take a message for the lead: write it to the journal, then run a turn in the
    /// background. Returns the turn id.
    pub async fn ask(
        self: &Arc<Self>,
        text: &str,
        reg: Arc<Registry>,
        works: Arc<Works>,
    ) -> Result<String, ApiError> {
        let turn = uuid_v4();
        let entry = self
            .add(
                EntryKind::Message,
                text,
                Refs::default(),
                false,
                Some(turn.clone()),
            )
            .await?;
        let lead = self.clone();
        let id = turn.clone();
        tokio::spawn(async move {
            lead.run_turn(&id, &entry.text, reg, works).await;
        });
        Ok(turn)
    }

    async fn run_turn(&self, turn: &str, input: &str, reg: Arc<Registry>, works: Arc<Works>) {
        let _one = self.turn.lock().await;
        self.set_thinking(true, turn);
        let settings = self.inner.lock().await.settings.clone();
        let state = board_state(&reg, &works).await;
        let journal = self.inner.lock().await.journal.clone();
        // The message itself goes in NOW, not twice.
        let earlier: Vec<Entry> = journal
            .into_iter()
            .filter(|e| e.turn.as_deref() != Some(turn))
            .collect();
        let prompt = build_lead_prompt(&select_journal(&earlier, JOURNAL_BUDGET), &state, input);
        let answer = crate::oneshot::run(settings.agent, settings.model.as_deref(), &prompt).await;
        let reply = match answer {
            Err(e) => Err(e.into_api().message),
            Ok(text) => parse_lead_reply(&text),
        };
        let at = Some(turn.to_string());
        match reply {
            Err(why) => {
                let _ = self
                    .add(
                        EntryKind::Reply,
                        &format!("I could not finish this turn: {why}"),
                        Refs::default(),
                        false,
                        at.clone(),
                    )
                    .await;
            }
            Ok(reply) => {
                if !reply.reply.is_empty() {
                    let _ = self
                        .add(
                            EntryKind::Reply,
                            &reply.reply,
                            Refs::default(),
                            false,
                            at.clone(),
                        )
                        .await;
                }
                let mut started = 0;
                for action in &reply.actions {
                    let (outcome, refs) = match validate_lead_action(action, &state, started) {
                        Err(why) => (Err(why), Refs::default()),
                        Ok(()) => {
                            if matches!(action, LeadAction::StartWork { .. }) {
                                started += 1;
                            }
                            self.carry_out(action, &settings, &state, &reg, &works, turn)
                                .await
                        }
                    };
                    // A note writes itself; everything else gets a line saying what happened.
                    if matches!(action, LeadAction::Note { .. }) && outcome.is_ok() {
                        continue;
                    }
                    let line = match &outcome {
                        Ok(done) => action_summary(action, Ok(done)),
                        Err(why) => action_summary(action, Err(why)),
                    };
                    let line: String = line.chars().take(MAX_ENTRY_TEXT).collect();
                    let question = matches!(action, LeadAction::AskUser { .. }) && outcome.is_ok();
                    let _ = self
                        .add_entry(EntryKind::Action, &line, refs, false, at.clone(), question)
                        .await;
                }
            }
        }
        self.set_thinking(false, turn);
    }

    /// Run one checked action through the same code the board uses.
    async fn carry_out(
        &self,
        action: &LeadAction,
        settings: &LeadSettings,
        state: &LeadState,
        reg: &Arc<Registry>,
        works: &Arc<Works>,
        turn: &str,
    ) -> (Result<String, String>, Refs) {
        let err = |e: ApiError| e.message;
        match action {
            LeadAction::StartWork {
                prompt,
                title,
                workspace,
            } => {
                let ws = workspace
                    .clone()
                    .unwrap_or_else(|| settings.workspace.clone());
                let installed = works::installed_agents();
                let draft = match works
                    .draft(
                        settings.agent,
                        settings.model.as_deref(),
                        prompt,
                        &works::workspace_to_create(&ws),
                        &installed,
                    )
                    .await
                {
                    Ok(d) => d,
                    Err(e) => return (Err(err(e)), Refs::default()),
                };
                let nodes: Vec<Node> = match serde_json::from_value(draft["nodes"].clone()) {
                    Ok(n) => n,
                    Err(_) => {
                        return (
                            Err("The drafted graph was not usable.".into()),
                            Refs::default(),
                        )
                    }
                };
                let title = title
                    .clone()
                    .filter(|t| !t.trim().is_empty())
                    .or_else(|| draft["title"].as_str().map(str::to_string))
                    .unwrap_or_else(|| prompt.chars().take(80).collect());
                match works
                    .start(
                        title.trim().to_string(),
                        prompt.clone(),
                        false,
                        ws,
                        nodes,
                        reg.clone(),
                    )
                    .await
                {
                    Ok(w) => (
                        Ok(format!(
                            "started “{}” with {} node{}",
                            w.title,
                            w.nodes.len(),
                            if w.nodes.len() == 1 { "" } else { "s" }
                        )),
                        Refs {
                            work: Some(w.id),
                            ..Refs::default()
                        },
                    ),
                    Err(e) => (Err(err(e)), Refs::default()),
                }
            }
            LeadAction::AddNode {
                work,
                title,
                kind,
                goal,
                done_when,
                depends_on,
                agent,
            } => {
                let ids: Vec<String> = state
                    .works
                    .iter()
                    .find(|w| &w.id == work)
                    .map(|w| w.nodes.iter().map(|n| n.id.clone()).collect())
                    .unwrap_or_default();
                let fit = agent
                    .or_else(|| {
                        state
                            .agents
                            .contains(&settings.agent)
                            .then_some(settings.agent)
                    })
                    .or_else(|| state.agents.first().copied())
                    .unwrap_or(AgentId::Claude);
                let node = node_from_action(title, *kind, goal, done_when, depends_on, fit, &ids);
                let refs = Refs {
                    work: Some(work.clone()),
                    node: Some(node.id.clone()),
                    session: None,
                };
                match works.add_node(work, node, reg.clone()).await {
                    Ok(_) => (Ok("added".into()), refs),
                    Err(e) => (Err(err(e)), refs),
                }
            }
            LeadAction::Send { session, text } => {
                let refs = session_refs(state, session);
                match reg.send(session, text.trim(), true).await {
                    Ok(()) => (Ok("sent".into()), refs),
                    Err(e) => (Err(e.into_api().message), refs),
                }
            }
            LeadAction::More { session, text } => {
                let refs = session_refs(state, session);
                match crate::goals::keep_working(reg.clone(), session.clone(), text.clone(), None)
                    .await
                {
                    Ok(_) => (Ok("sent".into()), refs),
                    Err(e) => (Err(e.into_api().message), refs),
                }
            }
            LeadAction::Retry { work, node } => {
                let refs = Refs {
                    work: Some(work.clone()),
                    node: Some(node.clone()),
                    session: None,
                };
                match works.retry(work, node, reg.clone()).await {
                    Ok(_) => (Ok("started again".into()), refs),
                    Err(e) => (Err(err(e)), refs),
                }
            }
            LeadAction::AskUser { .. } => (Ok(String::new()), Refs::default()),
            LeadAction::Note { text, pinned } => {
                match self
                    .add(
                        EntryKind::Note,
                        text,
                        Refs::default(),
                        *pinned,
                        Some(turn.to_string()),
                    )
                    .await
                {
                    Ok(_) => (Ok(String::new()), Refs::default()),
                    Err(e) => (Err(err(e)), Refs::default()),
                }
            }
        }
    }

    pub async fn snapshot(&self) -> LeadFile {
        self.inner.lock().await.clone()
    }

    async fn save(&self, file: &LeadFile) {
        self.saver.queue(file.clone()).await;
    }

    pub async fn flush(&self) {
        self.saver.flush().await;
    }

    /// Append an entry, trim past the cap, publish, save.
    pub async fn add(
        &self,
        kind: EntryKind,
        text: &str,
        refs: Refs,
        pinned: bool,
        turn: Option<String>,
    ) -> Result<Entry, ApiError> {
        self.add_entry(kind, text, refs, pinned, turn, false).await
    }

    /// Like `add`, and `question` marks something the lead asks you.
    pub async fn add_entry(
        &self,
        kind: EntryKind,
        text: &str,
        refs: Refs,
        pinned: bool,
        turn: Option<String>,
        question: bool,
    ) -> Result<Entry, ApiError> {
        let text = clean_entry_text(text).map_err(ApiError::unprocessable)?;
        let entry = Entry {
            id: uuid_v4(),
            at: now_ms(),
            kind,
            text,
            refs,
            pinned,
            edited_at: None,
            turn,
            question,
        };
        let mut g = self.inner.lock().await;
        g.journal.push(entry.clone());
        let gone = trim_journal(&mut g.journal, MAX_ENTRIES);
        self.hub.publish("lead_entry", &entry);
        for id in gone {
            self.hub
                .publish("lead_entry_gone", &serde_json::json!({ "id": id }));
        }
        self.save(&g).await;
        Ok(entry)
    }

    /// Write what a stored change to a work produced. Generated text never fails the change.
    pub async fn record_work(&self, before: Option<&Work>, after: &Work) {
        for ev in work_events(before, after) {
            let text: String = ev.text.chars().take(MAX_ENTRY_TEXT).collect();
            let _ = self
                .add(EntryKind::Event, &text, ev.refs, false, None)
                .await;
        }
    }

    pub async fn edit(
        &self,
        id: &str,
        text: Option<&str>,
        pinned: Option<bool>,
    ) -> Result<Entry, ApiError> {
        let mut g = self.inner.lock().await;
        let entry = g
            .journal
            .iter_mut()
            .find(|e| e.id == id)
            .ok_or_else(|| ApiError::not_found("No journal entry with that id."))?;
        let changed = edit_entry(entry, text, pinned, now_ms()).map_err(ApiError::unprocessable)?;
        let entry = entry.clone();
        if changed {
            self.hub.publish("lead_entry", &entry);
            self.save(&g).await;
        }
        Ok(entry)
    }

    pub async fn delete(&self, id: &str) -> Result<(), ApiError> {
        let mut g = self.inner.lock().await;
        let before = g.journal.len();
        g.journal.retain(|e| e.id != id);
        if g.journal.len() == before {
            return Err(ApiError::not_found("No journal entry with that id."));
        }
        self.hub
            .publish("lead_entry_gone", &serde_json::json!({ "id": id }));
        self.save(&g).await;
        Ok(())
    }

    pub async fn set_settings(&self, next: LeadSettings) -> LeadSettings {
        let mut g = self.inner.lock().await;
        g.settings = next.clone();
        self.hub.publish("lead_settings", &next);
        self.save(&g).await;
        next
    }
}

fn session_refs(state: &LeadState, id: &str) -> Refs {
    let s = state.sessions.iter().find(|s| s.id == id);
    Refs {
        work: s.and_then(|s| s.work.clone()),
        node: s.and_then(|s| s.node.clone()),
        session: Some(id.to_string()),
    }
}

/// What the lead is shown about the board: works that are not dropped (newest first, at most
/// 20) and sessions that are not archived (most recently changed first, at most 40).
pub async fn board_state(reg: &Registry, works: &Works) -> LeadState {
    let mut all_works = works.list().await;
    all_works.retain(|w| w.status != WorkStatus::Dropped);
    all_works.truncate(20);
    let works = all_works
        .into_iter()
        .map(|w| {
            let gated: Vec<String> = w.gates.iter().map(|g| g.node.clone()).collect();
            WorkBrief {
                merged: w.merged_at.is_some(),
                nodes: w
                    .nodes
                    .iter()
                    .map(|n| NodeBrief {
                        id: n.id.clone(),
                        title: n.title.clone(),
                        status: n.status,
                        session: n.session.clone(),
                        gate: gated.contains(&n.id),
                    })
                    .collect(),
                id: w.id,
                title: w.title,
                status: w.status,
            }
        })
        .collect();
    let mut sessions = reg.list().await;
    sessions.retain(|s| !s.archived);
    sessions.sort_by_key(|s| std::cmp::Reverse(s.updated_at));
    sessions.truncate(40);
    let sessions = sessions
        .into_iter()
        .map(|s| SessionBrief {
            blocked: s.blocked.as_ref().and_then(|b| {
                serde_json::to_value(b.kind)
                    .ok()
                    .and_then(|v| v.as_str().map(str::to_string))
            }),
            goal_met: s.goal.as_ref().map(|g| g.status == GoalStatus::Met),
            id: s.id,
            title: s.title,
            state: s.state,
            live: s.live,
            work: s.work,
            node: s.node,
        })
        .collect();
    LeadState {
        works,
        sessions,
        agents: works::installed_agents()
            .into_iter()
            .filter(|a| *a != AgentId::Shell)
            .collect(),
    }
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}
