//! The lead's journal and settings, saved in `lead.json`.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock, Weak};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use syncaidync_core::{
    action_summary, approval_input, asks_folder, build_lead_next_prompt, build_lead_prompt,
    check_chosen_workspace, check_draft_rights, clean_entry_text, describe_workspace, edit_entry,
    entries_since, folder_answer_input, folder_problem_question, follow_up_input, gate_input,
    lead_may_accept, new_cleanup_gates, node_from_action, parse_lead_reply, pause_event,
    pause_input, question_input, repo_by_name, select_journal, take_approval_turn, take_auto_turn,
    trim_journal, validate_lead_action, work_events, AgentId, BlockedKind, Entry, EntryKind,
    GoalStatus, LeadAction, LeadSettings, LeadState, LeadThread, LeadTurnWorkspace, Node,
    NodeBrief, NodeEdit, Refs, Session, SessionBrief, State, Work, WorkBrief, WorkStatus,
    WorkWorkspace, JOURNAL_BUDGET, MAX_ENTRIES, MAX_ENTRY_TEXT, MAX_PLANNING, MAX_THREAD_TURNS,
};
use tokio::sync::Mutex;

use crate::http::error::ApiError;
use crate::http::sse::Hub;
use crate::ids::uuid_v4;
use crate::registry::Registry;
use crate::store::{self, Saver};
use crate::works::{self, Works};

mod keeper;

/// 2: questions are closed one by one. 3: the lead refuses and accepts, so its conversation
/// starts over to learn the new rules. 4: the same, for where new works run.
const FILE_VERSION: u32 = 4;

/// Characters of a request kept with a question about where to work.
const MAX_REQUEST: usize = 8_000;

/// The longest you wait to hear of a block the lead took, even when its turn hangs.
const HOLD_LIMIT: Duration = Duration::from_secs(120);

/// After the lead's turn, time for an answered agent to report that it moved on.
const HOLD_SETTLE: Duration = Duration::from_millis(1_500);

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LeadFile {
    pub version: u32,
    #[serde(default)]
    pub settings: LeadSettings,
    #[serde(default)]
    pub journal: Vec<Entry>,
    /// The lead's ongoing conversation with its agent, when its agent can keep one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thread: Option<LeadThread>,
    /// New works whose graph is being drawn. What is left here after a restart never finished.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub planning: Vec<Planning>,
}

/// A new work whose graph is being drawn, apart from the lead's turns.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Planning {
    pub id: String,
    pub title: String,
    /// Where it will run, in plain words.
    #[serde(default)]
    pub place: String,
    pub at: u64,
}

/// What a turn the lead takes by itself is for, which decides when there is room for it.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Auto {
    /// Something went wrong or an agent asks.
    FollowUp,
    /// You asked to hear this: runs with follow-ups paused too.
    Result,
    /// An approval or a gate, which you can settle yourself: takes at most half of the hour's
    /// turns, and is yours at once when there is no room.
    Yours,
}

impl Default for LeadFile {
    fn default() -> Self {
        Self {
            version: FILE_VERSION,
            planning: Vec::new(),
            settings: LeadSettings::default(),
            journal: Vec::new(),
            thread: None,
        }
    }
}

/// What the page is told about the lead's conversation.
pub fn thread_summary(thread: Option<&LeadThread>) -> serde_json::Value {
    match thread {
        Some(t) => serde_json::json!({ "turns": t.turns, "started_at": t.started_at }),
        None => serde_json::Value::Null,
    }
}

pub struct Lead {
    inner: Mutex<LeadFile>,
    saver: Saver<LeadFile>,
    /// The folder the lead's agent runs in, so it finds its conversation again.
    dir: PathBuf,
    /// SyncAiDync's home, and the folders repositories are looked for in.
    home: PathBuf,
    roots: Vec<PathBuf>,
    hub: Hub,
    /// One turn at a time; asks made during a turn wait their turn.
    turn: Mutex<()>,
    thinking: std::sync::atomic::AtomicBool,
    me: Weak<Lead>,
    links: OnceLock<(Weak<Registry>, Weak<Works>)>,
    /// Start times of automatic turns in the last hour.
    auto_times: std::sync::Mutex<Vec<u64>>,
    /// When the lead last said it skipped a follow-up for the hourly cap.
    cap_noted_at: std::sync::atomic::AtomicU64,
    /// Session questions already handed to the lead, by session id and the time it blocked.
    asked: std::sync::Mutex<HashSet<(String, u64)>>,
    /// Blocks the lead is dealing with, by session: when each began. You are not alerted to
    /// these. Kept in memory only, so after a restart every block is yours to see.
    holding: std::sync::Mutex<HashMap<String, u64>>,
    /// Sessions seen blocked, so the lead's questions about them close when they move on.
    blocked: std::sync::Mutex<HashSet<String>>,
    /// The keeper's runs, per work.
    keeper_runs: std::sync::Mutex<keeper::Runs>,
}

impl Lead {
    pub fn load(home: &Path, hub: Hub, roots: Vec<PathBuf>) -> Arc<Self> {
        let path = home.join("lead.json");
        let mut file = match store::load::<LeadFile>(&path) {
            Ok(Some(f)) => f,
            _ => LeadFile::default(),
        };
        if file.version < FILE_VERSION {
            if file.version < 2 {
                syncaidync_core::journal::close_answered(&mut file.journal);
            }
            file.thread = None;
            file.version = FILE_VERSION;
        }
        for p in std::mem::take(&mut file.planning) {
            file.journal.push(Entry {
                id: uuid_v4(),
                at: now_ms(),
                kind: EntryKind::Event,
                text: format!(
                    "“{}” was still being drawn when SyncAiDync closed. Ask for it again.",
                    p.title
                ),
                refs: Refs::default(),
                pinned: false,
                edited_at: None,
                turn: None,
                question: false,
                closed: false,
                folder_for: None,
            });
        }
        Arc::new_cyclic(|me| Self {
            inner: Mutex::new(file),
            saver: Saver::new(path),
            dir: home.join("lead"),
            home: home.to_path_buf(),
            roots,
            hub,
            turn: Mutex::new(()),
            thinking: std::sync::atomic::AtomicBool::new(false),
            me: me.clone(),
            links: OnceLock::new(),
            auto_times: std::sync::Mutex::new(Vec::new()),
            cap_noted_at: std::sync::atomic::AtomicU64::new(0),
            asked: std::sync::Mutex::new(HashSet::new()),
            holding: std::sync::Mutex::new(HashMap::new()),
            blocked: std::sync::Mutex::new(HashSet::new()),
            keeper_runs: std::sync::Mutex::new(keeper::Runs::default()),
        })
    }

