//! The keeper runs beside the lead: when a node stalls, or freezes with nodes still to start,
//! a one-shot run of the lead's agent reads the work's graph and may fix it. What it does goes
//! into the journal as actions.

use std::collections::HashMap;
use std::sync::Arc;

use syncaidync_core::keeper::{
    build_prompt, fix_summary, parse_plan, so_far, worth_a_look, Trigger,
};
use syncaidync_core::{strip_ansi, EntryKind, Refs, Work};

use super::Lead;
use crate::registry::Registry;
use crate::works::Works;

/// Keeper runs for one work in an hour, at most.
pub const MAX_RUNS_PER_HOUR: usize = 8;

/// Per work: start times in the last hour, and whether a run is going now.
#[derive(Default)]
pub struct Runs {
    by_work: HashMap<String, (Vec<u64>, bool)>,
}

impl Runs {
    /// Claim a run for `work` at `now`, unless one is going or the hour's runs are used up.
    fn claim(&mut self, work: &str, now: u64) -> bool {
        let (times, busy) = self.by_work.entry(work.to_string()).or_default();
        times.retain(|t| now.saturating_sub(*t) < 3_600_000);
        if *busy || times.len() >= MAX_RUNS_PER_HOUR {
            return false;
        }
        times.push(now);
        *busy = true;
        true
    }

    fn release(&mut self, work: &str) {
        if let Some((_, busy)) = self.by_work.get_mut(work) {
            *busy = false;
        }
    }
}

impl Lead {
    fn keeper_on(works: &Works) -> bool {
        works.settings().keeper
    }

    /// A node of `work` stopped short of its goal.
    pub(super) async fn keep_stalled(&self, work: &str, node: &str, why: &str) {
        let Some((reg, works)) = self.links() else {
            return;
        };
        if !Self::keeper_on(&works) {
            return;
        }
        let Some(w) = works.get(work).await else {
            return;
        };
        let session = w
            .nodes
            .iter()
            .find(|n| n.id == node)
            .and_then(|n| n.session.clone());
        let tail = match &session {
            Some(s) => reg.terminal_text(s, 8 * 1024).await.unwrap_or_default(),
            None => String::new(),
        };
        let trigger = Trigger::Stalled {
            node: node.to_string(),
            why: why.to_string(),
            tail: strip_ansi(&tail),
        };
        self.keep(&reg, &works, w, trigger).await;
    }

    /// A node of `after` froze: look at what is left, when something is.
    pub(super) async fn keep_froze(&self, after: &Work, node: &str) {
        let Some((reg, works)) = self.links() else {
            return;
        };
        if !Self::keeper_on(&works) || !worth_a_look(after) {
            return;
        }
        let trigger = Trigger::Froze {
            node: node.to_string(),
        };
        self.keep(&reg, &works, after.clone(), trigger).await;
    }

    /// Boxed: the keeper's fixes are recorded like any change to a work, which can wake it.
    fn keep<'a>(
        &'a self,
        reg: &'a Arc<Registry>,
        works: &'a Arc<Works>,
        work: Work,
        trigger: Trigger,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = ()> + Send + 'a>> {
        Box::pin(async move {
            let now = crate::lead::now_ms();
            let claimed = {
                let mut runs = self.keeper_runs.lock().unwrap_or_else(|e| e.into_inner());
                runs.claim(&work.id, now)
            };
            if !claimed {
                return;
            }
            self.keep_now(reg, works, &work, &trigger).await;
            let mut runs = self.keeper_runs.lock().unwrap_or_else(|e| e.into_inner());
            runs.release(&work.id);
        })
    }

    async fn keep_now(
        &self,
        reg: &Arc<Registry>,
        works: &Arc<Works>,
        work: &Work,
        trigger: &Trigger,
    ) {
        let settings = self.inner.lock().await.settings.clone();
        let done = so_far(&self.inner.lock().await.journal, &work.id);
        let prompt = build_prompt(work, trigger, &done);
        let refs = Refs {
            work: Some(work.id.clone()),
            node: Some(trigger.node().to_string()),
            session: None,
        };
        let reply = crate::oneshot::run(settings.agent, settings.model.as_deref(), &prompt).await;
        let plan = match reply.map_err(|e| e.message()).and_then(|t| parse_plan(&t)) {
            Ok(p) => p,
            Err(m) => {
                let _ = self
                    .add(
                        EntryKind::Event,
                        &format!("The keeper could not look at “{}”: {m}", work.title),
                        refs,
                        false,
                        None,
                    )
                    .await;
                return;
            }
        };
        if plan.fixes.is_empty() && plan.refused.is_empty() {
            return;
        }
        let outcomes = if plan.fixes.is_empty() {
            Vec::new()
        } else {
            match works
                .apply_fixes(&work.id, &plan.fixes, settings.agent, reg.clone())
                .await
            {
                Ok((_, o)) => o,
                Err(e) => plan.fixes.iter().map(|_| Err(e.message.clone())).collect(),
            }
        };
        if !plan.reply.is_empty() {
            let _ = self
                .add(
                    EntryKind::Note,
                    &format!("Keeper: {}", plan.reply),
                    refs.clone(),
                    false,
                    None,
                )
                .await;
        }
        for (fix, outcome) in plan.fixes.iter().zip(outcomes) {
            let line = fix_summary(&work.title, fix, outcome.as_deref().map_err(String::as_str));
            let _ = self
                .add(EntryKind::Action, &line, refs.clone(), false, None)
                .await;
        }
        for why in &plan.refused {
            let _ = self
                .add(
                    EntryKind::Event,
                    &format!("Keeper did not apply a fix to “{}”: {why}", work.title),
                    refs.clone(),
                    false,
                    None,
                )
                .await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_run_at_a_time_and_a_few_an_hour_per_work() {
        let mut runs = Runs::default();
        assert!(runs.claim("w1", 0));
        assert!(!runs.claim("w1", 1), "one at a time");
        assert!(runs.claim("w2", 1), "other works are separate");
        runs.release("w1");
        for i in 1..MAX_RUNS_PER_HOUR as u64 {
            assert!(runs.claim("w1", i));
            runs.release("w1");
        }
        assert!(!runs.claim("w1", 100), "the hour's runs are used up");
        assert!(
            runs.claim("w1", 3_600_000 + 1),
            "an hour later there is room again"
        );
    }
}
