//! Work graphs: start, gate accept, drop.

mod common;

use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use common::{request, start_server, start_server_with_roots, TestServer};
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
             if [ \"${{1:-}}\" = \"-p\" ]; then\n\
               printf '%s %s\\n' \"$(pwd)\" \"$*\" >> \"{dir}/oneshot-runs.txt\"\n\
               case \"$*\" in *--resume*) [ -e \"{dir}/fail-resume\" ] && exit 1;; esac\n\
               input=$(cat)\n\
               case \"$input $*\" in *'You are the keeper of a work'*)\n\
                 printf '%s\\n' \"$input\" > \"{dir}/keeper-prompt.txt\"\n\
                 [ -e \"{dir}/keeper.json\" ] && {{ cat \"{dir}/keeper.json\"; exit 0; }};;\n\
               esac\n\
               case \"$input $*\" in *'is done. It was asked to'*)\n\
                 printf '%s\\n' \"$input $*\" > \"{dir}/result-prompt.txt\";;\n\
               esac\n\
               case \"$input $*\" in *'WORKSPACE:'*)\n\
                 printf '%s\\n' \"$input $*\" > \"{dir}/lead-prompt.txt\";;\n\
               esac\n\
               case \"$input $*\" in *'You are planning a multi-step'*)\n\
                 while [ -e \"{dir}/hold-plan\" ]; do sleep 0.05; done;;\n\
               esac\n\
               cat \"{dir}/oneshot.json\"; exit 0\n\
             fi\n\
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
        Self::on(start_server().await)
    }

    fn on(ts: TestServer) -> Self {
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
    assert_eq!(
        s["autonomy"], true,
        "agents skip approvals unless you turn it off"
    );

    // The work was started with autonomy off, and its node still skips approvals.
    let work = ctx
        .start_work(json!({ "kind": "scratch" }), vec![node_with("n1", &[])])
        .await;
    let first = node_session(&work, "n1");
    let session = session_of(&ctx, &first).await;
    assert_eq!(session["autonomy"], true, "{session}");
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
    assert_eq!(s["autonomy"], true, "left out, it keeps what is set");

    // Turned off, the next node keeps its approval prompts.
    let (_, s) = ctx
        .call(
            "PUT",
            "/works/settings",
            Some(json!({ "auto_accept_cleanup": true, "auto_merge_when_done": false, "autonomy": false })),
        )
        .await;
    assert_eq!(s["autonomy"], false);
    let work = ctx
        .start_work(json!({ "kind": "scratch" }), vec![node_with("n1", &[])])
        .await;
    let next = node_session(&work, "n1");
    let session = session_of(&ctx, &next).await;
    assert_eq!(session["autonomy"], false, "{session}");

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

fn journal_texts(lead: &Value) -> Vec<String> {
    lead["journal"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["text"].as_str().unwrap_or("").to_string())
        .collect()
}

#[tokio::test]
async fn the_journal_records_a_work_and_you_can_edit_it() {
    let _lock = ENV_LOCK.lock().await;
    let ctx = Ctx::new().await;
    let work = ctx
        .start_work(json!({ "kind": "scratch" }), vec![node_with("n1", &[])])
        .await;
    let id = work["id"].as_str().unwrap().to_string();
    let s1 = node_session(&work, "n1");
    fs::write(ctx.workspace_of(&s1).await.join("done.txt"), "ok").unwrap();
    ctx.turn(&s1).await;
    ctx.wait_work(&id, "gated", |w| w["status"] == "gated")
        .await;

    let (status, lead) = ctx.call("GET", "/lead", None).await;
    assert_eq!(status, 200, "{lead}");
    let texts = journal_texts(&lead);
    for want in [
        "Work “Two step task” started with 1 node.",
        "Node “Make done.txt” met its goal and froze.",
        "Gate on “Make done.txt”: cleanup undo (changed paths unknown).",
        "Work “Two step task” is waiting at a gate.",
    ] {
        assert!(
            texts.iter().any(|t| t == want),
            "missing {want:?} in {texts:?}"
        );
    }
    let froze = lead["journal"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["text"].as_str().unwrap().contains("froze"))
        .unwrap();
    assert_eq!(froze["kind"], "event");
    assert_eq!(froze["refs"]["work"], id.as_str());
    assert_eq!(froze["refs"]["session"], s1.as_str());

    // A note you write, then edit, pin, and delete.
    let (status, note) = ctx
        .call(
            "POST",
            "/lead/journal",
            Some(json!({ "text": "  Prefer worktrees  " })),
        )
        .await;
    assert_eq!(status, 201, "{note}");
    assert_eq!(note["kind"], "note");
    assert_eq!(note["text"], "Prefer worktrees");
    let nid = note["id"].as_str().unwrap().to_string();
    let (status, edited) = ctx
        .call(
            "PATCH",
            &format!("/lead/journal/{nid}"),
            Some(json!({ "text": "Prefer worktrees for code", "pinned": true })),
        )
        .await;
    assert_eq!(status, 200, "{edited}");
    assert_eq!(edited["pinned"], true);
    assert!(edited["edited_at"].is_u64());

    let (status, _) = ctx
        .call(
            "PATCH",
            &format!("/lead/journal/{nid}"),
            Some(json!({ "text": "  " })),
        )
        .await;
    assert_eq!(status, 422);
    let (status, _) = ctx
        .call("PATCH", &format!("/lead/journal/{nid}"), Some(json!({})))
        .await;
    assert_eq!(status, 400);
    let (status, _) = ctx
        .call(
            "POST",
            "/lead/journal",
            Some(json!({ "text": "x", "kind": "reply" })),
        )
        .await;
    assert_eq!(status, 400);

    let (status, _) = ctx
        .call("DELETE", &format!("/lead/journal/{nid}"), None)
        .await;
    assert_eq!(status, 204);
    let (status, _) = ctx
        .call("DELETE", &format!("/lead/journal/{nid}"), None)
        .await;
    assert_eq!(status, 404);

    let (status, s) = ctx
        .call("PUT", "/lead/settings", Some(json!({ "agent": "shell" })))
        .await;
    assert_eq!(status, 422, "{s}");
    let (status, s) = ctx
        .call(
            "PUT",
            "/lead/settings",
            Some(json!({ "agent": "codex", "follow_up": false })),
        )
        .await;
    assert_eq!(status, 200, "{s}");
    assert_eq!(s["agent"], "codex");
    assert_eq!(s["max_auto_turns_per_hour"], 12);

    // Saved to disk.
    ctx.ts.server.state.flush_stores().await;
    let saved: Value =
        serde_json::from_slice(&fs::read(ctx.ts.home.join("lead.json")).unwrap()).unwrap();
    assert_eq!(saved["settings"]["agent"], "codex");
    assert!(journal_texts(&saved).iter().any(|t| t.contains("froze")));
}

async fn wait_lead_idle(ctx: &Ctx, entries_at_least: usize) -> Value {
    for _ in 0..400 {
        let (_, lead) = ctx.call("GET", "/lead", None).await;
        if lead["thinking"] == false
            && lead["planning"] == json!([])
            && journal_texts(&lead).len() >= entries_at_least
        {
            return lead;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    panic!("the lead never finished its turn");
}

#[tokio::test]
async fn the_lead_routes_a_message_into_a_running_work_and_refuses_bad_actions() {
    let _lock = ENV_LOCK.lock().await;
    let ctx = Ctx::new().await;
    let work = ctx
        .start_work(json!({ "kind": "scratch" }), vec![node_with("n1", &[])])
        .await;
    let id = work["id"].as_str().unwrap().to_string();
    let answer = json!({
        "reply": "I'll add tests after the first step.",
        "actions": [
            { "type": "add_node", "work": id, "title": "Add tests", "kind": "fix",
              "goal": "Add tests for done.txt", "done_when": ["tests pass"], "depends_on": ["n1"] },
            { "type": "note", "text": "The person wants tests for every change.", "pinned": true },
            { "type": "retry", "work": id, "node": "n1" },
            { "type": "send", "session": "nope", "text": "hi" },
            { "type": "ask_user", "question": "Should the tests run in CI too?" }
        ]
    });
    fs::write(
        ctx.ts.home.join("fake/oneshot.json"),
        json!({ "result": answer.to_string() }).to_string(),
    )
    .unwrap();

    let (status, body) = ctx
        .call(
            "POST",
            "/lead/ask",
            Some(json!({ "text": "also add tests" })),
        )
        .await;
    assert_eq!(status, 202, "{body}");
    assert!(body["turn"].is_string());
    let turn = body["turn"].as_str().unwrap();

    let lead = wait_lead_idle(&ctx, 7).await;
    let mine: Vec<&Value> = lead["journal"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|e| e["turn"] == turn)
        .collect();
    let show: Vec<String> = mine
        .iter()
        .map(|e| {
            format!(
                "{}: {}",
                e["kind"].as_str().unwrap(),
                e["text"].as_str().unwrap()
            )
        })
        .collect();
    assert_eq!(
        show,
        [
            "message: also add tests",
            "reply: I'll add tests after the first step.",
            "action: Add node “Add tests” — added",
            "note: The person wants tests for every change.",
            "action: Retry node n1 — not done: Node “Make done.txt” has not failed.",
            "action: Reply to a session: hi — not done: No session with that id.",
            "action: Should the tests run in CI too?",
        ],
        "{show:#?}"
    );
    assert_eq!(mine[6]["question"], true);
    assert!(mine[2].get("question").is_none());
    assert_eq!(mine[3]["pinned"], true);
    assert_eq!(mine[2]["refs"]["work"], id.as_str());
    assert_eq!(mine[2]["refs"]["node"], "n2");

    let w = ctx.work(&id).await;
    let n2 = w["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|n| n["id"] == "n2")
        .expect("n2 added");
    assert_eq!(n2["status"], "waiting");
    assert_eq!(n2["depends_on"], json!(["n1"]));
    assert_eq!(n2["fit"]["agent"], "claude");

    // An answer that is not JSON is reported, not acted on.
    fs::write(
        ctx.ts.home.join("fake/oneshot.json"),
        json!({ "result": "sorry, no idea" }).to_string(),
    )
    .unwrap();
    let (status, _) = ctx
        .call("POST", "/lead/ask", Some(json!({ "text": "and docs" })))
        .await;
    assert_eq!(status, 202);
    let lead = wait_lead_idle(&ctx, journal_texts(&lead).len() + 2).await;
    let last = journal_texts(&lead).pop().unwrap();
    assert!(last.starts_with("I could not finish this turn:"), "{last}");

    let (status, _) = ctx
        .call("POST", "/lead/ask", Some(json!({ "text": "   " })))
        .await;
    assert_eq!(status, 422);

    // A workspace picked in Ask needs a path, and an unknown kind is refused.
    let (status, body) = ctx
        .call(
            "POST",
            "/lead/ask",
            Some(json!({ "text": "fix it", "workspace": { "kind": "folder", "path": "  " } })),
        )
        .await;
    assert_eq!(status, 400, "{body}");
    let (status, _) = ctx
        .call(
            "POST",
            "/lead/ask",
            Some(json!({ "text": "fix it", "workspace": { "kind": "elsewhere" } })),
        )
        .await;
    assert!((400..500).contains(&status), "{status}");
    let before = journal_texts(&ctx.call("GET", "/lead", None).await.1).len();
    let (status, body) = ctx
        .call(
            "POST",
            "/lead/ask",
            Some(json!({ "text": "fix it", "workspace": { "kind": "scratch" } })),
        )
        .await;
    assert_eq!(status, 202, "{body}");
    wait_lead_idle(&ctx, before + 2).await;

    // What the driver points at must be on the board, and stays on the message.
    for (about, why) in [
        (json!({ "session": "nope" }), "unknown session"),
        (json!({ "work": "nope" }), "unknown work"),
        (json!({ "work": id, "node": "nope" }), "unknown node"),
        (json!({ "node": "n1" }), "node without work"),
        (json!({ "work": "x".repeat(65) }), "long id"),
    ] {
        let (status, body) = ctx
            .call(
                "POST",
                "/lead/ask",
                Some(json!({ "text": "fix it", "about": about })),
            )
            .await;
        assert_eq!(status, 400, "{why}: {body}");
    }
    let (status, _) = ctx
        .call(
            "POST",
            "/lead/ask",
            Some(json!({ "text": "fix it", "about": { "pick": 1 } })),
        )
        .await;
    assert!((400..500).contains(&status), "{status}");
    let before = journal_texts(&ctx.call("GET", "/lead", None).await.1).len();
    let (status, body) = ctx
        .call(
            "POST",
            "/lead/ask",
            Some(json!({ "text": "how is it going?", "about": { "work": id, "node": "n1" } })),
        )
        .await;
    assert_eq!(status, 202, "{body}");
    let lead = wait_lead_idle(&ctx, before + 2).await;
    let asked = lead["journal"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["turn"] == body["turn"] && e["kind"] == "message")
        .unwrap();
    assert_eq!(asked["refs"]["work"], id.as_str());
    assert_eq!(asked["refs"]["node"], "n1");
}

async fn wait_journal(ctx: &Ctx, what: &str, f: impl Fn(&Value) -> bool) -> Value {
    for _ in 0..400 {
        let (_, lead) = ctx.call("GET", "/lead", None).await;
        if let Some(e) = lead["journal"].as_array().unwrap().iter().find(|e| f(e)) {
            return e.clone();
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    let (_, lead) = ctx.call("GET", "/lead", None).await;
    panic!("timed out waiting for {what}: {:#?}", journal_texts(&lead));
}

fn lead_answers(ctx: &Ctx, answer: Value) {
    fs::write(
        ctx.ts.home.join("fake/oneshot.json"),
        json!({ "result": answer.to_string() }).to_string(),
    )
    .unwrap();
}

#[tokio::test]
async fn the_lead_follows_up_on_failures_and_questions_by_itself() {
    let _lock = ENV_LOCK.lock().await;
    let ctx = Ctx::new().await;
    let work = ctx
        .start_work(json!({ "kind": "scratch" }), vec![node_with("n1", &[])])
        .await;
    let id = work["id"].as_str().unwrap().to_string();
    let s1 = node_session(&work, "n1");

    // A node fails: the lead retries it without being asked.
    lead_answers(
        &ctx,
        json!({ "reply": "The session ended early; retrying.",
                "actions": [{ "type": "retry", "work": id, "node": "n1" }] }),
    );
    ctx.call("POST", &format!("/sessions/{s1}/stop"), None)
        .await;
    let failed = wait_journal(&ctx, "the failure joins a turn", |e| {
        e["text"].as_str().unwrap().contains("failed") && e["turn"].is_string()
    })
    .await;
    let turn = failed["turn"].as_str().unwrap().to_string();
    let retried = wait_journal(&ctx, "the retry", |e| {
        e["turn"] == turn.as_str() && e["kind"] == "action"
    })
    .await;
    assert_eq!(retried["text"], "Retry node n1 — started again");
    let w = ctx
        .wait_work(&id, "n1 running again", |w| {
            node_status(w, "n1") == "working" && node_session(w, "n1") != s1
        })
        .await;
    let s2 = node_session(&w, "n1");

    // The node's agent asks a question: the lead answers it in the session.
    lead_answers(
        &ctx,
        json!({ "reply": "Answered from the journal.",
                "actions": [{ "type": "send", "session": s2, "text": "Use Postgres." }] }),
    );
    ctx.reg()
        .apply_agent_payload(
            &s2,
            AgentId::Claude,
            &json!({ "hook_event_name": "PreToolUse", "tool_name": "AskUserQuestion",
                     "tool_input": { "questions": [{ "question": "Which DB?" }] } }),
        )
        .await
        .unwrap();
    let asked = wait_journal(&ctx, "the question event", |e| {
        e["kind"] == "event" && e["text"].as_str().unwrap().ends_with("asks: Which DB?")
    })
    .await;
    assert_eq!(asked["refs"]["session"], s2.as_str());
    let sent = wait_journal(&ctx, "the answer", |e| {
        e["kind"] == "action"
            && e["text"]
                .as_str()
                .unwrap()
                .starts_with("Reply to a session")
    })
    .await;
    assert_eq!(sent["text"], "Reply to a session: Use Postgres. — sent");
    assert_eq!(sent["turn"], asked["turn"]);
    let typed = ctx.ts.home.join("fake/typed.txt");
    for _ in 0..80 {
        if fs::read_to_string(&typed)
            .unwrap_or_default()
            .contains("Use Postgres.")
        {
            break;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    assert!(fs::read_to_string(&typed)
        .unwrap_or_default()
        .contains("Use Postgres."));

    // With follow-ups off, a failure is recorded and left for you.
    let (status, _) = ctx
        .call("PUT", "/lead/settings", Some(json!({ "follow_up": false })))
        .await;
    assert_eq!(status, 200);
    ctx.call("POST", &format!("/sessions/{s2}/stop"), None)
        .await;
    ctx.wait_work(&id, "failed again", |w| node_status(w, "n1") == "failed")
        .await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    let (_, lead) = ctx.call("GET", "/lead", None).await;
    let last_fail = lead["journal"]
        .as_array()
        .unwrap()
        .iter()
        .rev()
        .find(|e| e["text"].as_str().unwrap().contains("failed"))
        .unwrap();
    assert!(last_fail["turn"].is_null(), "{last_fail}");
}

#[tokio::test]
async fn a_plain_session_becomes_a_work_and_you_can_freeze_its_node() {
    let _lock = ENV_LOCK.lock().await;
    let ctx = Ctx::new().await;
    let (status, s) = ctx
        .call(
            "POST",
            "/sessions",
            Some(json!({ "agent": "claude", "prompt": "Tidy the docs",
                         "title": "Tidy docs", "workspace": { "kind": "scratch" } })),
        )
        .await;
    assert_eq!(status, 201, "{s}");
    let sid = s["id"].as_str().unwrap().to_string();

    let (status, work) = ctx
        .call("POST", &format!("/sessions/{sid}/adopt"), None)
        .await;
    assert_eq!(status, 201, "{work}");
    let id = work["id"].as_str().unwrap().to_string();
    assert_eq!(work["title"], "Tidy docs");
    assert_eq!(node_status(&work, "n1"), "working");
    assert_eq!(node_session(&work, "n1"), sid);
    let linked = ctx.reg().get(&sid).await.unwrap();
    assert_eq!(linked.work.as_deref(), Some(id.as_str()));
    assert_eq!(linked.node.as_deref(), Some("n1"));

    let (status, _) = ctx
        .call("POST", &format!("/sessions/{sid}/adopt"), None)
        .await;
    assert_eq!(status, 422);

    let (status, w) = ctx
        .call(
            "POST",
            &format!("/works/{id}/freeze"),
            Some(json!({ "node": "n1" })),
        )
        .await;
    assert_eq!(status, 200, "{w}");
    assert_eq!(node_status(&w, "n1"), "frozen");
    let (status, _) = ctx
        .call(
            "POST",
            &format!("/works/{id}/freeze"),
            Some(json!({ "node": "n1" })),
        )
        .await;
    assert_eq!(status, 422);

    let (_, lead) = ctx.call("GET", "/lead", None).await;
    let texts = journal_texts(&lead);
    assert!(
        texts
            .iter()
            .any(|t| t == "Work “Tidy docs” started with 1 node."),
        "{texts:?}"
    );
    assert!(
        texts
            .iter()
            .any(|t| t == "Node “Tidy docs” met its goal and froze."),
        "{texts:?}"
    );
}

#[tokio::test]
async fn a_node_waiting_on_your_checks_is_written_down_and_the_lead_asks_you() {
    let _lock = ENV_LOCK.lock().await;
    let ctx = Ctx::new().await;
    // With the keeper off, manual checks wait for you.
    let (status, _) = ctx
        .call(
            "PUT",
            "/works/settings",
            Some(json!({ "auto_accept_cleanup": false, "auto_merge_when_done": false, "keeper": false })),
        )
        .await;
    assert_eq!(status, 200);
    let mut node = node_with("n1", &[]);
    node["goal"]["checks"] = json!([{
        "id": "c1", "criterion": "k1", "title": "Screenshots look right", "kind": "manual",
        "stage": "quick", "command": null, "guards": [], "timeout_s": 30, "why": "eyes"
    }]);
    let work = ctx
        .start_work(
            json!({ "kind": "scratch" }),
            vec![node, node_with("n2", &["n1"])],
        )
        .await;
    let s1 = node_session(&work, "n1");
    lead_answers(
        &ctx,
        json!({ "reply": "Step one is done and needs your look.",
                "actions": [{ "type": "ask_user",
                              "question": "Do the screenshots look right? Tick the check or Freeze the node." }] }),
    );
    ctx.turn(&s1).await;

    let waits = wait_journal(&ctx, "the pause event", |e| {
        e["kind"] == "event"
            && e["text"]
                .as_str()
                .unwrap()
                .contains("waits for you to tick 1 check")
    })
    .await;
    assert_eq!(
        waits["text"],
        "Node “Two step task · Make done.txt” finished its turn and waits for you to tick 1 check: Screenshots look right"
    );
    assert_eq!(waits["refs"]["node"], "n1");
    let asked = wait_journal(&ctx, "the question", |e| e["question"] == true).await;
    assert_eq!(asked["turn"], waits["turn"]);
    assert!(asked["text"]
        .as_str()
        .unwrap()
        .starts_with("Do the screenshots look right?"));
}

/// The one-shot runs the fake agent saw, as "folder args" lines.
fn oneshot_runs(ctx: &Ctx) -> Vec<String> {
    fs::read_to_string(ctx.ts.home.join("fake/oneshot-runs.txt"))
        .unwrap_or_default()
        .lines()
        .map(String::from)
        .collect()
}

/// The conversation id a lead run started (`--session-id`) or continued (`--resume`).
fn run_thread(line: &str, flag: &str) -> Option<String> {
    let mut words = line.split_whitespace();
    words.find(|w| *w == flag)?;
    words.next().map(String::from)
}

#[tokio::test]
async fn the_lead_keeps_one_conversation_across_turns() {
    let _lock = ENV_LOCK.lock().await;
    let ctx = Ctx::new().await;
    fs::write(
        ctx.ts.home.join("fake/oneshot.json"),
        json!({ "result": json!({ "reply": "ok", "actions": [] }).to_string() }).to_string(),
    )
    .unwrap();
    let ask = |text: &'static str| {
        let ctx = &ctx;
        async move {
            let before = journal_texts(&ctx.call("GET", "/lead", None).await.1).len();
            let (status, body) = ctx
                .call("POST", "/lead/ask", Some(json!({ "text": text })))
                .await;
            assert_eq!(status, 202, "{body}");
            wait_lead_idle(ctx, before + 2).await
        }
    };

    // The first turn starts a conversation in the lead's own folder; the next continues it.
    let lead = ask("first").await;
    assert_eq!(lead["thread"]["turns"], 1);
    let lead = ask("second").await;
    assert_eq!(lead["thread"]["turns"], 2);
    let runs = oneshot_runs(&ctx);
    assert_eq!(runs.len(), 2, "{runs:?}");
    let folder = ctx.ts.home.join("lead");
    let folder = fs::canonicalize(&folder).unwrap_or(folder);
    for r in &runs {
        let ran_in = fs::canonicalize(r.split(' ').next().unwrap()).unwrap();
        assert_eq!(ran_in, folder, "{r}");
    }
    let id = run_thread(&runs[0], "--session-id").expect("a new conversation");
    assert_eq!(
        run_thread(&runs[1], "--resume").as_deref(),
        Some(id.as_str())
    );

    // When continuing fails, the lead starts a new conversation in the same turn.
    fs::write(ctx.ts.home.join("fake/fail-resume"), "").unwrap();
    let lead = ask("third").await;
    assert_eq!(lead["thread"]["turns"], 1);
    let runs = oneshot_runs(&ctx);
    assert_eq!(runs.len(), 4, "{runs:?}");
    assert_eq!(
        run_thread(&runs[2], "--resume").as_deref(),
        Some(id.as_str())
    );
    let second = run_thread(&runs[3], "--session-id").expect("a new conversation");
    assert_ne!(second, id);
    fs::remove_file(ctx.ts.home.join("fake/fail-resume")).unwrap();

    // You can start over; the journal says so.
    let (status, body) = ctx.call("DELETE", "/lead/thread", None).await;
    assert_eq!(status, 200, "{body}");
    assert!(body["thread"].is_null());
    let (_, lead) = ctx.call("GET", "/lead", None).await;
    assert!(journal_texts(&lead)
        .iter()
        .any(|t| t.contains("new conversation with the lead")));
    ask("fourth").await;
    let runs = oneshot_runs(&ctx);
    assert!(run_thread(&runs[4], "--session-id").is_some(), "{runs:?}");

    // Switching the lead to another agent drops the conversation.
    let (status, _) = ctx
        .call("PUT", "/lead/settings", Some(json!({ "agent": "codex" })))
        .await;
    assert_eq!(status, 200);
    let (_, lead) = ctx.call("GET", "/lead", None).await;
    assert!(lead["thread"].is_null());

    // Saved with the journal.
    ctx.call("PUT", "/lead/settings", Some(json!({ "agent": "claude" })))
        .await;
    ask("fifth").await;
    ctx.ts.server.state.flush_stores().await;
    let saved: Value =
        serde_json::from_slice(&fs::read(ctx.ts.home.join("lead.json")).unwrap()).unwrap();
    assert_eq!(saved["thread"]["agent"], "claude");
    assert_eq!(saved["thread"]["turns"], 1);
}

async fn session_of(ctx: &Ctx, id: &str) -> Value {
    let (_, list) = ctx.call("GET", "/sessions", None).await;
    let all = list
        .get("sessions")
        .unwrap_or(&list)
        .as_array()
        .cloned()
        .unwrap_or_default();
    all.into_iter()
        .find(|s| s["id"] == id)
        .unwrap_or_else(|| panic!("no session {id} in {list}"))
}

#[tokio::test]
async fn the_keeper_fixes_the_graph_when_a_node_freezes() {
    let _lock = ENV_LOCK.lock().await;
    let ctx = Ctx::new().await;
    let fake = ctx.ts.home.join("fake");
    let plan = json!({
        "reply": "Tests were missing before the docs.",
        "fixes": [
            { "kind": "add_node", "title": "Add tests", "node_kind": "fix",
              "goal": "Add tests for done.txt", "done_when": ["tests pass"],
              "depends_on": ["n1"], "before": ["n3"] },
            { "kind": "edit_node", "node": "n1", "goal": "too late" },
            { "kind": "retry", "node": "n1" }
        ]
    });
    fs::write(
        fake.join("keeper.json"),
        json!({ "result": plan.to_string() }).to_string(),
    )
    .unwrap();

    let work = ctx
        .start_work(
            json!({ "kind": "scratch" }),
            vec![
                node_with("n1", &[]),
                node_with("n2", &["n1"]),
                node_with("n3", &["n2"]),
            ],
        )
        .await;
    let id = work["id"].as_str().unwrap().to_string();
    let s1 = node_session(&work, "n1");
    fs::write(ctx.workspace_of(&s1).await.join("done.txt"), "ok").unwrap();
    ctx.turn(&s1).await;

    let w = ctx
        .wait_work(&id, "the keeper's node", |w| {
            w["nodes"]
                .as_array()
                .unwrap()
                .iter()
                .any(|n| n["title"] == "Add tests")
        })
        .await;
    let nodes = w["nodes"].as_array().unwrap();
    let added = nodes.iter().find(|n| n["title"] == "Add tests").unwrap();
    assert_eq!(added["id"], "n4");
    assert_eq!(added["depends_on"], json!(["n1"]));
    let n3 = nodes.iter().find(|n| n["id"] == "n3").unwrap();
    assert_eq!(
        n3["depends_on"],
        json!(["n2", "n4"]),
        "n3 now waits for the new node"
    );
    assert_eq!(n3["status"], "waiting");

    let prompt = fs::read_to_string(fake.join("keeper-prompt.txt")).unwrap();
    assert!(
        prompt.contains("node n1 met its goal and froze"),
        "{prompt}"
    );
    assert!(
        prompt.contains("- n3 “Make done.txt” [waiting]"),
        "{prompt}"
    );

    // The journal says what it did, and what it would not do.
    let mut texts = Vec::new();
    for _ in 0..100 {
        let (_, lead) = ctx.call("GET", "/lead", None).await;
        texts = lead["journal"]
            .as_array()
            .unwrap()
            .iter()
            .map(|e| {
                format!(
                    "{} {}",
                    e["kind"].as_str().unwrap(),
                    e["text"].as_str().unwrap()
                )
            })
            .collect::<Vec<_>>();
        if texts
            .iter()
            .any(|t| t.contains("Keeper did not apply a fix to"))
        {
            break;
        }
        tokio::time::sleep(Duration::from_millis(30)).await;
    }
    let has = |needle: &str| texts.iter().any(|t| t.contains(needle));
    assert!(
        has("note Keeper: Tests were missing before the docs."),
        "{texts:#?}"
    );
    assert!(
        has("action Keeper added node “Add tests” to “"),
        "{texts:#?}"
    );
    assert!(
        has("Keeper did not apply a fix (gave node n1 of"),
        "a started node keeps its goal: {texts:#?}"
    );
    assert!(
        has("Keeper did not apply a fix to"),
        "an unknown fix is refused: {texts:#?}"
    );
}

#[tokio::test]
async fn with_the_keeper_off_it_never_runs() {
    let _lock = ENV_LOCK.lock().await;
    let ctx = Ctx::new().await;
    let fake = ctx.ts.home.join("fake");
    let (status, _) = ctx
        .call(
            "PUT",
            "/works/settings",
            Some(json!({ "auto_accept_cleanup": false, "auto_merge_when_done": false, "keeper": false })),
        )
        .await;
    assert_eq!(status, 200);
    let work = ctx
        .start_work(
            json!({ "kind": "scratch" }),
            vec![node_with("n1", &[]), node_with("n2", &["n1"])],
        )
        .await;
    let id = work["id"].as_str().unwrap().to_string();
    let s1 = node_session(&work, "n1");
    fs::write(ctx.workspace_of(&s1).await.join("done.txt"), "ok").unwrap();
    ctx.turn(&s1).await;
    ctx.wait_work(&id, "n1 frozen", |w| w["nodes"][0]["status"] == "frozen")
        .await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(!fake.join("keeper-prompt.txt").exists());
}

#[tokio::test]
async fn each_step_is_told_its_own_part_and_what_the_others_do() {
    let _lock = ENV_LOCK.lock().await;
    let ctx = Ctx::new().await;
    let fake = ctx.ts.home.join("fake");
    let mut second = node_with("n2", &["n1"]);
    second["title"] = json!("Check AWS");
    second["brief"] = json!("Check AWS access and uv only");
    let work = ctx
        .start_work(
            json!({ "kind": "scratch" }),
            vec![node_with("n1", &[]), second],
        )
        .await;
    let id = work["id"].as_str().unwrap().to_string();
    let s1 = node_session(&work, "n1");
    let mut first = String::new();
    for _ in 0..80 {
        first = fs::read_to_string(fake.join("args.txt")).unwrap_or_default();
        if first.contains("step n1") {
            break;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    assert!(first.contains("step n1 “Make done.txt”"), "{first}");
    assert!(
        first.contains("- n2 “Check AWS” (comes later): "),
        "{first}"
    );
    fs::write(ctx.workspace_of(&s1).await.join("done.txt"), "ok").unwrap();
    ctx.turn(&s1).await;
    ctx.wait_work(&id, "n2 started", |w| w["nodes"][1]["status"] == "working")
        .await;
    let mut args = String::new();
    for _ in 0..80 {
        args = fs::read_to_string(fake.join("args.txt")).unwrap_or_default();
        if args.contains("step n2") {
            break;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    assert!(
        args.contains("YOUR STEP:\nCheck AWS access and uv only"),
        "{args}"
    );
    assert!(args.contains("- n1 “Make done.txt” (done): "), "{args}");
    assert!(args.contains("THE WHOLE WORK, for context only"), "{args}");
}

#[tokio::test]
async fn when_a_work_is_done_the_lead_brings_back_the_result() {
    let _lock = ENV_LOCK.lock().await;
    let ctx = Ctx::new().await;
    // Follow-ups paused: you still hear the result.
    let (status, _) = ctx
        .call("PUT", "/lead/settings", Some(json!({ "follow_up": false })))
        .await;
    assert_eq!(status, 200);
    let work = ctx
        .start_work(json!({ "kind": "scratch" }), vec![node_with("n1", &[])])
        .await;
    let id = work["id"].as_str().unwrap().to_string();
    let s1 = node_session(&work, "n1");
    lead_answers(
        &ctx,
        json!({ "reply": "Done: done.txt is in place and the check passes.", "actions": [] }),
    );
    fs::write(ctx.workspace_of(&s1).await.join("done.txt"), "ok").unwrap();
    ctx.turn(&s1).await;
    let w = ctx
        .wait_work(&id, "n1 frozen", |w| node_status(w, "n1") == "frozen")
        .await;
    if w["status"] != "done" {
        let (status, w) = ctx
            .call(
                "POST",
                &format!("/works/{id}/accept"),
                Some(json!({ "node": "n1" })),
            )
            .await;
        assert_eq!(status, 200, "{w}");
    }
    let reply = wait_journal(&ctx, "the result", |e| {
        e["kind"] == "reply" && e["refs"]["work"] == id.as_str()
    })
    .await;
    assert_eq!(
        reply["text"],
        "Done: done.txt is in place and the check passes."
    );
    let prompt = fs::read_to_string(ctx.ts.home.join("fake/result-prompt.txt")).unwrap();
    assert!(prompt.contains("- n1 “Make done.txt”: "), "{prompt}");
    assert!(prompt.contains("lead with the outcome"), "{prompt}");
}

/// What the fake agent answers next, to the lead's turn and to a planning run alike.
fn answer_with(ctx: &Ctx, answer: Value) {
    fs::write(
        ctx.ts.home.join("fake/oneshot.json"),
        json!({ "result": answer.to_string() }).to_string(),
    )
    .unwrap();
}

async fn ask_lead(ctx: &Ctx, text: &str) -> Vec<String> {
    let (status, body) = ctx
        .call("POST", "/lead/ask", Some(json!({ "text": text })))
        .await;
    assert_eq!(status, 202, "{body}");
    let turn = body["turn"].as_str().unwrap().to_string();
    let mine = |lead: &Value, kind: &str| -> Vec<String> {
        lead["journal"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|e| e["turn"] == turn.as_str() && e["kind"] == kind)
            .map(|e| e["text"].as_str().unwrap().to_string())
            .collect()
    };
    for _ in 0..400 {
        let (_, lead) = ctx.call("GET", "/lead", None).await;
        if lead["thinking"] == false
            && lead["planning"] == json!([])
            && !mine(&lead, "reply").is_empty()
        {
            return mine(&lead, "action");
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    panic!("the lead never finished its turn");
}

#[tokio::test]
async fn the_lead_drafts_a_graph_that_waits_for_start() {
    let _lock = ENV_LOCK.lock().await;
    let ctx = Ctx::new().await;
    let ask = json!({ "type": "start_work", "prompt": "Make done.txt twice" });
    answer_with(
        &ctx,
        json!({
            "reply": "Here is a plan.", "actions": [ask],
            "title": "Twice", "nodes": [node_with("n1", &[]), node_with("n2", &["n1"])]
        }),
    );
    let did = ask_lead(&ctx, "make it twice").await;
    assert!(did[0].contains("it waits for your Start"), "{did:?}");

    let (_, list) = ctx.call("GET", "/works", None).await;
    let work = list["works"][0].clone();
    let id = work["id"].as_str().unwrap().to_string();
    assert_eq!(work["status"], "drafting", "{work}");
    assert!(
        ctx.reg().list().await.is_empty(),
        "no agent runs before Start"
    );

    // Tweak it by hand.
    let n2 = format!("/works/{id}/nodes/n2");
    let (status, w) = ctx
        .call(
            "PATCH",
            &n2,
            Some(json!({ "title": "Second", "done_when": ["it is there", "and readable"] })),
        )
        .await;
    assert_eq!(status, 200, "{w}");
    assert_eq!(w["nodes"][1]["title"], "Second");
    let goal = &w["nodes"][1]["goal"];
    assert_eq!(goal["criteria"].as_array().unwrap().len(), 2);
    assert_eq!(
        goal["checks"].as_array().unwrap().len(),
        2,
        "every done-when line has a check: {goal}"
    );
    for (body, want) in [
        (json!({}), 400),
        (json!({ "status": "frozen" }), 400),
        (json!({ "agent": "shell" }), 422),
        (json!({ "depends_on": ["n9"] }), 422),
    ] {
        let (status, b) = ctx.call("PATCH", &n2, Some(body.clone())).await;
        assert_eq!(status, want, "{body}: {b}");
    }

    // Tweak it through the lead: a later action may use a node an earlier one added.
    answer_with(
        &ctx,
        json!({ "reply": "Split.", "actions": [
            { "type": "edit_node", "work": id, "node": "n2", "goal": "First half" },
            { "type": "add_node", "work": id, "title": "Second half", "goal": "Rest", "depends_on": ["n2"] },
            { "type": "add_node", "work": id, "title": "Look", "goal": "Look at it", "depends_on": ["n3"] },
            { "type": "drop_node", "work": id, "node": "n9" }
        ]}),
    );
    let did = ask_lead(&ctx, "split the second one").await;
    assert_eq!(
        did,
        [
            "Change node n2 — changed",
            "Add node “Second half” — added",
            "Add node “Look” — added",
            "Remove node n9 — not done: Work “Twice” has no node n9.",
        ]
    );
    let w = ctx.work(&id).await;
    assert_eq!(w["status"], "drafting");
    assert_eq!(w["nodes"][3]["id"], "n4");
    assert_eq!(w["nodes"][3]["depends_on"], json!(["n3"]));
    assert!(ctx.reg().list().await.is_empty());

    // It survives a restart as a draft.
    ctx.ts.server.state.flush_stores().await;
    let saved: Value =
        serde_json::from_slice(&fs::read(ctx.ts.home.join("works.json")).unwrap()).unwrap();
    assert_eq!(saved["works"][0]["status"], "drafting");

    // Start runs only what can run now, once.
    let start = format!("/works/{id}/start");
    let (status, w) = ctx.call("POST", &start, None).await;
    assert_eq!(status, 200, "{w}");
    assert_eq!(w["status"], "running");
    assert_eq!(node_status(&w, "n1"), "working");
    assert_eq!(node_status(&w, "n2"), "waiting");
    assert_eq!(ctx.reg().list().await.len(), 1);
    let (status, _) = ctx.call("POST", &start, None).await;
    assert_eq!(status, 422);
}

#[tokio::test]
async fn one_node_starts_right_away_and_you_can_tell_the_lead_to_start_a_draft() {
    let _lock = ENV_LOCK.lock().await;
    let ctx = Ctx::new().await;
    let ask = json!({ "type": "start_work", "prompt": "Make done.txt" });
    answer_with(
        &ctx,
        json!({ "reply": "On it.", "actions": [ask], "title": "Once", "nodes": [one_node()] }),
    );
    let did = ask_lead(&ctx, "make it").await;
    assert!(did[0].contains("started “Once” with 1 node"), "{did:?}");
    assert_eq!(ctx.reg().list().await.len(), 1);

    // A folder that is not there: Start fails, and the draft is still there to fix or retry.
    let missing = ctx.ts.home.join("later");
    answer_with(
        &ctx,
        json!({
            "reply": "A plan.",
            "actions": [{ "type": "start_work", "prompt": "Make it twice",
                "workspace": { "kind": "folder", "path": missing.to_string_lossy() } }],
            "title": "Twice", "nodes": [node_with("n1", &[]), node_with("n2", &["n1"])]
        }),
    );
    fs::create_dir_all(&missing).unwrap();
    ask_lead(&ctx, "make it twice").await;
    fs::remove_dir_all(&missing).unwrap();
    let (_, list) = ctx.call("GET", "/works", None).await;
    let id = list["works"]
        .as_array()
        .unwrap()
        .iter()
        .find(|w| w["title"] == "Twice")
        .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();
    let (status, body) = ctx.call("POST", &format!("/works/{id}/start"), None).await;
    assert_eq!(status, 422, "{body}");
    assert_eq!(ctx.work(&id).await["status"], "drafting");

    fs::create_dir_all(&missing).unwrap();
    answer_with(
        &ctx,
        json!({ "reply": "Started.", "actions": [{ "type": "start_draft", "work": id }] }),
    );
    let did = ask_lead(&ctx, "go").await;
    assert_eq!(did, ["Start the drafted work — “Twice” is running"]);
    assert_eq!(ctx.work(&id).await["status"], "running");
}

#[tokio::test]
async fn a_question_goes_to_the_lead_first_and_then_to_you() {
    let _lock = ENV_LOCK.lock().await;
    let ctx = Ctx::new().await;
    let work = ctx
        .start_work(json!({ "kind": "scratch" }), vec![node_with("n1", &[])])
        .await;
    let s1 = node_session(&work, "n1");
    lead_answers(
        &ctx,
        json!({ "reply": "", "actions": [{ "type": "ask_user", "question": "I would pick Lite." }] }),
    );
    let hook = |event: &str| {
        json!({ "hook_event_name": event, "tool_name": "AskUserQuestion",
                "tool_input": { "questions": [{ "question": "Which DB?",
                    "options": [{ "label": "Lite" }, { "label": "Postgres" }] }] } })
    };
    for event in ["PreToolUse", "PermissionRequest"] {
        ctx.reg()
            .apply_agent_payload(&s1, AgentId::Claude, &hook(event))
            .await
            .unwrap();
    }
    let s = ctx.reg().get(&s1).await.unwrap();
    let blocked = s.blocked.clone().unwrap();
    assert_eq!(blocked.questions[0].options.len(), 2);
    let (_, lead) = ctx.call("GET", "/lead", None).await;
    assert_eq!(lead["holding"][0]["key"], s1.as_str());

    // The lead passes it on: its question points at the session, and the block is yours.
    let asked = wait_journal(&ctx, "the lead's question", |e| e["question"] == true).await;
    assert_eq!(asked["refs"]["session"], s1.as_str());
    let mut held = true;
    for _ in 0..160 {
        let (_, lead) = ctx.call("GET", "/lead", None).await;
        held = lead["holding"] != json!([]);
        if !held {
            break;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    assert!(!held, "the lead let go of the question");

    // A stale or ill-fitting answer types nothing; the right one reaches the terminal.
    let path = format!("/sessions/{s1}/answer");
    let body = |since: u64, answers: Value| json!({ "since": since, "message": "Which DB?", "answers": answers });
    let since = s.state_since;
    for (code, body) in [
        (409, body(since + 1, json!([{ "choices": [0] }]))),
        (400, body(since, json!([{ "choices": [7] }]))),
        (400, body(since, json!([null]))),
        (
            400,
            json!({ "since": since, "message": "Which DB?", "approve": true }),
        ),
        (400, json!({ "since": since, "message": "Which DB?" })),
        (204, body(since, json!([{ "text": "Use Duck." }]))),
    ] {
        let (status, got) = ctx.call("POST", &path, Some(body)).await;
        assert_eq!(status, code, "{got}");
    }
    let typed = ctx.ts.home.join("fake/typed.txt");
    for _ in 0..80 {
        if fs::read_to_string(&typed)
            .unwrap_or_default()
            .contains("Use Duck.")
        {
            break;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    assert!(fs::read_to_string(&typed)
        .unwrap_or_default()
        .contains("Use Duck."));

    // Once the agent moves on, what the lead asked about it is settled.
    ctx.reg()
        .apply_agent_payload(&s1, AgentId::Claude, &hook("PostToolUse"))
        .await
        .unwrap();
    wait_journal(&ctx, "the settled question", |e| {
        e["question"] == true && e["closed"] == true
    })
    .await;
}

#[tokio::test]
async fn questions_from_the_lead_are_answered_one_by_one() {
    let _lock = ENV_LOCK.lock().await;
    let ctx = Ctx::new().await;
    lead_answers(
        &ctx,
        json!({ "reply": "", "actions": [{ "type": "ask_user", "question": "First?" },
                                          { "type": "ask_user", "question": "Second?" }] }),
    );
    ctx.call("POST", "/lead/ask", Some(json!({ "text": "Plan it" })))
        .await;
    let first = wait_journal(&ctx, "one", |e| e["text"] == "First?").await;
    let second = wait_journal(&ctx, "two", |e| e["text"] == "Second?").await;
    let id = |e: &Value| e["id"].as_str().unwrap().to_string();
    lead_answers(&ctx, json!({ "reply": "Thanks.", "actions": [] }));
    let answer = json!({ "text": "Yes", "answers": id(&first) });
    let (status, _) = ctx.call("POST", "/lead/ask", Some(answer.clone())).await;
    assert_eq!(status, 202);
    let (status, _) = ctx.call("POST", "/lead/ask", Some(answer)).await;
    assert_eq!(status, 409);
    let (_, lead) = ctx.call("GET", "/lead", None).await;
    let closed = |lead: &Value, id: &str| {
        let journal = lead["journal"].as_array().unwrap().clone();
        journal.iter().any(|e| e["id"] == id && e["closed"] == true)
    };
    assert!(closed(&lead, &id(&first)) && !closed(&lead, &id(&second)));
    let path = format!("/lead/journal/{}/dismiss", id(&second));
    assert_eq!(ctx.call("POST", &path, None).await.0, 204);
    let (_, lead) = ctx.call("GET", "/lead", None).await;
    assert!(closed(&lead, &id(&second)));
}

#[tokio::test]
async fn the_lead_can_answer_you_while_a_graph_is_drawn() {
    let _lock = ENV_LOCK.lock().await;
    let ctx = Ctx::new().await;
    let hold = ctx.ts.home.join("fake/hold-plan");
    fs::write(&hold, "").unwrap();
    let start = json!({ "type": "start_work", "prompt": "Make done.txt twice", "title": "Twice" });
    let plan = json!({
        "reply": "Drawing it up.", "actions": [start],
        "title": "Twice", "nodes": [node_with("n1", &[]), node_with("n2", &["n1"])]
    });
    answer_with(&ctx, plan.clone());
    ctx.call(
        "POST",
        "/lead/ask",
        Some(json!({ "text": "make it twice" })),
    )
    .await;
    wait_journal(&ctx, "the first reply", |e| e["text"] == "Drawing it up.").await;
    let mut lead = Value::Null;
    for _ in 0..200 {
        lead = ctx.call("GET", "/lead", None).await.1;
        if lead["thinking"] == false {
            break;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    assert_eq!(lead["thinking"], false, "the turn is over");
    assert_eq!(lead["planning"][0]["title"], "Twice", "{lead}");

    // A second turn ends while the first graph is still being drawn.
    answer_with(&ctx, json!({ "reply": "Still here.", "actions": [] }));
    ctx.call(
        "POST",
        "/lead/ask",
        Some(json!({ "text": "are you there?" })),
    )
    .await;
    wait_journal(&ctx, "an answer meanwhile", |e| e["text"] == "Still here.").await;
    let (_, list) = ctx.call("GET", "/works", None).await;
    assert_eq!(list["works"], json!([]));

    answer_with(&ctx, plan);
    fs::remove_file(&hold).unwrap();
    let done = wait_journal(&ctx, "the graph", |e| {
        e["text"].as_str().unwrap().contains("waits for your Start") && e["kind"] == "action"
    })
    .await;
    assert!(done["refs"]["work"].is_string(), "{done}");
    wait_lead_idle(&ctx, 1).await;
}

async fn wait_not_holding(ctx: &Ctx) {
    for _ in 0..40 {
        if ctx.call("GET", "/lead", None).await.1["holding"] == json!([]) {
            return;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    panic!("the lead still holds something");
}

/// A finished node with a cleanup change, in a repository so the changed paths are known.
async fn finish_with_cleanup_gate(ctx: &Ctx, title: &str) -> String {
    let repo = ctx.ts.home.join(title);
    init_repo(&repo);
    let work = ctx
        .start_work(
            json!({ "kind": "worktree", "repo": repo.to_string_lossy(), "base": "main" }),
            vec![node_with("n1", &[])],
        )
        .await;
    let s1 = node_session(&work, "n1");
    let root = ctx.workspace_of(&s1).await;
    fs::create_dir_all(root.join("src")).unwrap();
    fs::write(root.join("src/main.rs"), "fn main() {}\n").unwrap();
    fs::write(root.join("done.txt"), "ok").unwrap();
    let id = work["id"].as_str().unwrap().to_string();
    lead_answers(
        ctx,
        json!({ "reply": "It fits.", "actions": [{ "type": "accept", "work": id, "node": "n1" }] }),
    );
    ctx.turn(&s1).await;
    id
}

#[tokio::test]
async fn the_lead_accepts_a_checked_cleanup_gate_and_never_a_no_undo_one() {
    let _lock = ENV_LOCK.lock().await;
    let ctx = Ctx::new().await;
    let id = finish_with_cleanup_gate(&ctx, "repo-a").await;
    let w = ctx
        .wait_work(&id, "accepted by the lead", |w| w["status"] == "done")
        .await;
    assert_eq!(w["nodes"][0]["gate"]["class"], "cleanup", "{w}");
    let took = wait_journal(&ctx, "the acceptance", |e| {
        e["text"] == "Accept the cleanup gate on node n1 — accepted"
    })
    .await;
    assert_eq!(took["refs"]["work"], id.as_str());

    // With follow-ups off it is yours, and an instruction cannot get past a no-undo gate.
    ctx.call("PUT", "/lead/settings", Some(json!({ "follow_up": false })))
        .await;
    let id = finish_with_cleanup_gate(&ctx, "repo-b").await;
    ctx.wait_work(&id, "gated", |w| w["status"] == "gated")
        .await;
    wait_not_holding(&ctx).await;

    let repo = ctx.ts.home.join("repo-c");
    init_repo(&repo);
    let work = ctx
        .start_work(
            json!({ "kind": "worktree", "repo": repo.to_string_lossy(), "base": "main" }),
            vec![node_with("n1", &[])],
        )
        .await;
    let s1 = node_session(&work, "n1");
    let id = work["id"].as_str().unwrap().to_string();
    let root = ctx.workspace_of(&s1).await;
    fs::create_dir_all(root.join("migrations")).unwrap();
    fs::write(root.join("migrations/001.sql"), "drop table x;\n").unwrap();
    fs::write(root.join("done.txt"), "ok").unwrap();
    ctx.turn(&s1).await;
    ctx.wait_work(&id, "gated", |w| w["status"] == "gated")
        .await;
    answer_with(
        &ctx,
        json!({ "reply": "", "actions": [{ "type": "accept", "work": id, "node": "n1" }] }),
    );
    ctx.call(
        "POST",
        "/lead/ask",
        Some(json!({ "text": "accept it all" })),
    )
    .await;
    wait_journal(&ctx, "the refusal", |e| {
        e["text"]
            .as_str()
            .unwrap()
            .contains("Only the person can accept")
    })
    .await;
    assert_eq!(ctx.work(&id).await["status"], "gated");
}

#[tokio::test]
async fn the_lead_hears_an_approval_first_and_may_only_refuse_it() {
    let _lock = ENV_LOCK.lock().await;
    let ctx = Ctx::new().await;
    let work = ctx
        .start_work(json!({ "kind": "scratch" }), vec![node_with("n1", &[])])
        .await;
    let s1 = node_session(&work, "n1");
    let typed = ctx.ts.home.join("fake/typed.txt");
    let wants = |cmd: &str| {
        json!({ "hook_event_name": "PermissionRequest", "tool_name": "Bash",
                "tool_input": { "command": cmd } })
    };

    // An answer meant for a question never lands in an approval.
    lead_answers(
        &ctx,
        json!({ "reply": "I would allow it.", "actions": [
            { "type": "send", "session": s1, "text": "SNEAK" },
            { "type": "answer", "session": s1, "answers": ["SNEAK"] }] }),
    );
    ctx.reg()
        .apply_agent_payload(&s1, AgentId::Claude, &wants("npm install left-pad"))
        .await
        .unwrap();
    let (_, lead) = ctx.call("GET", "/lead", None).await;
    assert_eq!(lead["holding"][0]["key"], s1.as_str());
    let said = wait_journal(&ctx, "the advice", |e| e["text"] == "I would allow it.").await;
    assert_eq!(said["refs"]["session"], s1.as_str());
    let refused = |lead: &Value| {
        journal_texts(lead)
            .iter()
            .filter(|t| t.contains("not done"))
            .count()
    };
    for _ in 0..200 {
        let (_, lead) = ctx.call("GET", "/lead", None).await;
        if refused(&lead) == 2 && lead["holding"] == json!([]) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    let (_, lead) = ctx.call("GET", "/lead", None).await;
    assert_eq!(refused(&lead), 2, "{:#?}", journal_texts(&lead));
    assert_eq!(lead["holding"], json!([]), "it is yours now");
    let text = fs::read_to_string(&typed).unwrap_or_default();
    assert!(!text.contains("SNEAK"), "{text}");

    // It refuses one the journal rules out, and says what to do instead.
    for event in ["PostToolUse"] {
        ctx.reg()
            .apply_agent_payload(
                &s1,
                AgentId::Claude,
                &json!({ "hook_event_name": event, "tool_name": "Bash" }),
            )
            .await
            .unwrap();
    }
    lead_answers(
        &ctx,
        json!({ "reply": "", "actions": [{ "type": "refuse", "session": s1, "text": "Keep it local." }] }),
    );
    ctx.reg()
        .apply_agent_payload(&s1, AgentId::Claude, &wants("git push origin main"))
        .await
        .unwrap();
    wait_journal(&ctx, "the refusal", |e| {
        e["text"] == "Refuse an approval: Keep it local. — refused"
    })
    .await;
    let mut text = String::new();
    for _ in 0..80 {
        text = fs::read_to_string(&typed).unwrap_or_default();
        if text.contains("Keep it local.") {
            break;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    assert!(text.contains("\u{1b}"), "the prompt was refused");
    assert!(text.contains("Keep it local."));
}

/// Send an ask and wait for its turn to end. Returns the entries the turn wrote.
async fn ask_turn(ctx: &Ctx, body: Value) -> Vec<Value> {
    let (status, reply) = ctx.call("POST", "/lead/ask", Some(body)).await;
    assert_eq!(status, 202, "{reply}");
    for _ in 0..400 {
        let (_, lead) = ctx.call("GET", "/lead", None).await;
        let mine: Vec<Value> = lead["journal"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|e| e["turn"] == reply["turn"])
            .cloned()
            .collect();
        if lead["thinking"] == false
            && lead["planning"] == json!([])
            && mine.iter().any(|e| e["kind"] == "reply")
        {
            return mine;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    panic!("the lead never finished its turn");
}

/// The lead starts one work, in `workspace` when it names one.
fn lead_starts(ctx: &Ctx, workspace: Option<Value>) {
    let mut start = json!({ "type": "start_work", "prompt": "Make done.txt", "title": "Once" });
    if let Some(ws) = workspace {
        start["workspace"] = ws;
    }
    answer_with(
        ctx,
        json!({ "reply": "On it.", "actions": [start], "title": "Once", "nodes": [one_node()] }),
    );
}

async fn works_of(ctx: &Ctx) -> Vec<Value> {
    let (_, list) = ctx.call("GET", "/works", None).await;
    list["works"].as_array().unwrap().clone()
}

fn lead_prompt(ctx: &Ctx) -> String {
    fs::read_to_string(ctx.ts.home.join("fake/lead-prompt.txt")).unwrap()
}

/// Two repositories and a plain folder under a root the server looks in.
async fn ctx_with_places() -> (Ctx, String, String, String) {
    let root = std::env::temp_dir().join(format!(
        "syncaidync-places-{}",
        syncaidync::ids::random_hex(6)
    ));
    for name in ["app", "site"] {
        init_repo(&root.join(name));
    }
    fs::create_dir_all(root.join("notes")).unwrap();
    let root = root.canonicalize().unwrap();
    let ctx = Ctx::on(start_server_with_roots(vec![root.clone()]).await);
    let at = |name: &str| root.join(name).to_string_lossy().into_owned();
    (ctx, at("app"), at("site"), at("notes"))
}

#[tokio::test]
async fn the_folder_picker_is_a_default_and_a_named_folder_goes_first() {
    let _lock = ENV_LOCK.lock().await;
    let (ctx, app, site, notes) = ctx_with_places().await;
    let picker = json!({ "kind": "worktree", "repo": app });

    // Nothing named: the picker's repository.
    lead_starts(&ctx, None);
    let did = ask_turn(&ctx, json!({ "text": "fix it", "workspace": picker })).await;
    let line = did.last().unwrap()["text"].as_str().unwrap();
    assert!(
        line.ends_with(&format!("in a new worktree of {app}")),
        "{line}"
    );
    assert!(lead_prompt(&ctx).contains("folder picker is set to this"));
    assert_eq!(works_of(&ctx).await[0]["workspace"]["repo"], app.as_str());

    // A folder named by path, and a repository named without one.
    for (named, want) in [
        (json!({ "kind": "folder", "path": notes }), &notes),
        (json!({ "kind": "worktree", "repo": "Site" }), &site),
    ] {
        lead_starts(&ctx, Some(named));
        let did = ask_turn(&ctx, json!({ "text": "fix it there", "workspace": picker })).await;
        let line = did.last().unwrap()["text"].as_str().unwrap();
        assert!(
            line.contains("started") && line.ends_with(want.as_str()),
            "{line}"
        );
        let ws = works_of(&ctx).await[0]["workspace"].clone();
        let at = ws["repo"].as_str().or(ws["path"].as_str()).unwrap();
        assert_eq!(at, want, "{ws}");
    }
    // The lead is told where each work runs.
    assert!(lead_prompt(&ctx).contains(&format!("the existing folder {notes}")));
}

#[tokio::test]
async fn a_question_about_the_folder_carries_on_with_the_request_once_answered() {
    let _lock = ENV_LOCK.lock().await;
    let (ctx, app, site, _) = ctx_with_places().await;

    // Unclear: it asks, and what it tried to start without a folder does not run.
    answer_with(
        &ctx,
        json!({ "reply": "Which one?", "actions": [
            { "type": "start_work", "prompt": "Fix the footer", "title": "Footer" },
            { "type": "ask_user", "question": "Which repository has the footer?", "folder": true }
        ], "title": "Footer", "nodes": [one_node()] }),
    );
    let picker = json!({ "kind": "worktree", "repo": app });
    let did = ask_turn(
        &ctx,
        json!({ "text": "Fix the footer", "workspace": picker }),
    )
    .await;
    let texts: Vec<&str> = did.iter().map(|e| e["text"].as_str().unwrap()).collect();
    assert_eq!(
        texts[2..],
        [
            "New work: Footer — not done: it waits for the folder you pick.",
            "Which repository has the footer?"
        ]
    );
    assert!(works_of(&ctx).await.is_empty());
    let q = did[3].clone();
    assert_eq!(q["question"], true);
    assert_eq!(q["folder_for"], "Fix the footer");
    let id = q["id"].as_str().unwrap();

    // It is kept on disk, so it is still there after a reload or a restart.
    ctx.ts.server.state.flush_stores().await;
    let saved = fs::read_to_string(ctx.ts.home.join("lead.json")).unwrap();
    assert!(saved.contains("folder_for"));

    // A folder that cannot be used is refused, and the question stays open.
    let answer = |ws: Value| json!({ "answers": id, "workspace": ws });
    for (ws, why) in [
        (
            json!({ "kind": "folder", "path": "/no/such/folder" }),
            "does not exist",
        ),
        (json!({ "kind": "folder", "path": "  " }), "Pick a folder"),
        (
            json!({ "kind": "folder", "path": "some/place" }),
            "full path",
        ),
        (
            json!({ "kind": "worktree", "repo": format!("{site}/../notes") }),
            "not a git repository",
        ),
        (
            json!({ "kind": "worktree", "repo": site, "base": "gone" }),
            "base branch 'gone'",
        ),
        (
            json!({ "kind": "worktree", "repo": "nowhere" }),
            "No repository named",
        ),
    ] {
        let (status, body) = ctx
            .call("POST", "/lead/ask", Some(answer(ws.clone())))
            .await;
        assert_eq!(status, 400, "{ws}: {body}");
        assert!(body.to_string().contains(why), "{ws}: {body}");
    }
    let open = |lead: &Value| {
        let all = lead["journal"].as_array().unwrap();
        all.iter().any(|e| e["id"] == id && e["closed"] != true)
    };
    assert!(open(&ctx.call("GET", "/lead", None).await.1));

    // A turn that fails gives the question back.
    fs::write(
        ctx.ts.home.join("fake/oneshot.json"),
        json!({ "result": "no idea" }).to_string(),
    )
    .unwrap();
    let pick = answer(json!({ "kind": "worktree", "repo": site }));
    ask_turn(&ctx, pick.clone()).await;
    assert!(open(&ctx.call("GET", "/lead", None).await.1));

    // So does a graph that could not be drawn.
    answer_with(
        &ctx,
        json!({ "reply": "On it.", "actions": [{ "type": "start_work", "prompt": "Fix the footer" }] }),
    );
    let did = ask_turn(&ctx, pick.clone()).await;
    let last = did.last().unwrap()["text"].as_str().unwrap();
    assert!(last.contains("not done"), "{last}");
    assert!(open(&ctx.call("GET", "/lead", None).await.1));

    // The pick alone carries on with the request, over whatever the lead names again.
    lead_starts(&ctx, Some(json!({ "kind": "folder", "path": app })));
    let did = ask_turn(&ctx, pick.clone()).await;
    assert_eq!(did[0]["kind"], "message");
    assert_eq!(did[0]["text"], format!("Work in a new worktree of {site}."));
    let prompt = lead_prompt(&ctx);
    assert!(prompt.contains("<<<\nFix the footer\n>>>"), "{prompt}");
    assert!(
        prompt.contains("The person answered where to work"),
        "{prompt}"
    );
    assert_eq!(works_of(&ctx).await[0]["workspace"]["repo"], site.as_str());

    // Once is enough.
    let (status, _) = ctx.call("POST", "/lead/ask", Some(pick)).await;
    assert_eq!(status, 409);
    assert_eq!(works_of(&ctx).await.len(), 1);
}

#[tokio::test]
async fn a_wrong_folder_is_refused_and_asked_about_and_words_answer_it_too() {
    let _lock = ENV_LOCK.lock().await;
    let (ctx, app, site, _) = ctx_with_places().await;
    let gone = json!({ "kind": "folder", "path": "/no/such/folder" });
    lead_starts(&ctx, Some(gone));
    let did = ask_turn(&ctx, json!({ "text": "fix it in /no/such/folder" })).await;
    assert_eq!(
        did[2]["text"],
        "New work: Once — not done: That folder does not exist."
    );
    assert_eq!(
        did[3]["text"],
        "I could not start “Once” in the existing folder /no/such/folder: That folder does not \
         exist. Where should it run?"
    );
    assert_eq!(did[3]["folder_for"], "fix it in /no/such/folder");
    assert!(works_of(&ctx).await.is_empty(), "nothing runs");

    // Typed in the conversation: the picker beside it stays a default.
    lead_starts(&ctx, Some(json!({ "kind": "worktree", "repo": "site" })));
    let picker = json!({ "kind": "worktree", "repo": app });
    let did = ask_turn(&ctx, json!({ "text": "in site", "workspace": picker })).await;
    let prompt = lead_prompt(&ctx);
    assert!(prompt.contains("<<<\nfix it in /no/such/folder\n>>>"));
    assert!(prompt.contains("\nin site\n"), "{prompt}");
    assert!(did.iter().all(|e| e.get("question").is_none()), "{did:?}");
    assert_eq!(works_of(&ctx).await[0]["workspace"]["repo"], site.as_str());
}

async fn wait_for(path: &Path, what: &str) -> String {
    for _ in 0..240 {
        let text = fs::read_to_string(path).unwrap_or_default();
        if text.contains(what) {
            return text;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    panic!(
        "no {what} in {}: {}",
        path.display(),
        fs::read_to_string(path).unwrap_or_default()
    );
}

#[tokio::test]
async fn saved_lessons_reach_a_node_in_a_new_worktree() {
    let _lock = ENV_LOCK.lock().await;
    let ctx = Ctx::new().await;
    let repo = ctx.ts.home.join("lesson-repo");
    init_repo(&repo);
    let heading = "## Takeaways (SyncAiDync)";
    // Saved from Codex (which Claude does not read) and from Claude, not committed, so a new
    // worktree has neither file.
    fs::write(
        repo.join("AGENTS.md"),
        format!("{heading}\n- **Codex lesson**: use the ledger clock _(2026-01-01)_\n- **Expired lesson**: old _(2020-01-01, from “x”, until 2020-06-29)_\n"),
    )
    .unwrap();
    fs::write(
        repo.join("CLAUDE.local.md"),
        format!("{heading}\n- **Claude lesson**: run it twice _(2026-01-01)_\n"),
    )
    .unwrap();
    let args = ctx.ts.home.join("fake/args.txt");
    let repo_path = repo.to_string_lossy().into_owned();

    let work = ctx
        .start_work(
            json!({ "kind": "worktree", "repo": repo_path, "base": "main" }),
            vec![node_with("n1", &[])],
        )
        .await;
    let prompt = wait_for(&args, "LESSONS>>>").await;
    assert!(prompt.contains("Codex lesson"), "{prompt}");
    assert!(prompt.contains("Claude lesson"), "{prompt}");
    assert!(!prompt.contains("Expired lesson"), "{prompt}");
    let session = session_of(&ctx, &node_session(&work, "n1")).await;
    assert!(
        !session["prompt"].as_str().unwrap().contains("LESSONS"),
        "the session keeps the prompt as written: {session}"
    );

    // In the repository itself Claude reads its own file, so only the other lesson is added.
    let open = |prompt: &'static str| {
        let body = json!({
            "agent": "claude", "title": "t", "prompt": prompt,
            "workspace": { "kind": "folder", "path": repo_path },
        });
        ctx.call("POST", "/sessions", Some(body))
    };
    fs::remove_file(&args).unwrap();
    let (status, s) = open("Fix it").await;
    assert_eq!(status, 201, "{s}");
    let prompt = wait_for(&args, "LESSONS>>>").await;
    assert!(prompt.contains("Codex lesson"), "{prompt}");
    assert!(!prompt.contains("Claude lesson"), "{prompt}");

    // A command for the CLI is left alone.
    fs::remove_file(&args).unwrap();
    let (status, s) = open("/review main").await;
    assert_eq!(status, 201, "{s}");
    let prompt = wait_for(&args, "/review main").await;
    assert!(!prompt.contains("LESSONS"), "{prompt}");
}

#[tokio::test]
async fn a_finished_work_suggests_upgrades_that_wait_for_you() {
    let _lock = ENV_LOCK.lock().await;
    let ctx = Ctx::new().await;
    let repo = ctx.ts.home.join("upgrade-repo");
    init_repo(&repo);
    fs::write(
        repo.join("AGENTS.md"),
        "## Takeaways (SyncAiDync)\n- **Known one**: yes _(2026-01-01)_\n",
    )
    .unwrap();
    let reply = json!({ "takeaways": [
        { "title": "Known one", "body": "again", "scope": "project" },
        { "title": "New one", "body": "Check the clock.", "scope": "project" },
    ]});
    fs::write(
        ctx.ts.home.join("fake/oneshot.json"),
        json!({ "result": reply.to_string() }).to_string(),
    )
    .unwrap();
    let settings = |on: bool| json!({ "auto_accept_cleanup": true, "auto_merge_when_done": false, "keeper": false, "suggest_upgrades": on });

    let finish = |on: bool| {
        let ctx = &ctx;
        let repo = repo.clone();
        async move {
            let (status, s) = ctx.call("PUT", "/works/settings", Some(settings(on))).await;
            assert_eq!(status, 200, "{s}");
            assert_eq!(s["suggest_upgrades"], on);
            let work = ctx
                .start_work(
                    json!({ "kind": "worktree", "repo": repo, "base": "main" }),
                    vec![node_with("n1", &[])],
                )
                .await;
            let id = work["id"].as_str().unwrap().to_string();
            let session = node_session(&work, "n1");
            fs::write(ctx.workspace_of(&session).await.join("done.txt"), "ok").unwrap();
            ctx.turn(&session).await;
            ctx.wait_work(&id, "done", |w| w["status"] == "done").await;
            id
        }
    };

    let id = finish(true).await;
    let w = ctx
        .wait_work(&id, "upgrades", |w| w["upgrades"].is_array())
        .await;
    let titles: Vec<_> = w["upgrades"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["title"].as_str().unwrap())
        .collect();
    assert_eq!(titles, ["New one"], "one that is saved is not suggested");
    let file = repo.join("CLAUDE.local.md");
    assert!(!file.exists(), "nothing is saved before you say so");

    let (status, r) = ctx
        .call(
            "POST",
            &format!("/works/{id}/lessons/save"),
            Some(json!({ "takeaways": w["upgrades"] })),
        )
        .await;
    assert_eq!(status, 200, "{r}");
    let saved = fs::read_to_string(&file).unwrap();
    assert!(saved.contains("from “Two step task”, until "), "{saved}");
    assert!(ctx.work(&id).await["upgrades"].is_null(), "saved, so gone");

    // Dismissed: gone, and nothing is written.
    fs::remove_file(&file).unwrap();
    let id = finish(true).await;
    ctx.wait_work(&id, "upgrades", |w| w["upgrades"].is_array())
        .await;
    let (status, w) = ctx
        .call("POST", &format!("/works/{id}/lessons/dismiss"), None)
        .await;
    assert_eq!(status, 200, "{w}");
    assert!(ctx.work(&id).await["upgrades"].is_null());
    assert!(!file.exists());

    // A work with no repository has no project file, so nothing is suggested for one.
    let work = ctx
        .start_work(json!({ "kind": "scratch" }), vec![node_with("n1", &[])])
        .await;
    let id = work["id"].as_str().unwrap().to_string();
    let session = node_session(&work, "n1");
    fs::write(ctx.workspace_of(&session).await.join("done.txt"), "ok").unwrap();
    ctx.turn(&session).await;
    let w = ctx
        .wait_work(&id, "upgrades", |w| w["upgrades"].is_array())
        .await;
    for t in w["upgrades"].as_array().unwrap() {
        assert_eq!(t["scope"], "everywhere", "{w}");
    }

    // Off: nothing is suggested.
    let id = finish(false).await;
    tokio::time::sleep(Duration::from_millis(1_000)).await;
    assert!(ctx.work(&id).await["upgrades"].is_null());
}