    /// Give the lead what it needs to start turns by itself. Until then it never does.
    pub fn set_links(&self, reg: &Arc<Registry>, works: &Arc<Works>) {
        let _ = self.links.set((Arc::downgrade(reg), Arc::downgrade(works)));
    }

    fn links(&self) -> Option<(Arc<Registry>, Arc<Works>)> {
        let (r, w) = self.links.get()?;
        Some((r.upgrade()?, w.upgrade()?))
    }

    /// Start a turn without a message from you, if follow-ups are on and the hourly cap
    /// allows. `trigger` is the entry that caused it; it joins the turn.
    async fn start_auto(&self, trigger: Entry, input: String) {
        let about = trigger.refs.clone();
        self.start_auto_about(trigger, input, about, Auto::FollowUp)
            .await;
    }

    /// An automatic turn about `about` (its reply links there). `why` decides
    /// whether there is room for it.
    async fn start_auto_about(
        &self,
        trigger: Entry,
        input: String,
        about: Refs,
        why: Auto,
    ) -> bool {
        let settings = self.inner.lock().await.settings.clone();
        if !settings.follow_up && why != Auto::Result {
            return false;
        }
        let (Some(me), Some((reg, works))) = (self.me.upgrade(), self.links()) else {
            return false;
        };
        let now = now_ms();
        let allowed = {
            let mut times = self.auto_times.lock().unwrap_or_else(|e| e.into_inner());
            let cap = settings.max_auto_turns_per_hour;
            match why {
                Auto::Yours => take_approval_turn(&mut times, now, cap),
                _ => take_auto_turn(&mut times, now, cap),
            }
        };
        if !allowed && why == Auto::Yours {
            return false;
        }
        if !allowed {
            use std::sync::atomic::Ordering;
            let last = self.cap_noted_at.load(Ordering::Relaxed);
            if now.saturating_sub(last) >= 3_600_000 {
                self.cap_noted_at.store(now, Ordering::Relaxed);
                let _ = self
                    .add(
                        EntryKind::Event,
                        &format!(
                            "The lead skipped a follow-up: it already took {} automatic turns \
                             this hour. Raise the cap in Settings, or ask it yourself.",
                            settings.max_auto_turns_per_hour
                        ),
                        Refs::default(),
                        false,
                        None,
                    )
                    .await;
            }
            return false;
        }
        let turn = uuid_v4();
        {
            let mut g = self.inner.lock().await;
            if let Some(e) = g.journal.iter_mut().find(|e| e.id == trigger.id) {
                e.turn = Some(turn.clone());
                self.hub.publish("lead_entry", &*e);
            }
            self.save(&g).await;
        }
        let asked = TurnAsk {
            about,
            ..TurnAsk::default()
        };
        tokio::spawn(me.turn_task(turn, input, asked, reg, works));
        true
    }

