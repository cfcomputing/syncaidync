//! Work graphs: draft, start, freeze on goal met, gates.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock, Weak};

use serde::{Deserialize, Serialize};
use syncaidync_core::{
    accept_cleanup_gates, accept_gate, add_node, adopt_session, apply_fit, build_postmortem_prompt,
    build_work_draft_prompt, draft_work, drop_node, drop_work, edit_node, freeze_node,
    lead_may_accept, lesson_lines, mark_node_failed, mark_working, new_work, parse_takeaways_reply,
    parse_work_draft, pick_lessons, resume_node, retry_node, retry_node_by_lead, set_node_deps,
    start_draft, summarize_work, wants_auto_merge, AgentId, Node, NodeEdit, NodeStatus, Takeaway,
    Work, WorkSettings, WorkStatus, WorkWorkspace, WorkspaceKind, MAX_LESSONS,
};
use tokio::sync::Mutex;

use crate::changes::{self, ChangeSource};
use crate::git;
use crate::http::error::ApiError;
use crate::http::sse::Hub;
use crate::ids::uuid_v4;
use crate::registry::{CreateError, CreateWorkspace, PreparedSession, Registry};
use crate::store::{self, Saver};
use crate::workspaces;

#[derive(Debug, Clone, Serialize, Deserialize)]
struct WorksFile {
    version: u32,
    works: Vec<Work>,
    #[serde(default)]
    settings: WorkSettings,
}

pub struct Works {
    inner: Arc<Mutex<HashMap<String, Work>>>,
    /// Held for the whole read-change-write of any work, including spawning sessions, so two
    /// nodes freezing at once (or a gate accepted mid-freeze) never overwrite each other.
    op: Mutex<()>,
    saver: Saver<WorksFile>,
    hub: Hub,
    home: PathBuf,
    settings: std::sync::Mutex<WorkSettings>,
    /// Works already tried for auto-merge in this run, so a blocked merge is not retried on
    /// every change. Cleared when auto-merge is turned on again.
    merge_tried: std::sync::Mutex<HashSet<String>>,
    registry: OnceLock<Weak<Registry>>,
    lead: OnceLock<Weak<crate::lead::Lead>>,
}

impl Works {
    pub fn load(home: &Path, hub: Hub) -> Arc<Self> {
        let path = home.join("works.json");
        let (list, settings) = match store::load::<WorksFile>(&path) {
            Ok(Some(f)) => (f.works, f.settings),
            _ => (Vec::new(), WorkSettings::default()),
        };
        let mut map = HashMap::new();
        for w in list {
            map.insert(w.id.clone(), w);
        }
        Arc::new(Self {
            inner: Arc::new(Mutex::new(map)),
            op: Mutex::new(()),
            saver: Saver::new(path),
            hub,
            home: home.to_path_buf(),
            settings: std::sync::Mutex::new(settings),
            merge_tried: std::sync::Mutex::new(HashSet::new()),
            registry: OnceLock::new(),
            lead: OnceLock::new(),
        })
    }

    /// Give works a handle back to the registry, for auto-merge.
    pub fn set_registry(&self, reg: &Arc<Registry>) {
        let _ = self.registry.set(Arc::downgrade(reg));
    }

    /// Give works the lead's journal, so every change to a work is written there.
    pub fn set_lead(&self, lead: &Arc<crate::lead::Lead>) {
        let _ = self.lead.set(Arc::downgrade(lead));
    }

    pub fn lead(&self) -> Option<Arc<crate::lead::Lead>> {
        self.lead.get().and_then(Weak::upgrade)
    }

