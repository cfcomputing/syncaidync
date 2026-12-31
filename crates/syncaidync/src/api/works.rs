//! Work graph HTTP routes.

use std::sync::Arc;

use hyper::body::Incoming;
use hyper::{Request, Response, StatusCode};
use serde::Deserialize;
use syncaidync_core::{AgentId, Node, NodeEdit, Takeaway, WorkSettings, WorkWorkspace};

use crate::http::error::{ApiError, ApiResult};
use crate::http::json::{empty, json_response, read_json};
use crate::http::{AppState, Body};
use crate::registry::{CreateWorkspace, Registry};
use crate::works::{self, Works};

fn works(state: &AppState) -> ApiResult<Arc<Works>> {
    state.works.clone().ok_or_else(ApiError::internal)
}

fn registry(state: &AppState) -> ApiResult<Arc<Registry>> {
    state.registry.clone().ok_or_else(ApiError::internal)
}

#[derive(Deserialize)]
struct DraftBody {
    agent: AgentId,
    #[serde(default)]
    model: Option<String>,
    prompt: String,
    workspace: CreateWorkspace,
}

pub async fn draft(state: &AppState, req: Request<Incoming>) -> ApiResult<Response<Body>> {
    let body: DraftBody = read_json(req).await?;
    let model = body.model.as_deref().filter(|m| !m.is_empty());
    let installed = works::installed_agents();
    let out = works(state)?
        .draft(body.agent, model, &body.prompt, &body.workspace, &installed)
        .await?;
    json_response(StatusCode::OK, &out)
}

#[derive(Deserialize)]
struct StartBody {
    title: String,
    prompt: String,
    #[serde(default)]
    autonomy: bool,
    workspace: WorkWorkspace,
    nodes: Vec<Node>,
}

pub async fn create(state: &AppState, req: Request<Incoming>) -> ApiResult<Response<Body>> {
    let body: StartBody = read_json(req).await?;
    let work = works(state)?
        .start(
            body.title,
            body.prompt,
            body.autonomy,
            body.workspace,
            body.nodes,
            registry(state)?,
        )
        .await?;
    json_response(StatusCode::CREATED, &work)
}

pub async fn list(state: &AppState) -> ApiResult<Response<Body>> {
    let list = works(state)?.list().await;
    json_response(StatusCode::OK, &serde_json::json!({ "works": list }))
}

pub async fn get(state: &AppState, id: &str) -> ApiResult<Response<Body>> {
    let work = works(state)?
        .get(id)
        .await
        .ok_or_else(|| ApiError::not_found("No work with that id."))?;
    json_response(StatusCode::OK, &work)
}