    /// A turn as a boxed, `Send` future. Turns start sessions and sessions can start turns, so
    /// the compiler needs this break in the cycle.
    fn turn_task(
        self: Arc<Self>,
        turn: String,
        input: String,
        asked: TurnAsk,
        reg: Arc<Registry>,
        works: Arc<Works>,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = ()> + Send>> {
        Box::pin(async move { self.run_turn(&turn, &input, &asked, reg, works).await })
    }

    /// A session changed. When a session in a work stops to ask a question or for an approval,
    /// or its goal stops and waits for you, the lead hears it.
    pub fn session_changed(&self, s: &Session) {
        self.note_block(s);
        let (Some(work), Some(node)) = (s.work.clone(), s.node.clone()) else {
            return;
        };
        self.goal_paused(s, &work, &node);
        let Some(blocked) = s.blocked.as_ref() else {
            return;
        };
        let approval = match blocked.kind {
            BlockedKind::Question => false,
            BlockedKind::Approval => true,
            BlockedKind::Startup => return,
        };
        if s.state != State::Blocked || !s.live {
            return;
        }
        {
            let mut asked = self.asked.lock().unwrap_or_else(|e| e.into_inner());
            if !asked.insert((s.id.clone(), s.state_since)) {
                return;
            }
        }
        let Some(me) = self.me.upgrade() else {
            return;
        };
        let since = s.state_since;
        // Yours at once when the lead will not look at it.
        let follows = self.inner.try_lock().map_or(true, |g| g.settings.follow_up);
        if follows && self.links.get().is_some() {
            self.hold(&s.id, since);
        }
        let (id, title, message) = (s.id.clone(), s.title.clone(), blocked.message.clone());
        let options = syncaidync_core::ask::questions_text(&blocked.questions);
        let request = blocked.request.clone();
        // Run apart from the caller: it may hold the registry's or the works' locks.
        tokio::spawn(async move {
            let short: String = message.trim().chars().take(240).collect();
            let text = if approval {
                format!("Session “{title}” asks for approval: {short}")
            } else if short.is_empty() {
                format!("Session “{title}” stopped to ask a question.")
            } else {
                format!("Session “{title}” asks: {short}")
            };
            let refs = Refs {
                work: Some(work.clone()),
                node: Some(node.clone()),
                session: Some(id.clone()),
            };
            let Ok(entry) = me.add(EntryKind::Event, &text, refs, false, None).await else {
                me.release(&id, since);
                return;
            };
            let (input, why) = if approval {
                let refusable = !request.is_empty();
                let asked = if refusable { request } else { message };
                let input = approval_input(&id, &title, &work, &node, &asked, refusable);
                (input, Auto::Yours)
            } else {
                let asked = if options.is_empty() { message } else { options };
                let input = question_input(&id, &title, &work, &node, &asked);
                (input, Auto::FollowUp)
            };
            let about = entry.refs.clone();
            if !me.start_auto_about(entry, input, about, why).await {
                me.release(&id, since);
            }
        });
    }

    /// Take the cleanup gates that just came up, so you hear of them only when the lead passes
    /// them on.
    pub fn hold_gates(&self, before: Option<&Work>, after: &Work) {
        // One that was accepted is settled.
        for g in before.map_or(&[][..], |b| &b.gates) {
            if !after.gates.iter().any(|x| x.node == g.node && x.at == g.at) {
                self.release(&gate_key(&after.id, &g.node), g.at);
            }
        }
        let follows = self.inner.try_lock().map_or(true, |g| g.settings.follow_up);
        if !follows || self.links.get().is_none() {
            return;
        }
        for g in new_cleanup_gates(before, after) {
            self.hold(&gate_key(&after.id, &g.node), g.at);
        }
    }

    /// Look at a cleanup gate, when the lead may accept it; otherwise it is yours at once.
    async fn look_at_gate(&self, trigger: Entry, work: Work, node: &str) {
        let Some(at) = work.gates.iter().find(|g| g.node == node).map(|g| g.at) else {
            return;
        };
        let taken = match self.links() {
            None => false,
            Some((reg, _)) => {
                let goal = works::node_goal(&work, node, &reg).await;
                let may = lead_may_accept(&work, node, goal.as_ref()).is_ok();
                match (may, goal, work.nodes.iter().find(|n| n.id == node)) {
                    (true, Some(goal), Some(n)) => {
                        let checks: Vec<String> = goal
                            .checks
                            .iter()
                            .filter(|c| c.is_command())
                            .map(|c| c.title.clone())
                            .collect();
                        let paths = n.gate.as_ref().map_or(&[][..], |g| &g.paths);
                        let input =
                            gate_input(&work.id, node, &n.title, &n.goal.text, paths, &checks);
                        let about = trigger.refs.clone();
                        self.start_auto_about(trigger, input, about, Auto::Yours)
                            .await
                    }
                    _ => false,
                }
            }
        };
        if !taken {
            self.release(&gate_key(&work.id, node), at);
        }
    }

    /// The blocks and gates the lead is dealing with, for the page.
    pub fn holding(&self) -> serde_json::Value {
        let g = self.holding.lock().unwrap_or_else(|e| e.into_inner());
        g.iter()
            .map(|(id, since)| serde_json::json!({ "key": id, "since": since }))
            .collect()
    }

    fn hold(&self, id: &str, since: u64) {
        self.holding
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(id.to_string(), since);
        self.hub.publish("lead_holding", &self.holding());
        let (me, id) = (self.me.clone(), id.to_string());
        tokio::spawn(async move {
            tokio::time::sleep(HOLD_LIMIT).await;
            if let Some(me) = me.upgrade() {
                me.release(&id, since);
            }
        });
    }

    /// Hand a block to you, when it is still the one the lead took.
    fn release(&self, id: &str, since: u64) {
        {
            let mut g = self.holding.lock().unwrap_or_else(|e| e.into_inner());
            if g.get(id) != Some(&since) {
                return;
            }
            g.remove(id);
        }
        self.hub.publish("lead_holding", &self.holding());
    }

    /// Release what a finished turn was about, once an answered agent had time to move on.
    fn release_after_turn(&self, about: &Refs) {
        let gate = about
            .work
            .as_deref()
            .zip(about.node.as_deref())
            .map(|(w, n)| gate_key(w, n));
        for id in about.session.clone().into_iter().chain(gate) {
            let since = {
                let g = self.holding.lock().unwrap_or_else(|e| e.into_inner());
                g.get(&id).copied()
            };
            let (Some(since), me) = (since, self.me.clone()) else {
                continue;
            };
            tokio::spawn(async move {
                tokio::time::sleep(HOLD_SETTLE).await;
                if let Some(me) = me.upgrade() {
                    me.release(&id, since);
                }
            });
        }
    }

    /// When a session moves on from a block, the lead lets go of it and what the lead asked
    /// you about it is settled.
    fn note_block(&self, s: &Session) {
        let was = {
            let mut g = self.blocked.lock().unwrap_or_else(|e| e.into_inner());
            if s.state == State::Blocked {
                g.insert(s.id.clone());
                return;
            }
            g.remove(&s.id)
        };
        if !was {
            return;
        }
        let since = {
            let g = self.holding.lock().unwrap_or_else(|e| e.into_inner());
            g.get(&s.id).copied()
        };
        if let Some(since) = since {
            self.release(&s.id, since);
        }
        let (me, id) = (self.me.clone(), s.id.clone());
        tokio::spawn(async move {
            if let Some(me) = me.upgrade() {
                me.close_questions(|e| e.refs.session.as_deref() == Some(id.as_str()))
                    .await;
            }
        });
    }

    /// Settle the open questions that match. False when there was none.
    async fn close_questions(&self, which: impl Fn(&Entry) -> bool) -> bool {
        let mut g = self.inner.lock().await;
        let mut changed = false;
        for e in g.journal.iter_mut() {
            if e.question && !e.closed && which(e) {
                e.closed = true;
                changed = true;
                self.hub.publish("lead_entry", &*e);
            }
        }
        if changed {
            self.save(&g).await;
        }
        changed
    }

    /// Ask again what an answer closed, when the turn it started came to nothing.
    async fn reopen_question(&self, id: &str) {
        let mut g = self.inner.lock().await;
        let Some(e) = g.journal.iter_mut().find(|e| e.id == id && e.closed) else {
            return;
        };
        e.closed = false;
        self.hub.publish("lead_entry", &*e);
        self.save(&g).await;
    }

    /// A workspace ready to start in: a repository named without a path is looked up among the
    /// ones on this machine, then the same checks as starting a work apply.
    async fn settle_place(&self, ws: &WorkWorkspace) -> Result<WorkWorkspace, String> {
        check_chosen_workspace(ws)?;
        let mut ws = ws.clone();
        if let WorkWorkspace::Worktree { repo: path, .. } | WorkWorkspace::Folder { path } = &mut ws
        {
            *path = path.trim().to_string();
            if !path.contains('/') && !path.starts_with('~') {
                let (roots, home) = (self.roots.clone(), self.home.clone());
                let repos = tokio::task::spawn_blocking(move || {
                    crate::discovery::list_repos(&roots, &home)
                })
                .await
                .unwrap_or_default();
                let paths: Vec<String> = repos.into_iter().map(|r| r.path).collect();
                if let Some(found) = repo_by_name(path, &paths) {
                    *path = found?;
                }
            }
        }
        works::check_place(&ws).await?;
        Ok(ws)
    }

    /// Settle a question from the lead without answering it.
    pub async fn dismiss(&self, id: &str) -> Result<(), ApiError> {
        self.open_question(id).await?;
        self.close_questions(|e| e.id == id).await;
        Ok(())
    }

    async fn open_question(&self, id: &str) -> Result<Entry, ApiError> {
        let g = self.inner.lock().await;
        let e = g
            .journal
            .iter()
            .find(|e| e.id == id && e.question)
            .ok_or_else(|| ApiError::not_found("No question with that id."))?;
        if e.closed {
            return Err(ApiError::conflict("That question is already settled."));
        }
        Ok(e.clone())
    }

    /// Take a turn in the lead's ongoing conversation: continue it when there is one for this
    /// agent, otherwise (or when continuing fails) start a new one with the whole context.
    async fn converse(
        &self,
        settings: &LeadSettings,
        fresh: impl Fn() -> String,
        next: impl Fn(u64) -> String,
    ) -> Result<String, String> {
        let agent = settings.agent;
        let model = settings.model.as_deref();
        let started = now_ms();
        let current = self
            .inner
            .lock()
            .await
            .thread
            .clone()
            .filter(|t| t.agent == agent && t.turns < MAX_THREAD_TURNS);
        if let Some(t) = current {
            let prompt = next(t.last_at);
            if let Ok(text) =
                crate::oneshot::run_lead(agent, model, &prompt, &t.id, true, &self.dir).await
            {
                self.set_thread(Some(LeadThread {
                    turns: t.turns + 1,
                    last_at: started,
                    ..t
                }))
                .await;
                return Ok(text);
            }
            // The agent lost it, or the run failed: start over with everything.
        }
        let id = uuid_v4();
        let text = crate::oneshot::run_lead(agent, model, &fresh(), &id, false, &self.dir)
            .await
            .map_err(|e| e.into_api().message);
        self.set_thread(text.is_ok().then_some(LeadThread {
            agent,
            id,
            turns: 1,
            started_at: started,
            last_at: started,
        }))
        .await;
        text
    }

    async fn set_thread(&self, thread: Option<LeadThread>) {
        let mut g = self.inner.lock().await;
        if g.thread == thread {
            return;
        }
        g.thread = thread;
        self.hub
            .publish("lead_thread", &thread_summary(g.thread.as_ref()));
        self.save(&g).await;
    }

    /// Start a new conversation with the lead on its next turn. The journal stays.
    pub async fn new_thread(&self) -> Result<(), ApiError> {
        if self.inner.lock().await.thread.is_none() {
            return Ok(());
        }
        self.set_thread(None).await;
        self.add(
            EntryKind::Event,
            "You started a new conversation with the lead. It still reads the journal.",
            Refs::default(),
            false,
            None,
        )
        .await?;
        Ok(())
    }

    pub async fn thread(&self) -> serde_json::Value {
        thread_summary(self.inner.lock().await.thread.as_ref())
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
        workspace: Option<WorkWorkspace>,
        mut about: Refs,
        answers: Option<&str>,
        reg: Arc<Registry>,
        works: Arc<Works>,
    ) -> Result<String, ApiError> {
        // With one question open, a message is taken as its answer.
        let question = match answers {
            Some(id) => Some(self.open_question(id).await?),
            None => {
                let g = self.inner.lock().await;
                let mut open = g.journal.iter().filter(|e| e.question && !e.closed);
                open.next().filter(|_| open.next().is_none()).cloned()
            }
        };
        let request = question.as_ref().and_then(|q| q.folder_for.clone());
        // Only a folder sent as the answer to that very question settles where the work runs.
        // Checked first, so a wrong one leaves the question open.
        let (picked, answered) = match workspace {
            Some(ws) if answers.is_some() && request.is_some() => {
                let ws = self.settle_place(&ws).await;
                (None, Some(ws.map_err(ApiError::bad_request)?))
            }
            ws => (ws, None),
        };
        let said = text.trim();
        let text = match &answered {
            Some(ws) if said.is_empty() => format!("Work in {}.", describe_workspace(ws)),
            _ => clean_entry_text(text).map_err(ApiError::unprocessable)?,
        };
        if let (Some(q), true) = (&question, about == Refs::default()) {
            about = q.refs.clone();
        }
        if let Some(q) = &question {
            // Two answers at once: only the first one counts.
            if !self.close_questions(|e| e.id == q.id).await && answers.is_some() {
                return Err(ApiError::conflict("That question is already settled."));
            }
        }
        let turn = uuid_v4();
        let entry = self
            .add(
                EntryKind::Message,
                &text,
                about.clone(),
                false,
                Some(turn.clone()),
            )
            .await?;
        let mut asked = TurnAsk {
            picked,
            about,
            from_person: true,
            ..TurnAsk::default()
        };
        let input = match (&question, request) {
            (Some(q), Some(request)) => {
                // What you add to the request stays with it, should the lead ask again.
                let whole = if said.is_empty() {
                    request.clone()
                } else {
                    format!("{request}\n{said}")
                };
                let about_it = if answered.is_some() { &whole } else { &request };
                let input = folder_answer_input(about_it, &q.text, said, answered.as_ref());
                asked.request = Some(whole);
                asked.question = Some(q.id.clone());
                input
            }
            (Some(q), None) if answers.is_some() => {
                format!("My answer to your question “{}”:\n{}", q.text, entry.text)
            }
            _ => entry.text,
        };
        asked.answered = answered;
        tokio::spawn(
            self.clone()
                .turn_task(turn.clone(), input, asked, reg, works),
        );
        Ok(turn)
    }

    async fn run_turn(
        &self,
        turn: &str,
        input: &str,
        asked: &TurnAsk,
        reg: Arc<Registry>,
        works: Arc<Works>,
    ) {
        let _one = self.turn.lock().await;
        self.set_thinking(true, turn);
        let settings = self.inner.lock().await.settings.clone();
        let mut state = board_state(&reg, &works).await;
        state.planning = self.planning().await.into_iter().map(|p| p.title).collect();
        let journal = self.inner.lock().await.journal.clone();
        // The message itself goes in NOW, not twice.
        let earlier: Vec<Entry> = journal
            .into_iter()
            .filter(|e| e.turn.as_deref() != Some(turn))
            .collect();
        let workspace = LeadTurnWorkspace {
            default: &settings.workspace,
            picked: asked.picked.as_ref(),
            answered: asked.answered.as_ref(),
        };
        let fresh = || {
            build_lead_prompt(
                &select_journal(&earlier, JOURNAL_BUDGET),
                &state,
                input,
                workspace,
                &asked.about,
            )
        };
        let answer = if crate::oneshot::keeps_conversation(settings.agent) {
            let next = |since| {
                build_lead_next_prompt(
                    &entries_since(&earlier, since, turn, JOURNAL_BUDGET),
                    &state,
                    input,
                    workspace,
                    &asked.about,
                )
            };
            self.converse(&settings, fresh, next).await
        } else {
            crate::oneshot::run(settings.agent, settings.model.as_deref(), &fresh())
                .await
                .map_err(|e| e.into_api().message)
        };
        let reply = match answer {
            Err(why) => Err(why),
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
                // Nothing came of the folder you picked, so you can pick again.
                if let Some(id) = &asked.question {
                    self.reopen_question(id).await;
                }
            }
            Ok(reply) => {
                if !reply.reply.is_empty() {
                    let _ = self
                        .add(
                            EntryKind::Reply,
                            &reply.reply,
                            asked.about.clone(),
                            false,
                            at.clone(),
                        )
                        .await;
                }
                let mut started = 0;
                let request = asked.request.as_deref().unwrap_or(input);
                let request: String = request.chars().take(MAX_REQUEST).collect();
                // One question about the folder is enough for a turn.
                let mut folder_asked = asks_folder(&reply.actions);
                let waits = folder_asked && asked.answered.is_none();
                for action in &reply.actions {
                    let allowed = check_draft_rights(action, &state, asked.from_person)
                        .and_then(|()| validate_lead_action(action, &state, started));
                    let (outcome, refs) = match allowed {
                        Err(why) => (Err(why), Refs::default()),
                        Ok(()) => {
                            if let LeadAction::StartWork {
                                workspace: ws,
                                title,
                                prompt,
                            } = action
                            {
                                started += 1;
                                let named = ws.is_some();
                                let ws = workspace.resolve(ws.as_ref());
                                let place = if waits && !named {
                                    Err("it waits for the folder you pick.".to_string())
                                } else {
                                    self.settle_place(&ws).await
                                };
                                // Refused where it would run: ask for another folder.
                                let problem = place.as_ref().err().filter(|_| !folder_asked);
                                let ask_folder = problem.map(|why| {
                                    folder_problem_question(
                                        &work_name(title.as_deref(), prompt),
                                        &describe_workspace(&ws),
                                        why,
                                    )
                                });
                                let planned = match place {
                                    Ok(ws) => {
                                        self.plan_work(
                                            action,
                                            (turn, asked.question.as_deref()),
                                            &settings,
                                            ws,
                                            &reg,
                                            &works,
                                        )
                                        .await
                                    }
                                    Err(why) => Err(why),
                                };
                                match planned {
                                    Ok(title) => state.planning.push(title),
                                    Err(why) => {
                                        let line = action_summary(action, Err(&why));
                                        let about = asked.about.clone();
                                        let _ = self
                                            .add(EntryKind::Action, &line, about, false, at.clone())
                                            .await;
                                    }
                                }
                                if let Some(q) = ask_folder {
                                    folder_asked = true;
                                    let q: String = q.chars().take(MAX_ENTRY_TEXT).collect();
                                    let _ = self
                                        .add_entry(
                                            EntryKind::Action,
                                            &q,
                                            asked.about.clone(),
                                            false,
                                            at.clone(),
                                            Asks::Folder(request.clone()),
                                        )
                                        .await;
                                }
                                continue;
                            }
                            let ctx = TurnCtx {
                                id: turn,
                                settings: &settings,
                                state: &state,
                                from_person: asked.from_person,
                            };
                            self.carry_out(action, ctx, &reg, &works).await
                        }
                    };
                    // A later action may build on this one's change to a graph.
                    if outcome.is_ok()
                        && matches!(
                            action,
                            LeadAction::AddNode { .. }
                                | LeadAction::EditNode { .. }
                                | LeadAction::DropNode { .. }
                                | LeadAction::StartDraft { .. }
                        )
                    {
                        state.works = works_brief(&works, &reg.list().await).await;
                    }
                    // A note writes itself; everything else gets a line saying what happened.
                    if matches!(action, LeadAction::Note { .. }) && outcome.is_ok() {
                        continue;
                    }
                    let line = match &outcome {
                        Ok(done) => action_summary(action, Ok(done)),
                        Err(why) => action_summary(action, Err(why)),
                    };
                    // What the lead asks belongs with what the turn was about.
                    let refs = if refs == Refs::default() {
                        asked.about.clone()
                    } else {
                        refs
                    };
                    let line: String = line.chars().take(MAX_ENTRY_TEXT).collect();
                    let asks = match action {
                        LeadAction::AskUser { folder, .. } if outcome.is_ok() => {
                            if *folder {
                                Asks::Folder(request.clone())
                            } else {
                                Asks::Words
                            }
                        }
                        _ => Asks::Nothing,
                    };
                    let _ = self
                        .add_entry(EntryKind::Action, &line, refs, false, at.clone(), asks)
                        .await;
                }
            }
        }
        self.set_thinking(false, turn);
        self.release_after_turn(&asked.about);
    }

