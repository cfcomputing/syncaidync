//! Work graphs: start, gate accept, drop.

mod common;

use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use common::{request, start_server, TestServer};
use serde_json::{json, Value};
use syncaidync::registry::Registry;
use syncaidync_core::AgentId;
use tokio::sync::Mutex;

static ENV_LOCK: Mutex<()> = Mutex::const_new(());

fn write_script(path: &Path, body: &str) {
    fs::write(path, body).unwrap();
    let mut perms = fs::metadata(path).unwrap().permissions();
    perms.set_mode(0o755);
    fs::set_permissions(path, perms).unwrap();
}

fn fake_claude(dir: &Path) -> PathBuf {
    let script = dir.join("fake-claude");
    write_script(
        &script,
        &format!(
            "#!/bin/sh\n\
             if [ \"${{1:-}}\" = \"-p\" ]; then cat > /dev/null; cat \"{dir}/oneshot.json\"; exit 0; fi\n\
             printf '%s\\n' \"$@\" > \"{dir}/args.txt\"\n\
             stty raw -echo 2>/dev/null\n\
             exec cat > \"{dir}/typed.txt\"\n",
            dir = dir.display()
        ),
    );
    script
}

struct Ctx {
    ts: TestServer,
}

impl Ctx {
    async fn new() -> Self {
        let ts = start_server().await;
        let dir = ts.home.join("fake");
        fs::create_dir_all(&dir).unwrap();
        let script = fake_claude(&dir);
        std::env::set_var("SYNCAIDYNC_BIN_CLAUDE", &script);
        fs::write(
            dir.join("oneshot.json"),
            json!({ "result": "{}" }).to_string(),
        )
        .unwrap();
        Self { ts }
    }

    fn reg(&self) -> Arc<Registry> {
        self.ts.server.state.registry.clone().unwrap()
    }

    /// One agent turn in a node's session: prompt submitted, then stopped. The goal's checks
    /// run after the stop.
    async fn turn(&self, session: &str) {
        for event in ["UserPromptSubmit", "Stop"] {
            self.reg()
                .apply_agent_payload(
                    session,
                    AgentId::Claude,
                    &json!({ "hook_event_name": event }),
                )
                .await
                .unwrap();
            tokio::time::sleep(Duration::from_millis(30)).await;
        }
    }

    async fn workspace_of(&self, session: &str) -> PathBuf {
        PathBuf::from(self.reg().get(session).await.unwrap().workspace.path)
    }

    async fn work(&self, id: &str) -> Value {
        self.call("GET", &format!("/works/{id}"), None).await.1
    }

