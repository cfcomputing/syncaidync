//! Saved takeaways, read back for the agents that start next.

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

use syncaidync_core::{
    pick_lessons, read_lessons, takeaway_destination, title_key, with_lessons, AgentId, DestCtx,
    Lesson, Session, Takeaway, MAX_SESSION_LESSONS, MAX_SESSION_LESSON_CHARS,
};

const MAX_FILE_BYTES: u64 = 1024 * 1024;
const PROJECT_FILES: [&str; 3] = ["AGENTS.md", "CLAUDE.local.md", "CLAUDE.md"];

fn read(path: &Path) -> Option<String> {
    let meta = std::fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() > MAX_FILE_BYTES {
        return None;
    }
    let bytes = std::fs::read(path).ok()?;
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

/// Every saved takeaway that could apply in `ctx.repo`, whichever agent it was saved for: the
/// repository's first, then those about every repository.
pub fn collect(ctx: &DestCtx) -> Vec<Lesson> {
    let mut out = Vec::new();
    for name in PROJECT_FILES {
        if let Some(text) = ctx.repo.as_ref().and_then(|r| read(&r.join(name))) {
            out.extend(read_lessons(&text, true));
        }
    }
    let mut seen = BTreeSet::new();
    for (agent, scope) in [
        (AgentId::Claude, "note"),
        (AgentId::Claude, "everywhere"),
        (AgentId::Codex, "everywhere"),
        (AgentId::Pi, "everywhere"),
    ] {
        let Some(path) = takeaway_destination(agent, scope, ctx) else {
            continue;
        };
        if let Some(text) = read(Path::new(&path)) {
            if seen.insert(path) {
                out.extend(read_lessons(&text, false));
            }
        }
    }
    out
}

/// Lessons in the files `agent` reads by itself when it starts in one of `folders`.
fn read_by_the_agent(agent: AgentId, ctx: &DestCtx, folders: &[PathBuf]) -> BTreeSet<String> {
    let mut texts: Vec<String> = Vec::new();
    if matches!(agent, AgentId::Claude | AgentId::Codex | AgentId::Pi) {
        if let Some(path) = takeaway_destination(agent, "everywhere", ctx) {
            texts.extend(read(Path::new(&path)));
        }
    }
    for folder in folders {
        if agent == AgentId::Claude {
            let own = read(&folder.join("CLAUDE.md"));
            if own.as_ref().is_some_and(|t| t.contains("@AGENTS.md")) {
                texts.extend(read(&folder.join("AGENTS.md")));
            }
            texts.extend(own);
            texts.extend(read(&folder.join("CLAUDE.local.md")));
        } else {
            texts.extend(read(&folder.join("AGENTS.md")));
        }
    }
    texts
        .iter()
        .flat_map(|t| read_lessons(t, false))
        .map(|l| l.key)
        .collect()
}

/// `prompt` with the saved takeaways that fit it best, leaving out the ones the agent will read
/// in its own files anyway.
pub async fn add_to_prompt(session: &Session, sync_home: &Path, prompt: String) -> String {
    // A command for the CLI itself takes the rest of the line as its arguments.
    if prompt.trim().is_empty() || prompt.trim_start().starts_with(['/', '!']) {
        return prompt;
    }
    let ctx = crate::takeaways::dest_ctx(session, sync_home).await;
    let mut lessons = collect(&ctx);
    if lessons.is_empty() {
        return prompt;
    }
    let folder = PathBuf::from(&session.workspace.path);
    let mut folders = Vec::new();
    if let Ok(top) = crate::git::toplevel(&folder).await {
        folders.push(top);
    }
    folders.push(folder);
    let known = read_by_the_agent(session.agent, &ctx, &folders);
    lessons.retain(|l| !known.contains(&l.key));
    let today = crate::takeaways::today().await;
    let picked = pick_lessons(
        lessons,
        &prompt,
        &today,
        MAX_SESSION_LESSONS,
        MAX_SESSION_LESSON_CHARS,
    );
    with_lessons(&prompt, &picked)
}

/// Leave out suggestions that are saved already and have not expired.
pub async fn only_new(suggested: Vec<Takeaway>, ctx: &DestCtx) -> Vec<Takeaway> {
    let today = crate::takeaways::today().await;
    let saved: BTreeSet<String> = collect(ctx)
        .into_iter()
        .filter(|l| !l.expired(&today))
        .map(|l| l.key)
        .collect();
    suggested
        .into_iter()
        .filter(|t| !saved.contains(&title_key(&t.title)))
        .collect()
}