    /// New works whose graph is being drawn now.
    pub async fn planning(&self) -> Vec<Planning> {
        self.inner.lock().await.planning.clone()
    }

    /// Draw a new work's graph apart from the turn, so the lead can answer you and the agents
    /// meanwhile. What came of it is written down as part of the turn that asked for it. When it
    /// fails, the folder `question` the turn answered opens again.
    async fn plan_work(
        &self,
        action: &LeadAction,
        (turn, question): (&str, Option<&str>),
        settings: &LeadSettings,
        ws: WorkWorkspace,
        reg: &Arc<Registry>,
        works: &Arc<Works>,
    ) -> Result<String, String> {
        let (LeadAction::StartWork { prompt, title, .. }, Some(me)) = (action, self.me.upgrade())
        else {
            return Err("That is not a new work.".into());
        };
        let title = title.clone().filter(|t| !t.trim().is_empty());
        let name = work_name(title.as_deref(), prompt);
        let id = uuid_v4();
        {
            let mut g = self.inner.lock().await;
            if g.planning.len() >= MAX_PLANNING {
                return Err(format!(
                    "{MAX_PLANNING} graphs are being drawn already. Try again when one is ready."
                ));
            }
            g.planning.push(Planning {
                id: id.clone(),
                title: name.clone(),
                place: describe_workspace(&ws),
                at: now_ms(),
            });
            self.hub.publish("lead_planning", &g.planning);
            self.save(&g).await;
        }
        let (agent, model) = (settings.agent, settings.model.clone());
        let (action, turn, prompt) = (action.clone(), turn.to_string(), prompt.clone());
        let question = question.map(str::to_string);
        let (reg, works) = (reg.clone(), works.clone());
        // Boxed for the same reason as `turn_task`.
        let draw: std::pin::Pin<Box<dyn std::future::Future<Output = ()> + Send>> =
            Box::pin(async move {
                let (outcome, refs) = draw_work(
                    agent,
                    model.as_deref(),
                    &prompt,
                    title.as_deref(),
                    ws,
                    reg,
                    &works,
                )
                .await;
                let line = action_summary(&action, outcome.as_deref().map_err(String::as_str));
                let line: String = line.chars().take(MAX_ENTRY_TEXT).collect();
                let _ = me
                    .add(EntryKind::Action, &line, refs, false, Some(turn))
                    .await;
                if let (Err(_), Some(id)) = (&outcome, &question) {
                    me.reopen_question(id).await;
                }
                let mut g = me.inner.lock().await;
                g.planning.retain(|p| p.id != id);
                me.hub.publish("lead_planning", &g.planning);
                me.save(&g).await;
            });
        tokio::spawn(draw);
        Ok(name)
    }