pub async fn settings_get(state: &AppState) -> ApiResult<Response<Body>> {
    json_response(StatusCode::OK, &works(state)?.settings())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SettingsBody {
    auto_accept_cleanup: bool,
    auto_merge_when_done: bool,
    /// Left out by older pages: keep what is set.
    #[serde(default)]
    autonomy: Option<bool>,
    #[serde(default)]
    keeper: Option<bool>,
    #[serde(default)]
    suggest_upgrades: Option<bool>,
}

pub async fn settings_put(state: &AppState, req: Request<Incoming>) -> ApiResult<Response<Body>> {
    let body: SettingsBody = read_json(req).await?;
    let works = works(state)?;
    let next = WorkSettings {
        auto_accept_cleanup: body.auto_accept_cleanup,
        auto_merge_when_done: body.auto_merge_when_done,
        autonomy: body.autonomy.unwrap_or(works.settings().autonomy),
        keeper: body.keeper.unwrap_or(works.settings().keeper),
        suggest_upgrades: body
            .suggest_upgrades
            .unwrap_or(works.settings().suggest_upgrades),
    };
    json_response(StatusCode::OK, &works.set_settings(next).await)
}

#[derive(Deserialize)]
struct AcceptBody {
    node: String,
}

pub async fn accept(
    state: &AppState,
    id: &str,
    req: Request<Incoming>,
) -> ApiResult<Response<Body>> {
    let body: AcceptBody = read_json(req).await?;
    let work = works(state)?.accept(id, body.node.trim()).await?;
    json_response(StatusCode::OK, &work)
}

#[derive(Deserialize)]
struct RetryBody {
    node: String,
}

pub async fn retry(
    state: &AppState,
    id: &str,
    req: Request<Incoming>,
) -> ApiResult<Response<Body>> {
    let body: RetryBody = read_json(req).await?;
    let work = works(state)?
        .retry(id, body.node.trim(), registry(state)?)
        .await?;
    json_response(StatusCode::OK, &work)
}

pub async fn freeze(
    state: &AppState,
    id: &str,
    req: Request<Incoming>,
) -> ApiResult<Response<Body>> {
    let body: RetryBody = read_json(req).await?;
    let work = works(state)?
        .freeze_by_hand(id, body.node.trim(), registry(state)?)
        .await?;
    json_response(StatusCode::OK, &work)
}

/// "Make it a work": a plain session becomes a one-node work.
pub async fn adopt(state: &AppState, session: &str) -> ApiResult<Response<Body>> {
    let work = works(state)?.adopt(session, registry(state)?).await?;
    json_response(StatusCode::CREATED, &work)
}

pub async fn drop_work(state: &AppState, id: &str) -> ApiResult<Response<Body>> {
    let work = works(state)?
        .drop_work(id, registry(state)?.as_ref())
        .await?;
    json_response(StatusCode::OK, &work)
}

#[derive(Deserialize)]
struct AddNodeBody {
    node: Node,
}

pub async fn add_node(
    state: &AppState,
    id: &str,
    req: Request<Incoming>,
) -> ApiResult<Response<Body>> {
    let body: AddNodeBody = read_json(req).await?;
    let work = works(state)?
        .add_node(id, body.node, registry(state)?)
        .await?;
    json_response(StatusCode::OK, &work)
}

pub async fn edit_node(
    state: &AppState,
    id: &str,
    node: &str,
    req: Request<Incoming>,
) -> ApiResult<Response<Body>> {
    let body: NodeEdit = read_json(req).await?;
    if body == NodeEdit::default() {
        return Err(ApiError::bad_request("Send at least one field to change."));
    }
    let work = works(state)?
        .edit_node(id, node, &body, registry(state)?)
        .await?;
    json_response(StatusCode::OK, &work)
}

/// Start a drafted work.
pub async fn start_draft(state: &AppState, id: &str) -> ApiResult<Response<Body>> {
    let work = works(state)?.start_draft(id, registry(state)?).await?;
    json_response(StatusCode::OK, &work)
}

#[derive(Deserialize)]
struct NodeIdBody {
    node: String,
}

pub async fn drop_node(
    state: &AppState,
    id: &str,
    req: Request<Incoming>,
) -> ApiResult<Response<Body>> {
    let body: NodeIdBody = read_json(req).await?;
    let work = works(state)?
        .drop_node(id, body.node.trim(), registry(state)?)
        .await?;
    json_response(StatusCode::OK, &work)
}

#[derive(Deserialize)]
struct DepsBody {
    node: String,
    #[serde(default)]
    depends_on: Vec<String>,
}

pub async fn set_node_deps(
    state: &AppState,
    id: &str,
    req: Request<Incoming>,
) -> ApiResult<Response<Body>> {
    let body: DepsBody = read_json(req).await?;
    let work = works(state)?
        .set_node_deps(id, body.node.trim(), body.depends_on, registry(state)?)
        .await?;
    json_response(StatusCode::OK, &work)
}

pub async fn delete(state: &AppState, id: &str) -> ApiResult<Response<Body>> {
    works(state)?.remove(id).await?;
    Ok(empty(StatusCode::NO_CONTENT))
}

#[derive(Deserialize)]
struct LessonsSuggestBody {
    agent: AgentId,
    #[serde(default)]
    model: Option<String>,
}

pub async fn lessons_suggest(
    state: &AppState,
    id: &str,
    req: Request<Incoming>,
) -> ApiResult<Response<Body>> {
    let body: LessonsSuggestBody = read_json(req).await?;
    let model = body.model.as_deref().filter(|m| !m.is_empty());
    let takeaways = works(state)?
        .suggest_lessons(id, body.agent, model, registry(state)?.as_ref())
        .await?;
    json_response(
        StatusCode::OK,
        &serde_json::json!({ "takeaways": takeaways }),
    )
}

#[derive(Deserialize)]
struct LessonsSaveBody {
    takeaways: Vec<Takeaway>,
}

pub async fn lessons_save(
    state: &AppState,
    id: &str,
    req: Request<Incoming>,
) -> ApiResult<Response<Body>> {
    let body: LessonsSaveBody = read_json(req).await?;
    let written = works(state)?
        .save_lessons(id, &body.takeaways, registry(state)?.as_ref())
        .await?;
    json_response(StatusCode::OK, &serde_json::json!({ "written": written }))
}

pub async fn lessons_dismiss(state: &AppState, id: &str) -> ApiResult<Response<Body>> {
    let work = works(state)?.dismiss_upgrades(id).await?;
    json_response(StatusCode::OK, &work)
}

pub async fn merge_preview(state: &AppState, id: &str) -> ApiResult<Response<Body>> {
    let preview = works(state)?
        .merge_preview(id, registry(state)?.as_ref())
        .await?;
    json_response(StatusCode::OK, &preview)
}

pub async fn merge(state: &AppState, id: &str) -> ApiResult<Response<Body>> {
    let result = works(state)?.merge(id, registry(state)?.as_ref()).await?;
    json_response(StatusCode::OK, &result)
}
