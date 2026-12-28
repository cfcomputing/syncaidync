//! Lead routes: the journal and the lead's settings.

use std::sync::Arc;

use hyper::body::Incoming;
use hyper::{Request, Response, StatusCode};
use serde::Deserialize;
use syncaidync_core::{
    check_chosen_workspace, AgentId, EntryKind, LeadSettings, Refs, WorkWorkspace,
};

use crate::http::error::{ApiError, ApiResult};
use crate::http::json::{empty, json_response, read_json};
use crate::http::{AppState, Body};
use crate::lead::Lead;

fn lead(state: &AppState) -> ApiResult<Arc<Lead>> {
    state.lead.clone().ok_or_else(ApiError::internal)
}

pub async fn get(state: &AppState) -> ApiResult<Response<Body>> {
    let lead = lead(state)?;
    let file = lead.snapshot().await;
    json_response(
        StatusCode::OK,
        &serde_json::json!({
            "version": file.version,
            "settings": file.settings,
            "journal": file.journal,
            "thinking": lead.thinking(),
            "holding": lead.holding(),
            "planning": file.planning,
            "thread": crate::lead::thread_summary(file.thread.as_ref()),
        }),
    )
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AskBody {
    /// May be left out when `workspace` answers a question about where to work.
    #[serde(default)]
    text: String,
    /// The folder picker's choice: where new works run unless a folder is named. With `answers`
    /// naming a question about where to work, it is the answer.
    #[serde(default)]
    workspace: Option<WorkWorkspace>,
    /// What the driver points at: a session, a node or a work. Its ids go to the lead with the
    /// message and stay on the message in the journal.
    #[serde(default)]
    about: AboutBody,
    /// The question from the lead that this answers, by its journal id.
    #[serde(default)]
    answers: Option<String>,
}

#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields)]
struct AboutBody {
    #[serde(default)]
    work: Option<String>,
    #[serde(default)]
    node: Option<String>,
    #[serde(default)]
    session: Option<String>,
}

const MAX_ID: usize = 64;

/// Check what the driver points at against the board, and fill in a session's work and node.
async fn resolve_about(
    about: AboutBody,
    reg: &crate::registry::Registry,
    works: &crate::works::Works,
) -> ApiResult<Refs> {
    let clean = |id: Option<String>| -> ApiResult<Option<String>> {
        match id.map(|s| s.trim().to_string()) {
            None => Ok(None),
            Some(s) if s.is_empty() => Ok(None),
            Some(s) if s.len() > MAX_ID => Err(ApiError::bad_request("That id is too long.")),
            Some(s) => Ok(Some(s)),
        }
    };
    let mut out = Refs {
        work: clean(about.work)?,
        node: clean(about.node)?,
        session: clean(about.session)?,
    };
    if let Some(id) = &out.session {
        let s = reg
            .get(id)
            .await
            .ok_or_else(|| ApiError::bad_request("That session is no longer on the board."))?;
        if out.work.is_none() && out.node.is_none() {
            out.work = s.work.clone();
            out.node = s.node.clone();
        }
    }
    if out.node.is_some() && out.work.is_none() {
        return Err(ApiError::bad_request("A node needs its work."));
    }
    if let Some(id) = &out.work {
        let w = works
            .get(id)
            .await
            .ok_or_else(|| ApiError::bad_request("That work is no longer on the board."))?;
        if let Some(node) = &out.node {
            if !w.nodes.iter().any(|n| &n.id == node) {
                return Err(ApiError::bad_request("That node is not in the work."));
            }
        }
    }
    Ok(out)
}

/// Tell the lead something. The message is written at once; the turn runs in the background
/// and its reply and actions arrive as journal entries.
pub async fn ask(state: &AppState, req: Request<Incoming>) -> ApiResult<Response<Body>> {
    let body: AskBody = read_json(req).await?;
    if let Some(ws) = &body.workspace {
        check_chosen_workspace(ws).map_err(ApiError::bad_request)?;
    }
    let reg = state.registry.clone().ok_or_else(ApiError::internal)?;
    let works = state.works.clone().ok_or_else(ApiError::internal)?;
    let about = resolve_about(body.about, &reg, &works).await?;
    let turn = lead(state)?
        .ask(
            &body.text,
            body.workspace,
            about,
            body.answers.as_deref(),
            reg,
            works,
        )
        .await?;
    json_response(StatusCode::ACCEPTED, &serde_json::json!({ "turn": turn }))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct NoteBody {
    text: String,
    #[serde(default)]
    pinned: bool,
    #[serde(default)]
    refs: Refs,
}

/// A note you write into the journal.
pub async fn add_note(state: &AppState, req: Request<Incoming>) -> ApiResult<Response<Body>> {
    let body: NoteBody = read_json(req).await?;
    let entry = lead(state)?
        .add(EntryKind::Note, &body.text, body.refs, body.pinned, None)
        .await?;
    json_response(StatusCode::CREATED, &entry)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct EditBody {
    #[serde(default)]
    text: Option<String>,
    #[serde(default)]
    pinned: Option<bool>,
}

pub async fn edit(state: &AppState, id: &str, req: Request<Incoming>) -> ApiResult<Response<Body>> {
    let body: EditBody = read_json(req).await?;
    if body.text.is_none() && body.pinned.is_none() {
        return Err(ApiError::bad_request("Send text, pinned, or both."));
    }
    let entry = lead(state)?
        .edit(id, body.text.as_deref(), body.pinned)
        .await?;
    json_response(StatusCode::OK, &entry)
}

/// Settle a question from the lead without answering it.
pub async fn dismiss(state: &AppState, id: &str) -> ApiResult<Response<Body>> {
    lead(state)?.dismiss(id).await?;
    Ok(empty(StatusCode::NO_CONTENT))
}

pub async fn delete(state: &AppState, id: &str) -> ApiResult<Response<Body>> {
    lead(state)?.delete(id).await?;
    Ok(empty(StatusCode::NO_CONTENT))
}

pub async fn settings_put(state: &AppState, req: Request<Incoming>) -> ApiResult<Response<Body>> {
    let next: LeadSettings = read_json(req).await?;
    if next.agent == AgentId::Shell {
        return Err(ApiError::unprocessable(
            "The lead needs an agent, not a shell.",
        ));
    }
    if next.max_auto_turns_per_hour > 120 {
        return Err(ApiError::unprocessable(
            "Keep automatic turns at 120 an hour or fewer.",
        ));
    }
    json_response(StatusCode::OK, &lead(state)?.set_settings(next).await)
}

/// Start a new conversation with the lead on its next turn. The journal stays.
pub async fn new_thread(state: &AppState) -> ApiResult<Response<Body>> {
    let lead = lead(state)?;
    lead.new_thread().await?;
    json_response(
        StatusCode::OK,
        &serde_json::json!({ "thread": lead.thread().await }),
    )
}