    /// Run one checked action through the same code the board uses.
    async fn carry_out(
        &self,
        action: &LeadAction,
        ctx: TurnCtx<'_>,
        reg: &Arc<Registry>,
        works: &Arc<Works>,
    ) -> (Result<String, String>, Refs) {
        let TurnCtx {
            id: turn,
            settings,
            state,
            from_person,
        } = ctx;
        let err = |e: ApiError| e.message;
        match action {
            // Drawn apart from the turn, see `plan_work`.
            LeadAction::StartWork { .. } => {
                (Err("It is drawn on its own.".into()), Refs::default())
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
            LeadAction::EditNode {
                work,
                node,
                title,
                kind,
                goal,
                done_when,
                depends_on,
                agent,
            } => {
                let edit = NodeEdit {
                    title: title.clone(),
                    kind: *kind,
                    agent: *agent,
                    goal: goal.clone(),
                    done_when: done_when.clone(),
                    brief: None,
                    depends_on: depends_on.clone(),
                };
                match works.edit_node(work, node, &edit, reg.clone()).await {
                    Ok(_) => (Ok("changed".into()), node_refs(work, node)),
                    Err(e) => (Err(err(e)), node_refs(work, node)),
                }
            }
            LeadAction::DropNode { work, node } => {
                let refs = Refs {
                    work: Some(work.clone()),
                    ..Refs::default()
                };
                match works.drop_node(work, node, reg.clone()).await {
                    Ok(_) => (Ok("removed".into()), refs),
                    Err(e) => (Err(err(e)), refs),
                }
            }
            LeadAction::StartDraft { work } => {
                let refs = Refs {
                    work: Some(work.clone()),
                    ..Refs::default()
                };
                match works.start_draft(work, reg.clone()).await {
                    Ok(w) => (Ok(format!("“{}” is running", w.title)), refs),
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
            LeadAction::Answer { session, answers } => {
                let refs = session_refs(state, session);
                let Some(s) = reg.get(session).await else {
                    return (Err("No session with that id.".into()), refs);
                };
                let shown = shown_block(state, session);
                let Some(b) = s
                    .blocked
                    .filter(|b| shown == Some((s.state_since, block_text(b))))
                else {
                    return (Err("It is no longer asking that.".into()), refs);
                };
                let done = if b.questions.is_empty() {
                    reg.send(session, answers.join("\n").trim(), true).await
                } else {
                    let picked = syncaidync_core::ask::answers_from_words(&b.questions, answers);
                    let reply = crate::registry::Reply::Answers(picked);
                    reg.answer(session, s.state_since, &b.message, reply).await
                };
                match done {
                    Ok(()) => (Ok("sent".into()), refs),
                    Err(e) => (Err(e.into_api().message), refs),
                }
            }
            LeadAction::Refuse { session, text } => {
                let refs = session_refs(state, session);
                let Some((since, request)) = shown_block(state, session) else {
                    return (Err("No session with that id.".into()), refs);
                };
                let reply = crate::registry::Reply::Deny(text.clone());
                match reg.answer(session, since, request, reply).await {
                    Ok(()) => (Ok("refused".into()), refs),
                    Err(e) => (Err(e.into_api().message), refs),
                }
            }
            LeadAction::Accept { work, node } => {
                match works.accept_by_lead(work, node, reg).await {
                    Ok(_) => (Ok("accepted".into()), node_refs(work, node)),
                    Err(e) => (Err(err(e)), node_refs(work, node)),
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
                // Your word is not one of the lead's own few tries.
                let again = if from_person {
                    works.retry(work, node, reg.clone()).await
                } else {
                    works.retry_by_lead(work, node, reg.clone()).await
                };
                match again {
                    Ok(_) => (Ok("started again".into()), refs),
                    Err(e) => (Err(err(e)), refs),
                }
            }
            LeadAction::Adopt { session } => {
                let mut refs = session_refs(state, session);
                match works.adopt(session, reg.clone()).await {
                    Ok(w) => {
                        refs.work = Some(w.id);
                        refs.node = Some("n1".into());
                        (Ok(format!("now work “{}”", w.title)), refs)
                    }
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
        self.add_entry(kind, text, refs, pinned, turn, Asks::Nothing)
            .await
    }

    /// Like `add`, and `asks` marks something the lead asks you.
    pub async fn add_entry(
        &self,
        kind: EntryKind,
        text: &str,
        refs: Refs,
        pinned: bool,
        turn: Option<String>,
        asks: Asks,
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
            question: asks != Asks::Nothing,
            closed: false,
            folder_for: match asks {
                Asks::Folder(request) => Some(request),
                _ => None,
            },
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
    fn goal_paused(&self, s: &Session, work: &str, node: &str) {
        use syncaidync_core::goal::{CheckKind, PauseReason};
        let Some(goal) = s.goal.as_ref() else {
            return;
        };
        let Some(paused) = goal.paused.as_ref() else {
            return;
        };
        // An ended session is a failed node; that has its own follow-up.
        if goal.status != GoalStatus::Paused || paused.reason == PauseReason::Ended || !s.live {
            return;
        }
        {
            let mut asked = self.asked.lock().unwrap_or_else(|e| e.into_inner());
            if !asked.insert((
                format!("{}#paused", s.id),
                goal.started_at + goal.round as u64,
            )) {
                return;
            }
        }
        let Some(me) = self.me.upgrade() else {
            return;
        };
        let manual: Vec<String> = goal
            .checks
            .iter()
            .filter(|c| c.kind == CheckKind::Manual && !c.done)
            .map(|c| c.title.clone())
            .collect();
        let (id, title, message) = (s.id.clone(), s.title.clone(), paused.message.clone());
        let (work, node) = (work.to_string(), node.to_string());
        let for_manual = paused.reason == PauseReason::Manual;
        tokio::spawn(async move {
            // The keeper fixes the graph first, so the lead's turn sees what it did.
            if !for_manual {
                me.keep_stalled(&work, &node, &message).await;
            }
            let text = pause_event(&title, &message, &manual);
            let refs = Refs {
                work: Some(work.clone()),
                node: Some(node.clone()),
                session: Some(id.clone()),
            };
            let Ok(entry) = me.add(EntryKind::Event, &text, refs, false, None).await else {
                return;
            };
            let input = pause_input(&id, &title, &work, &node, &message, &manual);
            me.start_auto(entry, input).await;
        });
    }

    pub async fn record_work(&self, before: Option<&Work>, after: &Work) {
        if let Some(before) = before {
            self.wake_keeper(before, after);
        }
        for ev in work_events(before, after) {
            let text: String = ev.text.chars().take(MAX_ENTRY_TEXT).collect();
            let event_node = ev.refs.node.clone();
            let says_done = ev.refs.node.is_none() && ev.text.ends_with("” is done.");
            let Ok(entry) = self
                .add(EntryKind::Event, &text, ev.refs, false, None)
                .await
            else {
                continue;
            };
            // The gate's own line, not the one saying the node froze.
            let gate = event_node.clone().filter(|n| {
                text.starts_with("Gate on")
                    && new_cleanup_gates(before, after)
                        .iter()
                        .any(|g| &g.node == n)
            });
            if let (Some(node), true) = (gate, self.links.get().is_some()) {
                let (me, work) = (self.me.clone(), after.clone());
                // Not inline: the caller holds the works' locks, and a turn reads works.
                tokio::spawn(async move {
                    if let Some(me) = me.upgrade() {
                        me.look_at_gate(entry, work, &node).await;
                    }
                });
                continue;
            }
            let became_done = before.is_some_and(|b| b.status != WorkStatus::Done)
                && after.status == WorkStatus::Done
                && says_done;
            if became_done && self.links.get().is_some() {
                let me = self.me.clone();
                let work = after.clone();
                // Not inline: the caller holds the works' locks, and a turn reads works.
                tokio::spawn(async move {
                    if let Some(me) = me.upgrade() {
                        me.bring_back_result(entry, work).await;
                    }
                });
                continue;
            }
            if ev.follow_up && self.links.get().is_some() {
                let me = self.me.clone();
                let input = follow_up_input(&format!("{text} (work “{}”)", after.title));
                let (work, node) = (after.id.clone(), event_node);
                // Not inline: the caller holds the works' locks, and a turn reads works.
                tokio::spawn(async move {
                    if let Some(me) = me.upgrade() {
                        // The keeper fixes the graph first, so the lead's turn sees what it did.
                        if let Some(node) = node {
                            me.keep_stalled(&work, &node, &text).await;
                        }
                        me.start_auto(entry, input).await;
                    }
                });
            }
        }
    }

    /// A work is done: the lead reads each step's finish report and tells you the result.
    async fn bring_back_result(&self, trigger: Entry, work: Work) {
        let Some((reg, _)) = self.links() else {
            return;
        };
        let mut found: Vec<(String, String)> = Vec::new();
        for n in &work.nodes {
            let Some(sid) = n.session.as_deref() else {
                continue;
            };
            let summary = reg
                .get(sid)
                .await
                .and_then(|s| s.goal)
                .and_then(|g| g.report)
                .map(|r| r.summary)
                .unwrap_or_default();
            found.push((n.id.clone(), summary));
        }
        let reports: Vec<syncaidync_core::DoneNote> = found
            .iter()
            .map(|(node, summary)| syncaidync_core::DoneNote { node, summary })
            .collect();
        let input = syncaidync_core::result_input(&work, &reports);
        let about = Refs {
            work: Some(work.id.clone()),
            node: None,
            session: None,
        };
        self.start_auto_about(trigger, input, about, Auto::Result)
            .await;
    }

    /// A node that froze wakes the keeper (a failed one wakes it with the lead's follow-up).
    /// Not inline: the caller holds the works' locks, and the keeper changes works.
    fn wake_keeper(&self, before: &Work, after: &Work) {
        use syncaidync_core::NodeStatus;
        for node in &after.nodes {
            let Some(prev) = before.nodes.iter().find(|p| p.id == node.id) else {
                continue;
            };
            if prev.status == node.status || node.status != NodeStatus::Frozen {
                continue;
            }
            let me = self.me.clone();
            let (after, id) = (after.clone(), node.id.clone());
            tokio::spawn(async move {
                if let Some(me) = me.upgrade() {
                    me.keep_froze(&after, &id).await;
                }
            });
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
        if g.settings.agent != next.agent && g.thread.take().is_some() {
            self.hub.publish("lead_thread", &serde_json::Value::Null);
        }
        g.settings = next.clone();
        self.hub.publish("lead_settings", &next);
        self.save(&g).await;
        next
    }
}

/// Draw a graph for `prompt` and save it: one node starts right away, more wait for your Start.
async fn draw_work(
    agent: AgentId,
    model: Option<&str>,
    prompt: &str,
    title: Option<&str>,
    ws: WorkWorkspace,
    reg: Arc<Registry>,
    works: &Arc<Works>,
) -> (Result<String, String>, Refs) {
    let err = |e: ApiError| e.message;
    let place = describe_workspace(&ws);
    let installed = works::installed_agents();
    let draft = match works
        .draft(
            agent,
            model,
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
        .map(str::to_string)
        .filter(|t| !t.trim().is_empty())
        .or_else(|| draft["title"].as_str().map(str::to_string))
        .unwrap_or_else(|| prompt.chars().take(80).collect());
    if nodes.len() > 1 {
        return match works
            .save_draft(title.trim().to_string(), prompt.to_string(), ws, nodes)
            .await
        {
            Ok(w) => (
                Ok(format!(
                    "drafted “{}” with {} nodes in {place}; it waits for your Start",
                    w.title,
                    w.nodes.len(),
                )),
                Refs {
                    work: Some(w.id),
                    ..Refs::default()
                },
            ),
            Err(e) => (Err(err(e)), Refs::default()),
        };
    }
    match works
        .start(
            title.trim().to_string(),
            prompt.to_string(),
            false,
            ws,
            nodes,
            reg,
        )
        .await
    {
        Ok(w) => (
            Ok(format!(
                "started “{}” with {} node{} in {place}",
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

fn node_refs(work: &str, node: &str) -> Refs {
    Refs {
        work: Some(work.to_string()),
        node: Some(node.to_string()),
        session: None,
    }
}

/// How a gate the lead holds is named among the blocks it holds.
fn gate_key(work: &str, node: &str) -> String {
    format!("gate:{work}:{node}")
}

/// All a block shows: the whole approval when it is known, else its message.
fn block_text(b: &syncaidync_core::Blocked) -> &str {
    if b.request.is_empty() {
        &b.message
    } else {
        &b.request
    }
}

/// The block the lead was shown for a session: since when, and what it said.
fn shown_block<'a>(state: &'a LeadState, id: &str) -> Option<(u64, &'a str)> {
    let s = state.sessions.iter().find(|s| s.id == id)?;
    Some((s.since, &s.prompt))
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
    let mut sessions = reg.list().await;
    let works = works_brief(works, &sessions).await;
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
            since: s.state_since,
            refusable: s.blocked.as_ref().is_some_and(|b| !b.request.is_empty()),
            prompt: s
                .blocked
                .as_ref()
                .map(|b| block_text(b).to_string())
                .unwrap_or_default(),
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
        planning: Vec::new(),
    }
}

/// The works part of what the lead is shown: goals while a work is drafted or running, and why
/// a running node stopped or what it reported.
async fn works_brief(works: &Works, sessions: &[Session]) -> Vec<WorkBrief> {
    let cut = |s: &str, max: usize| -> String { s.trim().chars().take(max).collect() };
    let goal_of = |n: &Node| {
        let id = n.session.as_deref()?;
        sessions.iter().find(|s| s.id == id)?.goal.as_ref()
    };
    let mut all_works = works.list().await;
    all_works.retain(|w| w.status != WorkStatus::Dropped);
    all_works.truncate(20);
    all_works
        .into_iter()
        .map(|w| {
            let drafting = w.status == WorkStatus::Drafting;
            let running = matches!(w.status, WorkStatus::Running | WorkStatus::Gated);
            WorkBrief {
                runs_in: describe_workspace(&w.workspace),
                merged: w.merged_at.is_some(),
                nodes: w
                    .nodes
                    .iter()
                    .map(|n| NodeBrief {
                        id: n.id.clone(),
                        title: n.title.clone(),
                        status: n.status,
                        session: n.session.clone(),
                        gate: w.gates.iter().find(|g| g.node == n.id).map(|g| g.class),
                        retried: Some(n.lead_retries).filter(|r| *r > 0),
                        paused: goal_of(n)
                            .filter(|g| running && g.status == GoalStatus::Paused)
                            .and_then(|g| g.paused.as_ref())
                            .map(|p| cut(&p.message, 240)),
                        report: goal_of(n)
                            .filter(|_| running)
                            .and_then(|g| g.report.as_ref())
                            .map(|r| cut(&r.summary, 400))
                            .filter(|r| !r.is_empty()),
                        depends_on: n.depends_on.clone(),
                        goal: if drafting {
                            Some(n.goal.text.clone())
                        } else {
                            running.then(|| cut(&n.goal.text, 200))
                        },
                        agent: (drafting || running).then_some(n.fit.agent),
                        done_when: if drafting {
                            n.goal.criteria.iter().map(|c| c.text.clone()).collect()
                        } else {
                            Vec::new()
                        },
                    })
                    .collect(),
                id: w.id,
                title: w.title,
                status: w.status,
            }
        })
        .collect()
}

pub(crate) fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// What came with a message from the driver: where new works run, and what it points at.
/// Follow-up turns the lead takes by itself have neither.
#[derive(Default)]
struct TurnAsk {
    /// The folder picker's choice, a default.
    picked: Option<WorkWorkspace>,
    /// The folder you picked to answer the lead's question.
    answered: Option<WorkWorkspace>,
    /// The folder question this turn answers, by its journal id.
    question: Option<String>,
    /// The request the turn is about, when its input is an answer to a folder question.
    request: Option<String>,
    about: Refs,
    /// You started this turn, so the lead may change or start a drafted work.
    from_person: bool,
}

/// What an entry asks you.
#[derive(PartialEq, Eq)]
pub enum Asks {
    Nothing,
    /// Something you answer in words.
    Words,
    /// Which folder to work in, for this request.
    Folder(String),
}

/// What a new work is called until its graph has a title.
fn work_name(title: Option<&str>, prompt: &str) -> String {
    let name = title.filter(|t| !t.trim().is_empty()).unwrap_or(prompt);
    name.trim().chars().take(120).collect()
}

/// What one action of a turn runs with.
#[derive(Clone, Copy)]
struct TurnCtx<'a> {
    id: &'a str,
    settings: &'a LeadSettings,
    state: &'a LeadState,
    from_person: bool,
}
