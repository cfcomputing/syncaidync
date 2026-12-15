//! Lead routes: the journal and the lead's settings.

use std::sync::Arc;

use hyper::body::Incoming;
use hyper::{Request, Response, StatusCode};
use serde::Deserialize;
use syncaidync_core::{AgentId, EntryKind, LeadSettings, Refs};

use crate::http::error::{ApiError, ApiResult};
use crate::http::json::{empty, json_response, read_json};
use crate::http::{AppState, Body};
use crate::lead::Lead;

fn lead(state: &AppState) -> ApiResult<Arc<Lead>> {
    state.lead.clone().ok_or_else(ApiError::internal)
}

pub async fn get(state: &AppState) -> ApiResult<Response<Body>> {
    json_response(StatusCode::OK, &lead(state)?.snapshot().await)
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