    pub fn settings(&self) -> WorkSettings {
        *self.settings.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Save new settings, then apply them to every work at once: turning auto-accept on
    /// clears waiting cleanup gates, and turning auto-merge on merges finished works.
    pub async fn set_settings(&self, next: WorkSettings) -> WorkSettings {
        let _op = self.op.lock().await;
        let before = {
            let mut g = self.settings.lock().unwrap_or_else(|e| e.into_inner());
            std::mem::replace(&mut *g, next)
        };
        if next.auto_merge_when_done && !before.auto_merge_when_done {
            self.merge_tried
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .clear();
        }
        self.hub.publish("work_settings", &next);
        let all: Vec<Work> = self.inner.lock().await.values().cloned().collect();
        for work in all {
            self.store_publish(work).await;
        }
        self.persist().await;
        next
    }

    pub async fn list(&self) -> Vec<Work> {
        let g = self.inner.lock().await;
        let mut v: Vec<_> = g.values().cloned().collect();
        v.sort_by_key(|w| std::cmp::Reverse(w.created_at));
        v
    }

    pub async fn get(&self, id: &str) -> Option<Work> {
        self.inner.lock().await.get(id).cloned()
    }

    async fn persist(&self) {
        let g = self.inner.lock().await;
        let mut works: Vec<_> = g.values().cloned().collect();
        works.sort_by_key(|w| w.created_at);
        let file = WorksFile {
            version: 1,
            works,
            settings: self.settings(),
        };
        drop(g);
        self.saver.queue(file).await;
    }

    /// Every change to a work ends here: settings apply, then it is stored and sent.
    async fn store_publish(&self, mut work: Work) {
        let settings = self.settings();
        if settings.auto_accept_cleanup {
            accept_cleanup_gates(&mut work, now_ms());
        }
        let before = {
            let mut g = self.inner.lock().await;
            g.insert(work.id.clone(), work.clone())
        };
        let changed = before.as_ref() != Some(&work);
        let finished = work.status == WorkStatus::Done
            && before
                .as_ref()
                .is_some_and(|b| b.status != WorkStatus::Done);
        if changed {
            let lead = self.lead.get().and_then(Weak::upgrade);
            // Before the page hears of the gate, so a gate the lead takes does not alert you.
            if let Some(lead) = &lead {
                lead.hold_gates(before.as_ref(), &work);
            }
            self.hub.publish("work", &work);
            self.persist().await;
            if let Some(lead) = lead {
                lead.record_work(before.as_ref(), &work).await;
            }
        }
        if finished && settings.suggest_upgrades {
            self.suggest_upgrades_soon(&work);
        }
        if wants_auto_merge(&work, &settings) {
            self.auto_merge_soon(&work.id);
        }
    }

    /// Merge a finished work into its base in the background, once per run.
    fn auto_merge_soon(&self, id: &str) {
        if !self
            .merge_tried
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(id.to_string())
        {
            return;
        }
        let Some(reg) = self.registry.get().and_then(Weak::upgrade) else {
            return;
        };
        let Some(works) = reg.works() else {
            return;
        };
        let id = id.to_string();
        tokio::spawn(async move {
            let notice = match works.merge_preview(&id, &reg).await {
                Ok(p) if p.blocked.is_some() => Some((
                    "",
                    format!("Auto-merge skipped: {}", p.blocked.unwrap_or_default()),
                )),
                Ok(p) if p.branches.iter().all(|b| b.commits.is_empty()) => None,
                Ok(_) => match works.merge(&id, &reg).await {
                    Ok(r) => Some((
                        "ok",
                        match r.merged.len() {
                            1 => format!("Auto-merged 1 branch into {}", r.base),
                            n => format!("Auto-merged {n} branches into {}", r.base),
                        },
                    )),
                    Err(e) => Some(("error", format!("Auto-merge failed: {}", e.message))),
                },
                Err(_) => None,
            };
            if let Some((kind, message)) = notice {
                works.hub.publish(
                    "work_notice",
                    &serde_json::json!({ "id": id, "kind": kind, "message": message }),
                );
            }
        });
    }

    /// At startup every session from the last run has ended: a node still marked working or
    /// ready on one of them failed. Resuming that session puts it back to working.
    pub async fn reconcile_sessions(&self, reg: &Registry) {
        let _op = self.op.lock().await;
        let all: Vec<Work> = self.inner.lock().await.values().cloned().collect();
        for mut work in all {
            if work.status == WorkStatus::Dropped {
                continue;
            }
            let before = work.clone();
            let stuck: Vec<(String, Option<String>)> = work
                .nodes
                .iter()
                .filter(|n| matches!(n.status, NodeStatus::Working | NodeStatus::Ready))
                .map(|n| (n.id.clone(), n.session.clone()))
                .collect();
            for (node, session) in stuck {
                let live = match &session {
                    Some(sid) => reg.get(sid).await.is_some_and(|s| s.live),
                    None => false,
                };
                if session.is_some() && !live {
                    mark_node_failed(&mut work, &node, now_ms());
                }
            }
            if work != before {
                self.store_publish(work).await;
            }
        }
    }

    /// A failed node's own session was resumed: it is working again.
    pub async fn on_session_resumed(&self, session: &syncaidync_core::Session) {
        let (Some(work_id), Some(node_id)) = (&session.work, &session.node) else {
            return;
        };
        let _op = self.op.lock().await;
        let Some(mut work) = self.get(work_id).await else {
            return;
        };
        if resume_node(&mut work, node_id, &session.id, now_ms()) {
            self.store_publish(work).await;
        }
    }

    pub async fn draft(
        &self,
        agent: AgentId,
        model: Option<&str>,
        prompt: &str,
        workspace: &CreateWorkspace,
        installed: &[AgentId],
    ) -> Result<serde_json::Value, ApiError> {
        if matches!(agent, AgentId::Shell) {
            return Err(ApiError::bad_request(
                "Pick Claude, Codex, Pi, or Cursor Agent to draft a work graph.",
            ));
        }
        let prompt = prompt.trim();
        if prompt.is_empty() {
            return Err(ApiError::unprocessable("Write the task prompt first."));
        }
        let context = crate::goals::draft_context(workspace)
            .await
            .map_err(CreateError::into_api)?;
        let lessons = gather_lessons(&self.home, workspace, prompt).await;
        let draft_prompt = build_work_draft_prompt(prompt, &context, &lessons);
        let reply = crate::oneshot::run(agent, model, &draft_prompt)
            .await
            .map_err(crate::oneshot::OneshotError::into_api)?;
        let mut draft = parse_work_draft(&reply)
            .map_err(|m| ApiError::new(hyper::StatusCode::SERVICE_UNAVAILABLE, "unavailable", m))?;
        apply_fit(&mut draft.nodes, installed);
        Ok(serde_json::json!({
            "title": draft.title,
            "nodes": draft.nodes,
        }))
    }

    pub async fn start(
        self: &Arc<Self>,
        title: String,
        prompt: String,
        autonomy: bool,
        workspace: WorkWorkspace,
        mut nodes: Vec<Node>,
        reg: Arc<Registry>,
    ) -> Result<Work, ApiError> {
        for n in &mut nodes {
            ensure_goal_has_check(&mut n.goal);
        }
        let _op = self.op.lock().await;
        let id = uuid_v4();
        let at = now_ms();
        let mut work = new_work(
            id.clone(),
            title,
            prompt,
            autonomy,
            workspace.clone(),
            nodes,
            at,
        )
        .map_err(ApiError::unprocessable)?;
        let failures = self.spawn_ready(&mut work, &reg).await;
        let started = work.nodes.iter().any(|n| n.session.is_some());
        if !started {
            // Nothing could start (a bad repository path, say): keep no half-made work around.
            if let Some(e) = failures.into_iter().next() {
                return Err(e);
            }
        }
        self.store_publish(work.clone()).await;
        Ok(work)
    }

    /// Save a drafted graph as a work that waits for Start.
    pub async fn save_draft(
        &self,
        title: String,
        prompt: String,
        workspace: WorkWorkspace,
        mut nodes: Vec<Node>,
    ) -> Result<Work, ApiError> {
        for n in &mut nodes {
            ensure_goal_has_check(&mut n.goal);
        }
        let _op = self.op.lock().await;
        let work = draft_work(uuid_v4(), title, prompt, workspace, nodes, now_ms())
            .map_err(ApiError::unprocessable)?;
        self.store_publish(work.clone()).await;
        Ok(work)
    }

    /// Start a drafted work. When not one node could start it stays a draft, so nothing you
    /// edited is lost.
    pub async fn start_draft(
        self: &Arc<Self>,
        id: &str,
        reg: Arc<Registry>,
    ) -> Result<Work, ApiError> {
        let _op = self.op.lock().await;
        let mut work = self
            .get(id)
            .await
            .ok_or_else(|| ApiError::not_found("No work with that id."))?;
        start_draft(&mut work, now_ms()).map_err(ApiError::unprocessable)?;
        let failures = self.spawn_ready(&mut work, &reg).await;
        if !work.nodes.iter().any(|n| n.session.is_some()) {
            if let Some(e) = failures.into_iter().next() {
                return Err(e);
            }
        }
        self.store_publish(work.clone()).await;
        Ok(work)
    }

    /// Change a node that has not started, or failed.
    pub async fn edit_node(
        self: &Arc<Self>,
        id: &str,
        node_id: &str,
        edit: &NodeEdit,
        reg: Arc<Registry>,
    ) -> Result<Work, ApiError> {
        let installed = installed_agents();
        let _op = self.op.lock().await;
        let mut work = self
            .get(id)
            .await
            .ok_or_else(|| ApiError::not_found("No work with that id."))?;
        edit_node(&mut work, node_id, edit, &installed, now_ms())
            .map_err(ApiError::unprocessable)?;
        if let Some(n) = work.nodes.iter_mut().find(|n| n.id == node_id) {
            ensure_goal_has_check(&mut n.goal);
        }
        self.spawn_and_publish(work, &reg).await
    }

    /// Start a session for every ready node. A node that cannot start is marked failed (Retry
    /// tries again) and the others still start; the errors come back for the caller to report.
    async fn spawn_ready(&self, work: &mut Work, reg: &Arc<Registry>) -> Vec<ApiError> {
        let ready: Vec<Node> = work
            .nodes
            .iter()
            .filter(|n| n.status == NodeStatus::Ready)
            .cloned()
            .collect();
        let mut failures = Vec::new();
        for node in ready {
            match spawn_node(&self.home, work, &node, self.settings(), reg).await {
                Ok(session_id) => {
                    let _ = mark_working(work, &node.id, &session_id, now_ms());
                }
                Err(e) => {
                    mark_node_failed(work, &node.id, now_ms());
                    failures.push(ApiError::unprocessable(format!(
                        "Could not start node {}: {}",
                        node.id, e.message
                    )));
                }
            }
        }
        failures
    }

    pub async fn on_goal_met(self: &Arc<Self>, reg: Arc<Registry>, session_id: &str) {
        let session = match reg.get(session_id).await {
            Some(s) => s,
            None => return,
        };
        let (work_id, node_id) = match (session.work.clone(), session.node.clone()) {
            (Some(w), Some(n)) => (w, n),
            _ => return,
        };
        let (fingerprint, paths) = fingerprint_session(&session).await;
        let _op = self.op.lock().await;
        let mut work = match self.get(&work_id).await {
            Some(w) => w,
            None => return,
        };
        // A session from an earlier attempt (before Retry) no longer speaks for the node.
        let current = work
            .nodes
            .iter()
            .any(|n| n.id == node_id && n.session.as_deref() == Some(session_id));
        if !current || work.status == WorkStatus::Dropped {
            return;
        }
        if freeze_node(&mut work, &node_id, fingerprint, paths, now_ms()).is_err() {
            return;
        }
        for e in self.spawn_ready(&mut work, &reg).await {
            eprintln!("syncaidync: work spawn after freeze: {}", e.message);
        }
        self.store_publish(work).await;
    }

    /// Make a plain session into a one-node work. A met goal freezes the node at once.
    pub async fn adopt(
        self: &Arc<Self>,
        session_id: &str,
        reg: Arc<Registry>,
    ) -> Result<Work, ApiError> {
        let session = reg
            .get(session_id)
            .await
            .ok_or_else(|| ApiError::not_found("No session with that id."))?;
        let _op = self.op.lock().await;
        let mut work =
            adopt_session(uuid_v4(), &session, now_ms()).map_err(ApiError::unprocessable)?;
        reg.set_work_link(session_id, &work.id, "n1")
            .await
            .map_err(|e| e.into_api())?;
        let met = session
            .goal
            .as_ref()
            .is_some_and(|g| g.status == syncaidync_core::GoalStatus::Met);
        if met {
            let (fingerprint, paths) = fingerprint_session(&session).await;
            let _ = freeze_node(&mut work, "n1", fingerprint, paths, now_ms());
        }
        self.store_publish(work.clone()).await;
        Ok(work)
    }

    /// Freeze a working node because you say it is done, then start what was waiting on it.
    pub async fn freeze_by_hand(
        self: &Arc<Self>,
        id: &str,
        node_id: &str,
        reg: Arc<Registry>,
    ) -> Result<Work, ApiError> {
        let _op = self.op.lock().await;
        let mut work = self
            .get(id)
            .await
            .ok_or_else(|| ApiError::not_found("No work with that id."))?;
        let node = work
            .nodes
            .iter()
            .find(|n| n.id == node_id)
            .ok_or_else(|| ApiError::not_found("No node with that id."))?;
        if node.status != NodeStatus::Working {
            return Err(ApiError::unprocessable(
                "Only a working node can be frozen.",
            ));
        }
        let session = match node.session.as_deref() {
            Some(s) => reg.get(s).await,
            None => None,
        };
        let (fingerprint, paths) = match &session {
            Some(s) => fingerprint_session(s).await,
            None => (String::new(), None),
        };
        freeze_node(&mut work, node_id, fingerprint, paths, now_ms())
            .map_err(ApiError::unprocessable)?;
        for e in self.spawn_ready(&mut work, &reg).await {
            eprintln!("syncaidync: work spawn after freeze: {}", e.message);
        }
        self.store_publish(work.clone()).await;
        Ok(work)
    }

    pub async fn accept(&self, id: &str, node: &str) -> Result<Work, ApiError> {
        let _op = self.op.lock().await;
        let mut work = self
            .get(id)
            .await
            .ok_or_else(|| ApiError::not_found("No work with that id."))?;
        accept_gate(&mut work, node, now_ms()).map_err(ApiError::unprocessable)?;
        self.store_publish(work.clone()).await;
        Ok(work)
    }

    /// Accept a cleanup gate for the lead. Checked here, against the work and the goal as they
    /// are now, whatever the lead was shown.
    pub async fn accept_by_lead(
        &self,
        id: &str,
        node: &str,
        reg: &Registry,
    ) -> Result<Work, ApiError> {
        let _op = self.op.lock().await;
        let mut work = self
            .get(id)
            .await
            .ok_or_else(|| ApiError::not_found("No work with that id."))?;
        let goal = node_goal(&work, node, reg).await;
        lead_may_accept(&work, node, goal.as_ref()).map_err(ApiError::unprocessable)?;
        accept_gate(&mut work, node, now_ms()).map_err(ApiError::unprocessable)?;
        self.store_publish(work.clone()).await;
        Ok(work)
    }

    /// Retry for the lead by itself, which may do so only a few times per node.
    pub async fn retry_by_lead(
        self: &Arc<Self>,
        id: &str,
        node_id: &str,
        reg: Arc<Registry>,
    ) -> Result<Work, ApiError> {
        let _op = self.op.lock().await;
        let mut work = self
            .get(id)
            .await
            .ok_or_else(|| ApiError::not_found("No work with that id."))?;
        retry_node_by_lead(&mut work, node_id, now_ms()).map_err(ApiError::unprocessable)?;
        self.spawn_and_publish(work, &reg).await
    }

    pub async fn retry(
        self: &Arc<Self>,
        id: &str,
        node_id: &str,
        reg: Arc<Registry>,
    ) -> Result<Work, ApiError> {
        let _op = self.op.lock().await;
        let mut work = self
            .get(id)
            .await
            .ok_or_else(|| ApiError::not_found("No work with that id."))?;
        retry_node(&mut work, node_id, now_ms()).map_err(ApiError::unprocessable)?;
        self.spawn_and_publish(work, &reg).await
    }

    pub async fn add_node(
        self: &Arc<Self>,
        id: &str,
        mut node: Node,
        reg: Arc<Registry>,
    ) -> Result<Work, ApiError> {
        ensure_goal_has_check(&mut node.goal);
        let installed = installed_agents();
        let _op = self.op.lock().await;
        let mut work = self
            .get(id)
            .await
            .ok_or_else(|| ApiError::not_found("No work with that id."))?;
        add_node(&mut work, node, &installed, now_ms()).map_err(ApiError::unprocessable)?;
        self.spawn_and_publish(work, &reg).await
    }

    /// Make the keeper's fixes to one work in one change, then start whatever became ready.
    /// Each fix's outcome comes back in order: a short detail, or why it was not made.
    pub async fn apply_fixes(
        self: &Arc<Self>,
        id: &str,
        fixes: &[syncaidync_core::keeper::Fix],
        default_agent: AgentId,
        reg: Arc<Registry>,
    ) -> Result<(Work, Vec<Result<String, String>>), ApiError> {
        use syncaidync_core::keeper::Fix;
        let installed = installed_agents();
        let _op = self.op.lock().await;
        let mut work = self
            .get(id)
            .await
            .ok_or_else(|| ApiError::not_found("No work with that id."))?;
        let mut outcomes = Vec::new();
        for fix in fixes {
            let mut trial = work.clone();
            let at = now_ms();
            let outcome = match fix {
                Fix::AddNode {
                    title,
                    node_kind,
                    goal,
                    done_when,
                    depends_on,
                    before,
                    agent,
                } => {
                    let ids: Vec<String> = trial.nodes.iter().map(|n| n.id.clone()).collect();
                    let fit = agent
                        .filter(|a| installed.contains(a))
                        .or_else(|| installed.contains(&default_agent).then_some(default_agent))
                        .or_else(|| installed.first().copied())
                        .unwrap_or(AgentId::Claude);
                    let mut node = syncaidync_core::node_from_action(
                        title, *node_kind, goal, done_when, depends_on, fit, &ids,
                    );
                    ensure_goal_has_check(&mut node.goal);
                    let new_id = node.id.clone();
                    add_node(&mut trial, node, &installed, at).and_then(|_| {
                        for b in before {
                            let mut deps = trial
                                .nodes
                                .iter()
                                .find(|n| n.id == *b)
                                .map(|n| n.depends_on.clone())
                                .ok_or_else(|| format!("No node {b} to put after it."))?;
                            deps.push(new_id.clone());
                            set_node_deps(&mut trial, b, deps, at)?;
                        }
                        Ok(format!("{new_id}, {}", fit.as_str()))
                    })
                }
                Fix::EditNode {
                    node,
                    goal,
                    done_when,
                } => syncaidync_core::edit_node_goal(&mut trial, node, goal, done_when, at)
                    .map(|_| String::new()),
                Fix::Rewire { node, depends_on } => {
                    set_node_deps(&mut trial, node, depends_on.clone(), at).map(|_| String::new())
                }
            };
            if outcome.is_ok() {
                work = trial;
            }
            outcomes.push(outcome);
        }
        if outcomes.iter().all(|o| o.is_err()) {
            return Ok((work, outcomes));
        }
        let work = self.spawn_and_publish(work, &reg).await?;
        Ok((work, outcomes))
    }

    pub async fn drop_node(
        self: &Arc<Self>,
        id: &str,
        node_id: &str,
        reg: Arc<Registry>,
    ) -> Result<Work, ApiError> {
        let _op = self.op.lock().await;
        let mut work = self
            .get(id)
            .await
            .ok_or_else(|| ApiError::not_found("No work with that id."))?;
        drop_node(&mut work, node_id, now_ms()).map_err(ApiError::unprocessable)?;
        self.spawn_and_publish(work, &reg).await
    }

    pub async fn set_node_deps(
        self: &Arc<Self>,
        id: &str,
        node_id: &str,
        depends_on: Vec<String>,
        reg: Arc<Registry>,
    ) -> Result<Work, ApiError> {
        let _op = self.op.lock().await;
        let mut work = self
            .get(id)
            .await
            .ok_or_else(|| ApiError::not_found("No work with that id."))?;
        set_node_deps(&mut work, node_id, depends_on, now_ms()).map_err(ApiError::unprocessable)?;
        self.spawn_and_publish(work, &reg).await
    }

    /// Persist the change, then start whatever it made ready. The work is saved even when a
    /// node cannot start (that node shows as failed); the first such error is returned.
    async fn spawn_and_publish(
        &self,
        mut work: Work,
        reg: &Arc<Registry>,
    ) -> Result<Work, ApiError> {
        let failures = self.spawn_ready(&mut work, reg).await;
        self.store_publish(work.clone()).await;
        match failures.into_iter().next() {
            Some(e) => Err(e),
            None => Ok(work),
        }
    }

    pub async fn drop_work(&self, id: &str, reg: &Registry) -> Result<Work, ApiError> {
        let _op = self.op.lock().await;
        let mut work = self
            .get(id)
            .await
            .ok_or_else(|| ApiError::not_found("No work with that id."))?;
        for n in &work.nodes {
            // A frozen node's goal was met; leave that record as it is.
            if matches!(n.status, NodeStatus::Frozen | NodeStatus::Dropped) {
                continue;
            }
            if let Some(sid) = &n.session {
                let _ = reg
                    .update_goal(sid, |sess| {
                        if let Some(goal) = sess.goal.as_mut() {
                            goal.status = syncaidync_core::GoalStatus::Dropped;
                            goal.paused = None;
                            goal.running = None;
                        }
                        Ok(())
                    })
                    .await;
            }
        }
        drop_work(&mut work, now_ms());
        self.store_publish(work.clone()).await;
        Ok(work)
    }

    pub async fn remove(&self, id: &str) -> Result<(), ApiError> {
        let _op = self.op.lock().await;
        let removed = self.inner.lock().await.remove(id);
        if removed.is_none() {
            return Err(ApiError::not_found("No work with that id."));
        }
        self.hub
            .publish("work_gone", &serde_json::json!({ "id": id }));
        self.persist().await;
        Ok(())
    }

    pub async fn flush(&self) {
        self.saver.flush().await;
    }

    pub async fn suggest_lessons(
        &self,
        id: &str,
        agent: AgentId,
        model: Option<&str>,
        reg: &Registry,
    ) -> Result<Vec<Takeaway>, ApiError> {
        if matches!(agent, AgentId::Shell) {
            return Err(ApiError::bad_request(
                "Pick Claude, Codex, Pi, or Cursor Agent to compile lessons.",
            ));
        }
        let work = self
            .get(id)
            .await
            .ok_or_else(|| ApiError::not_found("No work with that id."))?;
        let mut summary = summarize_work(&work);
        for n in &work.nodes {
            if let Some(sid) = &n.session {
                if let Some(session) = reg.get(sid).await {
                    let bit = crate::takeaways::condensed(&session, &self.home, 8_000);
                    if !bit.trim().is_empty() {
                        summary.push_str(&format!("\n--- node {} transcript ---\n{bit}\n", n.id));
                    }
                }
            }
        }
        let prompt = build_postmortem_prompt(&summary);
        let reply = crate::oneshot::run(agent, model, &prompt)
            .await
            .map_err(crate::oneshot::OneshotError::into_api)?;
        let repo = match first_session(&work, reg).await {
            Some(session) => crate::takeaways::resolve_repo_toplevel(&session).await,
            None => None,
        };
        let ctx = crate::takeaways::dest_ctx_in(repo, &self.home);
        let mut list = parse_takeaways_reply(&reply);
        if ctx.repo.is_none() {
            // There is no project file to save these to.
            for t in list.iter_mut().filter(|t| t.scope == "project") {
                t.scope = "everywhere".into();
            }
        }
        Ok(crate::lessons::only_new(list, &ctx).await)
    }

    /// A work just finished: suggest upgrades from it in the background. They wait on the work
    /// until you save or dismiss them.
    fn suggest_upgrades_soon(&self, work: &Work) {
        let installed = installed_agents();
        let agent = work
            .nodes
            .iter()
            .filter(|n| n.status == NodeStatus::Frozen && n.session.is_some())
            .map(|n| n.fit.agent)
            .find(|a| installed.contains(a));
        let (Some(agent), Some(reg)) = (agent, self.registry.get().and_then(Weak::upgrade)) else {
            return;
        };
        let Some(works) = reg.works() else {
            return;
        };
        let (id, title) = (work.id.clone(), work.title.clone());
        tokio::spawn(async move {
            let message = match works.suggest_lessons(&id, agent, None, &reg).await {
                Ok(list) if list.is_empty() => return,
                Ok(list) => {
                    let n = list.len();
                    if !works.set_upgrades(&id, list).await {
                        return;
                    }
                    let what = if n == 1 { "upgrade" } else { "upgrades" };
                    format!("“{title}” is done, with {n} {what} to review")
                }
                Err(e) => format!("Could not suggest upgrades for “{title}”: {}", e.message),
            };
            works.hub.publish(
                "work_notice",
                &serde_json::json!({ "id": id, "kind": "", "message": message }),
            );
        });
    }

    /// Put suggestions on a finished work. False when it is gone or has started again.
    async fn set_upgrades(&self, id: &str, list: Vec<Takeaway>) -> bool {
        let _op = self.op.lock().await;
        let Some(mut work) = self.get(id).await else {
            return false;
        };
        if work.status != WorkStatus::Done {
            return false;
        }
        work.upgrades = list;
        self.store_publish(work).await;
        true
    }

    /// Forget the suggestions waiting on a work.
    pub async fn dismiss_upgrades(&self, id: &str) -> Result<Work, ApiError> {
        let _op = self.op.lock().await;
        let mut work = self
            .get(id)
            .await
            .ok_or_else(|| ApiError::not_found("No work with that id."))?;
        work.upgrades.clear();
        self.store_publish(work.clone()).await;
        Ok(work)
    }

    pub async fn save_lessons(
        &self,
        id: &str,
        takeaways: &[Takeaway],
        reg: &Registry,
    ) -> Result<Vec<crate::takeaways::Written>, ApiError> {
        let work = self
            .get(id)
            .await
            .ok_or_else(|| ApiError::not_found("No work with that id."))?;
        let session = first_session(&work, reg).await.ok_or_else(|| {
            ApiError::unprocessable(
                "No session from this work to choose where upgrades are written.",
            )
        })?;
        let written = crate::takeaways::save(&session, &self.home, takeaways, &work.title).await?;
        if !work.upgrades.is_empty() {
            self.dismiss_upgrades(id).await?;
        }
        Ok(written)
    }

    pub async fn merge_preview(
        &self,
        id: &str,
        reg: &Registry,
    ) -> Result<WorkMergePreview, ApiError> {
        let work = self
            .get(id)
            .await
            .ok_or_else(|| ApiError::not_found("No work with that id."))?;
        if work.status != WorkStatus::Done {
            return Err(ApiError::unprocessable(
                "Finish the work (every node frozen, gates accepted) before merging.",
            ));
        }
        if work.merged_at.is_some() {
            return Err(ApiError::unprocessable(
                "Those branches were already merged into the base for this work.",
            ));
        }
        build_merge_preview(&work, reg).await
    }

    pub async fn merge(&self, id: &str, reg: &Registry) -> Result<WorkMergeResult, ApiError> {
        let preview = self.merge_preview(id, reg).await?;
        if let Some(blocked) = &preview.blocked {
            return Err(ApiError::unprocessable(blocked.clone()));
        }
        let mut merged = Vec::new();
        for branch in &preview.branches {
            if branch.commits.is_empty() {
                continue;
            }
            let message = format!(
                "Merge {} into {} (SyncAiDync work)",
                branch.branch, preview.base
            );
            let outcome = git::run_timeout(
                Path::new(&preview.repo),
                &[
                    "merge",
                    "--no-ff",
                    "--no-edit",
                    "-m",
                    &message,
                    &branch.branch,
                ],
                std::time::Duration::from_secs(120),
            )
            .await;
            match outcome {
                Ok(_) => {
                    let tip = git::rev_parse(Path::new(&preview.repo), "HEAD")
                        .await
                        .unwrap_or_default();
                    merged.push(WorkMergedBranch {
                        node: branch.node.clone(),
                        branch: branch.branch.clone(),
                        commit: tip.chars().take(12).collect(),
                    });
                }
                Err(e) => {
                    let _ = git::run(Path::new(&preview.repo), &["merge", "--abort"]).await;
                    return Err(ApiError::unprocessable(format!(
                        "Could not merge {}: {}. Any earlier merges in this batch were kept.",
                        branch.branch, e.message
                    )));
                }
            }
        }
        let at = now_ms();
        let _op = self.op.lock().await;
        if let Some(mut work) = self.get(id).await {
            work.merged_at = Some(at);
            work.updated_at = at;
            self.store_publish(work).await;
        }
        Ok(WorkMergeResult {
            repo: preview.repo,
            base: preview.base,
            merged,
        })
    }

    /// When a work-linked session ends without meeting its goal, mark that node failed.
    pub async fn on_session_ended(&self, session: &syncaidync_core::Session) {
        let (Some(work_id), Some(node_id)) = (&session.work, &session.node) else {
            return;
        };
        let goal_status = session.goal.as_ref().map(|g| g.status);
        if matches!(
            goal_status,
            Some(syncaidync_core::GoalStatus::Met | syncaidync_core::GoalStatus::Dropped)
        ) {
            return;
        }
        let _op = self.op.lock().await;
        let mut work = match self.get(work_id).await {
            Some(w) => w,
            None => return,
        };
        let current = work
            .nodes
            .iter()
            .any(|n| n.id == *node_id && n.session.as_deref() == Some(session.id.as_str()));
        if !current {
            return;
        }
        let before = work.clone();
        mark_node_failed(&mut work, node_id, now_ms());
        if work != before {
            self.store_publish(work).await;
        }
    }
}

/// The goal of the session that runs a node now.
pub async fn node_goal(work: &Work, node: &str, reg: &Registry) -> Option<syncaidync_core::Goal> {
    let session = work
        .nodes
        .iter()
        .find(|n| n.id == node)
        .and_then(|n| n.session.as_deref())?;
    reg.get(session).await.and_then(|s| s.goal)
}

async fn spawn_node(
    home: &Path,
    work: &Work,
    node: &Node,
    settings: WorkSettings,
    reg: &Arc<Registry>,
) -> Result<String, ApiError> {
    // The work id keeps two works with the same title apart.
    let short: String = work.id.chars().filter(|c| *c != '-').take(6).collect();
    let branch = format!("dync/{}-{short}/{}", slug(&work.title), node.id);
    let workspace = match &work.workspace {
        WorkWorkspace::Worktree { repo, base } => {
            let base = base
                .as_deref()
                .filter(|b| !b.trim().is_empty())
                .unwrap_or("HEAD");
            let branch = free_branch(repo, &branch).await;
            workspaces::create_worktree(home, repo, base, &branch)
                .await
                .map_err(workspace_api)?
        }
        WorkWorkspace::Folder { path } => {
            // In place: every node works in the folder itself, on whatever is checked out, one
            // node at a time (mark_ready). New worktree is the way to isolate nodes.
            folder_workspace(path).await?
        }
        WorkWorkspace::Scratch => {
            workspaces::create_scratch(home, &format!("{}-{}", work.id, node.id))
                .map_err(workspace_api)?
        }
    };

    // What finished steps reported, so this one reuses it instead of doing it again.
    let mut found: Vec<(String, String)> = Vec::new();
    for n in work.nodes.iter().filter(|n| n.status == NodeStatus::Frozen) {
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
    let done: Vec<syncaidync_core::DoneNote> = found
        .iter()
        .map(|(node, summary)| syncaidync_core::DoneNote { node, summary })
        .collect();
    let brief = syncaidync_core::node_prompt(work, node, &done);
    let mut goal = node.goal.clone();
    ensure_goal_has_check(&mut goal);
    let session = reg
        .create_prepared(PreparedSession {
            agent: node.fit.agent,
            model: node.fit.model.clone(),
            autonomy: syncaidync_core::node_autonomy(work, &settings),
            title: Some(format!("{} · {}", work.title, node.title)),
            prompt: Some(brief),
            workspace,
            pull: None,
            goal: Some(goal),
            work: Some(work.id.clone()),
            node: Some(node.id.clone()),
        })
        .await
        .map_err(CreateError::into_api)?;
    Ok(session.id)
}

/// Why a new work could not run there, by the same rules that starting it applies. Checked
/// before a graph is drawn, so a wrong path is refused at once.
pub async fn check_place(ws: &WorkWorkspace) -> Result<(), String> {
    let full = |path: &str| {
        let p = workspaces::expand_tilde(path);
        if p.is_absolute() {
            Ok(p)
        } else {
            Err("Give the folder’s full path, starting with / or ~/.".to_string())
        }
    };
    match ws {
        WorkWorkspace::Scratch => Ok(()),
        WorkWorkspace::Folder { path } => {
            full(path)?;
            workspaces::create_folder(path)
                .await
                .map(|_| ())
                .map_err(|e| workspace_api(e).message)
        }
        WorkWorkspace::Worktree { repo, base } => {
            let root = full(repo)?;
            if !root.is_dir() {
                return Err("That repository folder does not exist.".into());
            }
            if !git::is_repo(&root).await {
                return Err("That folder is not a git repository.".into());
            }
            let base = base.as_deref().map(str::trim).filter(|b| !b.is_empty());
            if base.is_some_and(|b| b.starts_with('-')) {
                return Err("That base branch is not valid.".into());
            }
            match git::rev_parse(&root, base.unwrap_or("HEAD")).await {
                Ok(_) => Ok(()),
                Err(_) => Err(match base {
                    Some(b) => format!("Could not resolve base branch '{b}'."),
                    None => "That repository has no commits yet.".into(),
                }),
            }
        }
    }
}

async fn folder_workspace(path: &str) -> Result<syncaidync_core::Workspace, ApiError> {
    let root = workspaces::expand_tilde(path);
    if !root.is_dir() {
        return Err(ApiError::bad_request("That folder does not exist."));
    }
    workspaces::create_folder(path).await.map_err(workspace_api)
}

/// `branch`, or `branch-2`, `branch-3`… when a retried node's earlier branch is still there.
async fn free_branch(repo: &str, branch: &str) -> String {
    let root = workspaces::expand_tilde(repo);
    let Ok(top) = git::toplevel(&root).await else {
        return branch.to_string();
    };
    if !matches!(git::branch_exists(&top, branch).await, Ok(true)) {
        return branch.to_string();
    }
    for n in 2..100 {
        let next = format!("{branch}-{n}");
        if !matches!(git::branch_exists(&top, &next).await, Ok(true)) {
            return next;
        }
    }
    branch.to_string()
}

/// Saved takeaways for planning a work here, the ones closest to its prompt first.
async fn gather_lessons(home: &Path, workspace: &CreateWorkspace, prompt: &str) -> String {
    let ctx = crate::takeaways::dest_ctx_in(draft_repo_path(workspace).await, home);
    let today = crate::takeaways::today().await;
    let all = crate::lessons::collect(&ctx);
    lesson_lines(&pick_lessons(all, prompt, &today, usize::MAX, MAX_LESSONS))
}

async fn draft_repo_path(workspace: &CreateWorkspace) -> Option<PathBuf> {
    match workspace {
        CreateWorkspace::Scratch {} => None,
        CreateWorkspace::Worktree { repo, .. } => {
            let root = workspaces::expand_tilde(repo);
            if !root.is_dir() {
                return None;
            }
            git::toplevel(&root).await.ok()
        }
        CreateWorkspace::Folder { path, .. } => {
            let root = workspaces::expand_tilde(path);
            if !root.is_dir() {
                return None;
            }
            git::toplevel(&root).await.ok()
        }
    }
}

/// Drafts often leave some criteria without checks. Fill those with a manual check so Start
/// does not fail goal validation mid-spawn.
fn ensure_goal_has_check(goal: &mut syncaidync_core::NewGoal) {
    if goal.criteria.is_empty() {
        return;
    }
    let mut next_id = goal.checks.len() + 1;
    for k in goal.criteria.clone() {
        if goal.checks.iter().any(|c| c.criterion == k.id) {
            continue;
        }
        let title = {
            let t = k.text.trim();
            if t.is_empty() {
                "Confirm the criterion holds".into()
            } else {
                let mut short: String = t.chars().take(72).collect();
                if t.chars().count() > 72 {
                    short.push('…');
                }
                short
            }
        };
        // Checks dropped by an edit leave gaps, so the next number may be taken.
        while goal.checks.iter().any(|c| c.id == format!("c{next_id}")) {
            next_id += 1;
        }
        goal.checks.push(syncaidync_core::goal::Check {
            id: format!("c{next_id}"),
            criterion: k.id,
            title,
            kind: syncaidync_core::goal::CheckKind::Manual,
            stage: Default::default(),
            command: None,
            guards: Vec::new(),
            timeout_s: syncaidync_core::goal::DEFAULT_TIMEOUT_S,
            why: "No automated check was drafted for this criterion; tick when done.".into(),
            done: false,
            last: None,
            claim: None,
            ticked_by: None,
        });
        next_id += 1;
    }
}

/// The node's output fingerprint and changed paths. Paths are `None` when they cannot be known
/// (a workspace without git), which prices the gate as cleanup rather than one-click.
async fn fingerprint_session(session: &syncaidync_core::Session) -> (String, Option<Vec<String>>) {
    let root = PathBuf::from(&session.workspace.path);
    let tip = git::rev_parse(&root, "HEAD").await.ok();
    let paths = match &session.workspace.base_commit {
        Some(base_commit) => changes::gather_async(ChangeSource::Folder {
            root: root.clone(),
            base_commit: base_commit.clone(),
            base_label: session
                .workspace
                .base
                .clone()
                .unwrap_or_else(|| base_commit.chars().take(7).collect()),
        })
        .await
        .ok()
        .map(|set| set.files.into_iter().map(|f| f.path).collect::<Vec<_>>()),
        None => None,
    };
    let fingerprint = tip.unwrap_or_else(|| {
        use sha2::{Digest, Sha256};
        let mut h = Sha256::new();
        let mut sorted = paths.clone().unwrap_or_default();
        sorted.sort();
        for p in &sorted {
            h.update(p.as_bytes());
            h.update([0]);
        }
        format!("{:x}", h.finalize())
    });
    (fingerprint, paths)
}

fn slug(title: &str) -> String {
    let mut s: String = title
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() {
                c.to_ascii_lowercase()
            } else {
                '-'
            }
        })
        .collect();
    while s.contains("--") {
        s = s.replace("--", "-");
    }
    let s = s.trim_matches('-').chars().take(40).collect::<String>();
    if s.is_empty() {
        "work".into()
    } else {
        s
    }
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn workspace_to_create(ws: &WorkWorkspace) -> CreateWorkspace {
    match ws {
        WorkWorkspace::Worktree { repo, base } => CreateWorkspace::Worktree {
            repo: repo.clone(),
            base: base.clone().unwrap_or_else(|| "HEAD".into()),
            branch: "dync/draft".into(),
        },
        WorkWorkspace::Folder { path } => CreateWorkspace::Folder {
            path: path.clone(),
            create: false,
        },
        WorkWorkspace::Scratch => CreateWorkspace::Scratch {},
    }
}

pub fn installed_agents() -> Vec<AgentId> {
    [
        AgentId::Claude,
        AgentId::Codex,
        AgentId::Pi,
        AgentId::Cursor,
    ]
    .into_iter()
    .filter(|a| crate::agents_discover::find_bin(*a).is_some())
    .collect()
}

#[derive(Debug, Clone, Serialize)]
pub struct WorkMergeBranch {
    pub node: String,
    pub branch: String,
    pub commits: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct WorkMergePreview {
    pub repo: String,
    pub base: String,
    pub branches: Vec<WorkMergeBranch>,
    pub blocked: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct WorkMergedBranch {
    pub node: String,
    pub branch: String,
    pub commit: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct WorkMergeResult {
    pub repo: String,
    pub base: String,
    pub merged: Vec<WorkMergedBranch>,
}

async fn first_session(work: &Work, reg: &Registry) -> Option<syncaidync_core::Session> {
    for n in &work.nodes {
        if let Some(sid) = &n.session {
            if let Some(s) = reg.get(sid).await {
                return Some(s);
            }
        }
    }
    None
}

async fn build_merge_preview(work: &Work, reg: &Registry) -> Result<WorkMergePreview, ApiError> {
    let mut repo = None;
    let mut base = None;
    let mut branches = Vec::new();
    for n in &work.nodes {
        if n.status != NodeStatus::Frozen {
            continue;
        }
        let Some(sid) = &n.session else {
            continue;
        };
        let Some(session) = reg.get(sid).await else {
            continue;
        };
        if session.workspace.kind != WorkspaceKind::Worktree {
            continue;
        }
        let Some(r) = session.workspace.repo.clone() else {
            continue;
        };
        let Some(branch) = session.workspace.branch.clone() else {
            continue;
        };
        let b = session
            .workspace
            .base
            .clone()
            .unwrap_or_else(|| "main".into());
        if repo.is_none() {
            repo = Some(r.clone());
            base = Some(b.clone());
        } else if repo.as_deref() != Some(r.as_str()) {
            return Ok(WorkMergePreview {
                repo: r,
                base: b,
                branches: Vec::new(),
                blocked: Some(
                    "Nodes used more than one repository. Merge each branch in Git yourself."
                        .into(),
                ),
            });
        }
        let commits = git::run(
            Path::new(&r),
            &["log", "--oneline", &format!("{}..{}", b, branch)],
        )
        .await
        .map(|out| out.lines().take(20).map(str::to_string).collect::<Vec<_>>())
        .unwrap_or_default();
        branches.push(WorkMergeBranch {
            node: n.id.clone(),
            branch,
            commits,
        });
    }
    let (Some(repo), Some(base)) = (repo, base) else {
        return Err(ApiError::unprocessable(
            "No worktree branches to merge. Scratch and plain folders stay where they are.",
        ));
    };
    let mut blocked = None;
    if branches.is_empty() {
        blocked = Some("No frozen worktree nodes to merge.".into());
    } else if let Ok(cur) = git::current_branch(Path::new(&repo)).await {
        if !cur.is_empty() && cur != base {
            blocked = Some(format!(
                "{repo} is on branch {cur}. Check out {base} there first."
            ));
        }
    }
    Ok(WorkMergePreview {
        repo,
        base,
        branches,
        blocked,
    })
}

fn workspace_api(e: crate::workspaces::WorkspaceError) -> ApiError {
    match e {
        crate::workspaces::WorkspaceError::BadRequest(m) => ApiError::bad_request(m),
        crate::workspaces::WorkspaceError::Conflict(m) => {
            ApiError::new(hyper::StatusCode::CONFLICT, "conflict", m)
        }
        crate::workspaces::WorkspaceError::Unprocessable(m) => ApiError::unprocessable(m),
        crate::workspaces::WorkspaceError::Internal(_) => ApiError::internal(),
    }
}