    async fn wait_work(&self, id: &str, what: &str, f: impl Fn(&Value) -> bool) -> Value {
        for _ in 0..240 {
            let w = self.work(id).await;
            if f(&w) {
                return w;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        let w = self.work(id).await;
        let mut goals = Vec::new();
        for n in w["nodes"].as_array().unwrap() {
            if let Some(sid) = n["session"].as_str() {
                let s = self.reg().get(sid).await.unwrap();
                goals.push(format!(
                    "{} state={:?} goal={}",
                    n["id"],
                    s.state,
                    serde_json::to_string(&s.goal).unwrap()
                ));
            }
        }
        panic!("timed out waiting for {what}: {w}\n{}", goals.join("\n"));
    }

    async fn start_work(&self, workspace: Value, nodes: Vec<Value>) -> Value {
        let (status, work) = self
            .call(
                "POST",
                "/works",
                Some(json!({
                    "title": "Two step task",
                    "prompt": "Create done.txt",
                    "autonomy": false,
                    "workspace": workspace,
                    "nodes": nodes,
                })),
            )
            .await;
        assert_eq!(status, 201, "{work}");
        work
    }

    async fn call(&self, method: &str, path: &str, body: Option<Value>) -> (u16, Value) {
        let bytes = body.map(|b| serde_json::to_vec(&b).unwrap());
        let auth = format!("Bearer {}", self.ts.key());
        let origin = format!("http://127.0.0.1:{}", self.ts.port());
        let (status, _, resp) = request(
            method,
            &format!("{}/api/v1{path}", self.ts.base()),
            &self.ts.host(),
            &[
                ("Authorization", auth.as_str()),
                ("Origin", origin.as_str()),
                ("Content-Type", "application/json"),
            ],
            bytes.as_deref(),
        )
        .await;
        let v = if resp.is_empty() {
            Value::Null
        } else {
            serde_json::from_slice(&resp).unwrap_or(Value::Null)
        };
        (status, v)
    }
}

fn one_node() -> Value {
    node_with("n1", &[])
}

fn node_with(id: &str, deps: &[&str]) -> Value {
    json!({
        "id": id,
        "title": "Make done.txt",
        "kind": "fix",
        "brief": "Create done.txt",
        "depends_on": deps,
        "fit": { "agent": "claude", "model": null },
        "goal": {
            "text": "done.txt exists",
            "criteria": [{ "id": "k1", "text": "done.txt exists" }],
            "checks": [{
                "id": "c1",
                "criterion": "k1",
                "title": "File exists",
                "kind": "command",
                "stage": "quick",
                "command": "test -f done.txt",
                "guards": [],
                "timeout_s": 30,
                "why": "proves the file"
            }],
            "limits": { "rounds": 3, "cost_usd": null, "minutes": null },
            "baseline_on": false,
            "reviewer": { "on": false, "agent": null, "model": null }
        },
        "session": null,
        "status": "waiting",
        "frozen": null,
        "gate": null
    })
}

#[tokio::test]
async fn start_list_drop_work() {
    let _lock = ENV_LOCK.lock().await;
    let ctx = Ctx::new().await;

    let (status, work) = ctx
        .call(
            "POST",
            "/works",
            Some(json!({
                "title": "Scratch task",
                "prompt": "Create done.txt",
                "autonomy": true,
                "workspace": { "kind": "scratch" },
                "nodes": [one_node()]
            })),
        )
        .await;
    assert_eq!(status, 201, "{work}");
    assert_eq!(work["status"], "running");
    assert_eq!(work["nodes"][0]["status"], "working");
    assert!(work["nodes"][0]["session"].as_str().is_some());
    let id = work["id"].as_str().unwrap().to_string();

    let (status, list) = ctx.call("GET", "/works", None).await;
    assert_eq!(status, 200);
    assert_eq!(list["works"].as_array().unwrap().len(), 1);

    let (status, dropped) = ctx.call("POST", &format!("/works/{id}/drop"), None).await;
    assert_eq!(status, 200, "{dropped}");
    assert_eq!(dropped["status"], "dropped");

    let (status, _) = ctx.call("DELETE", &format!("/works/{id}"), None).await;
    assert_eq!(status, 204);

    let (status, list) = ctx.call("GET", "/works", None).await;
    assert_eq!(status, 200);
    assert!(list["works"].as_array().unwrap().is_empty());
}

fn node_session(work: &Value, id: &str) -> String {
    work["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|n| n["id"] == id)
        .and_then(|n| n["session"].as_str())
        .unwrap_or_else(|| panic!("node {id} has no session: {work}"))
        .to_string()
}

fn node_status(work: &Value, id: &str) -> String {
    work["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|n| n["id"] == id)
        .map(|n| n["status"].as_str().unwrap_or("").to_string())
        .unwrap_or_default()
}

#[tokio::test]
async fn two_parallel_nodes_both_freeze_and_unknown_paths_wait_at_a_gate() {
    let _lock = ENV_LOCK.lock().await;
    let ctx = Ctx::new().await;
    let work = ctx
        .start_work(
            json!({ "kind": "scratch" }),
            vec![node_with("n1", &[]), node_with("n2", &[])],
        )
        .await;
    let id = work["id"].as_str().unwrap().to_string();
    let s1 = node_session(&work, "n1");
    let s2 = node_session(&work, "n2");
    fs::write(ctx.workspace_of(&s1).await.join("done.txt"), "ok").unwrap();
    fs::write(ctx.workspace_of(&s2).await.join("done.txt"), "ok").unwrap();

    // Both goals are met at the same moment: neither freeze may be lost.
    tokio::join!(ctx.turn(&s1), ctx.turn(&s2));
    let w = ctx
        .wait_work(&id, "both frozen", |w| {
            node_status(w, "n1") == "frozen" && node_status(w, "n2") == "frozen"
        })
        .await;

    // Scratch folders have no git, so the changed paths are unknown: a person looks first.
    assert_eq!(w["status"], "gated", "{w}");
    assert_eq!(w["gates"].as_array().unwrap().len(), 2, "{w}");
    assert!(w["gates"]
        .as_array()
        .unwrap()
        .iter()
        .all(|g| g["class"] == "cleanup"));

    for node in ["n1", "n2"] {
        let (status, w) = ctx
            .call(
                "POST",
                &format!("/works/{id}/accept"),
                Some(json!({ "node": node })),
            )
            .await;
        assert_eq!(status, 200, "{w}");
    }
    assert_eq!(ctx.work(&id).await["status"], "done");
}

#[tokio::test]
async fn a_dependent_node_waits_then_starts_when_its_dependency_freezes() {
    let _lock = ENV_LOCK.lock().await;
    let ctx = Ctx::new().await;
    let work = ctx
        .start_work(
            json!({ "kind": "scratch" }),
            vec![node_with("n1", &[]), node_with("n2", &["n1"])],
        )
        .await;
    let id = work["id"].as_str().unwrap().to_string();
    assert_eq!(node_status(&work, "n2"), "waiting");
    assert!(work["nodes"][1]["session"].is_null());

    let s1 = node_session(&work, "n1");
    fs::write(ctx.workspace_of(&s1).await.join("done.txt"), "ok").unwrap();
    ctx.turn(&s1).await;
    let w = ctx
        .wait_work(&id, "n2 working", |w| node_status(w, "n2") == "working")
        .await;
    assert_eq!(node_status(&w, "n1"), "frozen");
    let s2 = node_session(&w, "n2");
    assert_ne!(s1, s2);
    let session = ctx.reg().get(&s2).await.unwrap();
    assert_eq!(session.work.as_deref(), Some(id.as_str()));
    assert_eq!(session.node.as_deref(), Some("n2"));
}

fn git(dir: &Path, args: &[&str]) {
    let out = std::process::Command::new("git")
        .args(args)
        .current_dir(dir)
        .output()
        .unwrap();
    assert!(out.status.success(), "git {args:?}: {out:?}");
}

#[tokio::test]
async fn a_no_undo_change_keeps_the_work_gated_until_accepted() {
    let _lock = ENV_LOCK.lock().await;
    let ctx = Ctx::new().await;
    let repo = ctx.ts.home.join("repo");
    init_repo(&repo);

    let work = ctx
        .start_work(
            json!({ "kind": "worktree", "repo": repo.to_string_lossy(), "base": "main" }),
            vec![node_with("n1", &[])],
        )
        .await;
    let id = work["id"].as_str().unwrap().to_string();
    let s1 = node_session(&work, "n1");
    let session = ctx.reg().get(&s1).await.unwrap();
    let branch = session.workspace.branch.clone().unwrap();
    assert!(branch.starts_with("dync/two-step-task-"), "{branch}");
    assert!(branch.ends_with("/n1"), "{branch}");

    let root = ctx.workspace_of(&s1).await;
    fs::create_dir_all(root.join("migrations")).unwrap();
    fs::write(root.join("migrations/001.sql"), "drop table x;\n").unwrap();
    fs::write(root.join("done.txt"), "ok").unwrap();
    ctx.turn(&s1).await;

    let w = ctx
        .wait_work(&id, "frozen", |w| node_status(w, "n1") == "frozen")
        .await;
    assert_eq!(w["status"], "gated", "{w}");
    assert_eq!(w["gates"][0]["class"], "no_undo", "{w}");
    assert!(w["gates"][0]["paths"]
        .as_array()
        .unwrap()
        .iter()
        .any(|p| p == "migrations/001.sql"));

    let (status, w) = ctx
        .call(
            "POST",
            &format!("/works/{id}/accept"),
            Some(json!({ "node": "n1" })),
        )
        .await;
    assert_eq!(status, 200, "{w}");
    assert_eq!(w["status"], "done");
}

fn init_repo(repo: &Path) {
    fs::create_dir_all(repo).unwrap();
    git(repo, &["init", "-q", "-b", "main"]);
    git(repo, &["config", "user.email", "t@example.invalid"]);
    git(repo, &["config", "user.name", "T"]);
    git(repo, &["config", "commit.gpgsign", "false"]);
    fs::write(repo.join("README.md"), "hi\n").unwrap();
    git(repo, &["add", "."]);
    git(repo, &["commit", "-q", "-m", "init"]);
}

#[tokio::test]
async fn auto_accept_clears_cleanup_gates_on_the_server_without_a_tab() {
    let _lock = ENV_LOCK.lock().await;
    let ctx = Ctx::new().await;
    let (status, s) = ctx.call("GET", "/works/settings", None).await;
    assert_eq!(status, 200, "{s}");
    assert_eq!(s["auto_accept_cleanup"], false);

    let work = ctx
        .start_work(json!({ "kind": "scratch" }), vec![node_with("n1", &[])])
        .await;
    let id = work["id"].as_str().unwrap().to_string();
    let s1 = node_session(&work, "n1");
    fs::write(ctx.workspace_of(&s1).await.join("done.txt"), "ok").unwrap();
    ctx.turn(&s1).await;
    ctx.wait_work(&id, "gated", |w| w["status"] == "gated")
        .await;

    // Turning the setting on clears the gate that is already waiting.
    let (status, s) = ctx
        .call(
            "PUT",
            "/works/settings",
            Some(json!({ "auto_accept_cleanup": true, "auto_merge_when_done": false })),
        )
        .await;
    assert_eq!(status, 200, "{s}");
    assert_eq!(ctx.work(&id).await["status"], "done");

    let (status, _) = ctx
        .call(
            "PUT",
            "/works/settings",
            Some(json!({ "auto_accept_cleanup": "yes" })),
        )
        .await;
    assert_eq!(status, 400);
}

#[tokio::test]
async fn auto_merge_merges_a_finished_worktree_work_into_its_base() {
    let _lock = ENV_LOCK.lock().await;
    let ctx = Ctx::new().await;
    let repo = ctx.ts.home.join("repo");
    init_repo(&repo);
    let (status, _) = ctx
        .call(
            "PUT",
            "/works/settings",
            Some(json!({ "auto_accept_cleanup": false, "auto_merge_when_done": true })),
        )
        .await;
    assert_eq!(status, 200);

    let work = ctx
        .start_work(
            json!({ "kind": "worktree", "repo": repo.to_string_lossy(), "base": "main" }),
            vec![node_with("n1", &[])],
        )
        .await;
    let id = work["id"].as_str().unwrap().to_string();
    let s1 = node_session(&work, "n1");
    let root = ctx.workspace_of(&s1).await;
    fs::write(root.join("done.txt"), "ok").unwrap();
    git(&root, &["add", "done.txt"]);
    git(&root, &["commit", "-q", "-m", "add done.txt"]);
    ctx.turn(&s1).await;

    let w = ctx
        .wait_work(&id, "merged", |w| !w["merged_at"].is_null())
        .await;
    assert_eq!(w["status"], "done", "{w}");
    assert!(repo.join("done.txt").exists());
}

#[tokio::test]
async fn resuming_a_failed_nodes_session_puts_it_back_to_working() {
    let _lock = ENV_LOCK.lock().await;
    let ctx = Ctx::new().await;
    let work = ctx
        .start_work(json!({ "kind": "scratch" }), vec![node_with("n1", &[])])
        .await;
    let id = work["id"].as_str().unwrap().to_string();
    let s1 = node_session(&work, "n1");

    let (status, body) = ctx
        .call("POST", &format!("/sessions/{s1}/stop"), None)
        .await;
    assert_eq!(status, 200, "{body}");
    ctx.wait_work(&id, "failed", |w| node_status(w, "n1") == "failed")
        .await;

    let (status, body) = ctx
        .call("POST", &format!("/sessions/{s1}/resume"), None)
        .await;
    assert_eq!(status, 200, "{body}");
    let w = ctx
        .wait_work(&id, "working", |w| node_status(w, "n1") == "working")
        .await;
    assert_eq!(w["status"], "running", "{w}");
}
