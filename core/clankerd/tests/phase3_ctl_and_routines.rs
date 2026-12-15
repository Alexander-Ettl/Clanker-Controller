//! End-to-end integration tests for Phase 3 background `clankerd` survival:
//! 1. Daemon-hosted `clanker-ctl` socket & atomic file-mailbox survival across UI
//!    client disconnect/reconnect (headless `routine.status`, `wt.status`,
//!    `wt.list`, `tree.summary`, `WORKER_FORBIDDEN_OPS` enforcement, and
//!    UI-coupled `preview.open` forwarding via `clanker/ctl.forward` on reconnect).
//! 2. Daemon-hosted `RoutineOrchestrator` detached multi-step routine survival:
//!    staging worktree -> isolated lane worktree -> mock CLI turn with
//!    `CLANKER_CTL_SOCKET`/`CLANKER_CTL_TOKEN`/`CLANKER_CTL_MAILBOX` injected ->
//!    path-scope allow/deny verification -> git merge -> shell gate -> `done`
//!    persisted to `<sessionDir>/routines/<runId>.json` with 0 UI clients attached!

mod common;

#[cfg(unix)]
mod unix_phase3 {
    use std::io::{BufRead, BufReader, Write};
    use std::os::unix::fs::PermissionsExt;
    use std::os::unix::net::UnixStream;
    use std::path::{Path, PathBuf};
    use std::process::Command;
    use std::thread;
    use std::time::Duration;

    use serde_json::{json, Value};

    use crate::common::{self, auth_frame, cmd, spawn_with, Spawn, TOKEN};

    fn rpc(id: &str, method: &str, params: Value) -> Value {
        json!({
            "v": 1,
            "kind": "req",
            "id": id,
            "method": method,
            "params": params,
        })
    }

    fn write_script(dir: &Path, name: &str, body: &str) -> PathBuf {
        let path = dir.join(name);
        std::fs::write(&path, body).unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
        path
    }

    fn git(cwd: &Path, args: &[&str]) {
        let mut c = Command::new("git");
        c.args(args)
            .current_dir(cwd)
            .env("GIT_AUTHOR_NAME", "Clanker Test")
            .env("GIT_AUTHOR_EMAIL", "test@clanker.local")
            .env("GIT_COMMITTER_NAME", "Clanker Test")
            .env("GIT_COMMITTER_EMAIL", "test@clanker.local");
        for (k, _) in std::env::vars() {
            if k == "GIT_CONFIG_COUNT"
                || k == "GIT_CONFIG_PARAMETERS"
                || k.starts_with("GIT_CONFIG_KEY_")
                || k.starts_with("GIT_CONFIG_VALUE_")
            {
                c.env_remove(&k);
            }
        }
        let out = c.output().expect("spawn git");
        assert!(
            out.status.success(),
            "git {:?} failed: stdout={} stderr={}",
            args,
            String::from_utf8_lossy(&out.stdout),
            String::from_utf8_lossy(&out.stderr),
        );
    }

    fn init_temp_repo(repo_dir: &Path) {
        std::fs::create_dir_all(repo_dir).unwrap();
        git(repo_dir, &["init"]);
        git(repo_dir, &["config", "user.name", "Clanker Test"]);
        git(repo_dir, &["config", "user.email", "test@clanker.local"]);
        std::fs::write(repo_dir.join("README.md"), "# temp repo\n").unwrap();
        git(repo_dir, &["add", "README.md"]);
        git(repo_dir, &["commit", "-m", "initial commit"]);
    }

    fn send_ctl_socket(socket_path: &str, payload: &Value) -> Value {
        let mut stream = UnixStream::connect(socket_path).expect("connect ctl socket");
        stream
            .set_read_timeout(Some(Duration::from_secs(10)))
            .unwrap();
        let mut line = serde_json::to_vec(payload).unwrap();
        line.push(b'\n');
        stream.write_all(&line).unwrap();
        stream.flush().unwrap();
        let mut resp = String::new();
        BufReader::new(stream)
            .read_line(&mut resp)
            .expect("read ctl socket reply");
        serde_json::from_str(&resp).expect("valid ctl json reply")
    }

    fn send_ctl_mailbox(mailbox_dir: &Path, req_id: &str, payload: &Value) -> Value {
        std::fs::create_dir_all(mailbox_dir).unwrap();
        let tmp = mailbox_dir.join(format!("req-{req_id}.json.tmp"));
        let req = mailbox_dir.join(format!("req-{req_id}.json"));
        let res = mailbox_dir.join(format!("res-{req_id}.json"));
        let mut bytes = serde_json::to_vec(payload).unwrap();
        bytes.push(b'\n');
        std::fs::write(&tmp, bytes).unwrap();
        std::fs::rename(&tmp, &req).unwrap();

        assert!(
            common::wait_until(Duration::from_secs(5), || res.exists()),
            "mailbox response {} never arrived",
            res.display()
        );
        let raw = std::fs::read_to_string(&res).unwrap();
        let _ = std::fs::remove_file(&res);
        serde_json::from_str(&raw).expect("valid mailbox json reply")
    }

    #[test]
    fn ctl_socket_and_mailbox_survive_disconnect_and_forward_ui_ops_on_reconnect() {
        let dir = common::temp_dir("clankerd-phase3-ctl");
        let repo = dir.join("repo");
        init_temp_repo(&repo);
        // Add an untracked file so wt.status & tree.summary report dirty == 1.
        std::fs::write(repo.join("notes.txt"), "dirty\n").unwrap();

        let mut daemon = spawn_with(Spawn {
            args: vec!["--shared".into(), "--idle-timeout-ms".into(), "0".into()],
            dir: Some(dir.clone()),
            ..Spawn::default()
        });

        let mut client1 = daemon.connect();
        let auth = client1.request(&auth_frame("auth-ctl", TOKEN));
        assert_eq!(auth["ok"], true, "{auth}");
        assert_eq!(auth["result"]["services"]["ctl"], 1);
        assert_eq!(auth["result"]["services"]["routineOrchestrator"], 1);

        let info0 = client1.request(&rpc("ctl-info-0", "clanker/ctl.info", json!({})));
        assert_eq!(info0["ok"], true, "{info0}");
        assert_eq!(info0["result"]["activeTokens"], 0);
        let socket_path = info0["result"]["socketPath"]
            .as_str()
            .expect("socketPath")
            .to_owned();
        assert!(Path::new(&socket_path).exists());

        // Issue a regular chat token and a worker token.
        let tok_res = client1.request(&rpc(
            "ctl-issue-1",
            "clanker/ctl.issue_token",
            json!({
                "chatId": "chat-ctl-1",
                "projectId": "proj-1",
                "repoRoot": repo.to_string_lossy(),
                "workspaceDir": repo.to_string_lossy(),
                "isWorker": false
            }),
        ));
        assert_eq!(tok_res["ok"], true, "{tok_res}");
        let token = tok_res["result"]["token"].as_str().unwrap().to_owned();
        let mailbox_dir = PathBuf::from(tok_res["result"]["mailboxDir"].as_str().unwrap());
        assert_eq!(tok_res["result"]["env"]["CLANKER_CTL_SOCKET"], socket_path);
        assert_eq!(tok_res["result"]["env"]["CLANKER_CTL_TOKEN"], token);
        assert_eq!(
            tok_res["result"]["env"]["CLANKER_CTL_MAILBOX"],
            mailbox_dir.to_string_lossy().as_ref()
        );

        let worker_res = client1.request(&rpc(
            "ctl-issue-w",
            "clanker/ctl.issue_token",
            json!({
                "chatId": "chat-worker-1",
                "projectId": "proj-1",
                "repoRoot": repo.to_string_lossy(),
                "workspaceDir": repo.to_string_lossy(),
                "isWorker": true
            }),
        ));
        assert_eq!(worker_res["ok"], true, "{worker_res}");
        let worker_token = worker_res["result"]["token"].as_str().unwrap().to_owned();

        // Disconnect ALL UI clients to simulate VS Code reload / window close!
        drop(client1);
        thread::sleep(Duration::from_millis(120));

        // 1. Headless socket ops succeed with 0 UI clients attached.
        let st_sock = send_ctl_socket(
            &socket_path,
            &json!({ "token": token, "op": "routine.status", "params": {} }),
        );
        assert_eq!(st_sock["ok"], true, "{st_sock}");
        assert_eq!(st_sock["result"]["active"], Value::Null);

        let wt_sock = send_ctl_socket(
            &socket_path,
            &json!({ "token": token, "op": "wt.status", "params": {} }),
        );
        assert_eq!(wt_sock["ok"], true, "{wt_sock}");
        assert_eq!(wt_sock["result"]["dirty"], 1);

        let tree_sock = send_ctl_socket(
            &socket_path,
            &json!({ "token": token, "op": "tree.summary", "params": {} }),
        );
        assert_eq!(tree_sock["ok"], true, "{tree_sock}");
        assert_eq!(tree_sock["result"]["dirtyCount"], 1);
        assert!(tree_sock["result"]["sha"].as_str().is_some());

        let wt_list_sock = send_ctl_socket(
            &socket_path,
            &json!({ "token": token, "op": "wt.list", "params": {} }),
        );
        assert_eq!(wt_list_sock["ok"], true, "{wt_list_sock}");
        assert_eq!(
            wt_list_sock["result"]["worktrees"]
                .as_array()
                .unwrap()
                .len(),
            1
        );

        // 2. Atomic file-mailbox ops ALSO succeed with 0 UI clients attached.
        let st_mb = send_ctl_mailbox(
            &mailbox_dir,
            "mb_status",
            &json!({ "token": token, "op": "routine.status", "params": {} }),
        );
        assert_eq!(st_mb["ok"], true, "{st_mb}");
        assert_eq!(st_mb["result"]["active"], Value::Null);

        let wt_mb = send_ctl_mailbox(
            &mailbox_dir,
            "mb_wt",
            &json!({ "token": token, "op": "wt.status", "params": {} }),
        );
        assert_eq!(wt_mb["ok"], true, "{wt_mb}");
        assert_eq!(wt_mb["result"]["dirty"], 1);

        let tree_mb = send_ctl_mailbox(
            &mailbox_dir,
            "mb_tree",
            &json!({ "token": token, "op": "tree.summary", "params": {} }),
        );
        assert_eq!(tree_mb["ok"], true, "{tree_mb}");
        assert_eq!(tree_mb["result"]["dirtyCount"], 1);

        // 3. Worker token rejects WORKER_FORBIDDEN_OPS (`routine.start`).
        let worker_blocked = send_ctl_socket(
            &socket_path,
            &json!({ "token": worker_token, "op": "routine.start", "params": {} }),
        );
        assert_eq!(worker_blocked["ok"], false, "{worker_blocked}");
        assert!(worker_blocked["error"]
            .as_str()
            .unwrap()
            .contains("not permitted from a routine worker lane"));

        // 4. UI-coupled op (`preview.open`) parks while 0 UI clients are attached and
        //    forwards via `clanker/ctl.forward` immediately when a UI client reconnects!
        let sock_for_thread = socket_path.clone();
        let tok_for_thread = token.clone();
        let forward_thread = thread::spawn(move || {
            send_ctl_socket(
                &sock_for_thread,
                &json!({
                    "token": tok_for_thread,
                    "op": "preview.open",
                    "params": { "url": "http://127.0.0.1:4173", "title": "Live Preview" }
                }),
            )
        });

        // Give the ctl request time to park inside Hub while 0 clients are attached.
        thread::sleep(Duration::from_millis(200));

        let mut client2 = daemon.authed();
        let fwd_req = loop {
            let frame = client2
                .recv()
                .expect("client2 must receive parked clanker/ctl.forward");
            if frame["kind"] == "req" && frame["method"] == "clanker/ctl.forward" {
                break frame;
            }
        };
        let fwd_id = fwd_req["id"].as_str().unwrap().to_owned();
        assert!(fwd_id.starts_with("clankerd-ctl:"), "{fwd_req}");
        assert_eq!(fwd_req["params"]["op"], "preview.open");
        assert_eq!(fwd_req["params"]["params"]["url"], "http://127.0.0.1:4173");
        assert_eq!(fwd_req["params"]["ctx"]["chatId"], "chat-ctl-1");

        // UI client answers the forwarded op.
        client2.send(&json!({
            "v": 1,
            "kind": "res",
            "id": fwd_id,
            "ok": true,
            "result": { "opened": true, "title": "Live Preview" }
        }));

        let preview_reply = forward_thread.join().expect("forward thread join");
        assert_eq!(preview_reply["ok"], true, "{preview_reply}");
        assert_eq!(preview_reply["result"]["opened"], true);

        // Revoke token and verify shutdown cleans up socket.
        let rev = client2.request(&rpc(
            "ctl-rev",
            "clanker/ctl.revoke_token",
            json!({ "token": token }),
        ));
        assert_eq!(rev["ok"], true, "{rev}");
        assert_eq!(rev["result"]["revoked"], true);

        let shut = client2.request(&cmd("shut-ctl", json!({ "type": "shutdown" })));
        assert_eq!(shut["ok"], true, "{shut}");
        daemon.expect_clean_exit(Duration::from_secs(15));
    }

    #[test]
    fn detached_multi_step_routine_runs_worktree_turn_merge_and_gate_with_zero_clients() {
        let dir = common::temp_dir("clankerd-phase3-routine");
        let repo = dir.join("repo");
        let session_dir = dir.join("sessions");
        let wt_dir = dir.join("worktrees");
        std::fs::create_dir_all(&session_dir).unwrap();
        std::fs::create_dir_all(&wt_dir).unwrap();
        init_temp_repo(&repo);

        let gate_file = dir.join("lane.gate");
        let env_marker = dir.join("lane-env.json");

        // Mock Claude CLI that waits for gate_file (so the test disconnects client1
        // before the turn finishes), verifies CLANKER_CTL_SOCKET + CLANKER_CTL_TOKEN
        // + CLANKER_CTL_MAILBOX are injected, records its env/cwd to env_marker,
        // creates `src/lane_work.txt` inside its isolated worktree, and completes!
        let fake_claude = write_script(
            &dir,
            "fake-claude-routine.sh",
            &format!(
                r#"#!/bin/sh
set -eu
cat >/dev/null || true

while [ ! -f '{gate}' ]; do
  sleep 0.03
done

mkdir -p src
printf 'created-by-detached-routine\n' > src/lane_work.txt

printf '{{"cwd":"%s","socket":"%s","token":"%s","mailbox":"%s"}}\n' \
  "$(pwd)" "${{CLANKER_CTL_SOCKET:-}}" "${{CLANKER_CTL_TOKEN:-}}" "${{CLANKER_CTL_MAILBOX:-}}" \
  > '{marker}'

printf '{{"type":"system","subtype":"init","session_id":"rtn-sess-1","model":"claude-sonnet-4-6"}}\n'
printf '{{"type":"assistant","message":{{"model":"claude-sonnet-4-6","content":[{{"type":"text","text":"Wrote src/lane_work.txt"}}]}}}}\n'
printf '{{"type":"result","subtype":"success","session_id":"rtn-sess-1","is_error":false,"result":"ok"}}\n'
"#,
                gate = gate_file.display(),
                marker = env_marker.display(),
            ),
        );

        let mut daemon = spawn_with(Spawn {
            args: vec!["--shared".into(), "--idle-timeout-ms".into(), "0".into()],
            dir: Some(dir.clone()),
            ..Spawn::default()
        });

        let mut client1 = daemon.authed();

        let routine = json!({
            "version": 1,
            "id": "phase3-e2e",
            "title": "Phase 3 Detached Routine",
            "sourcePath": null,
            "baseBranch": null,
            "stagingBranch": null,
            "defaults": {
                "model": "claude:sonnet",
                "maxParallel": 2,
                "maxTurns": 10,
                "maxWallMinutes": 30,
                "maxRetries": 1,
                "worktreeMode": "isolated"
            },
            "schedule": null,
            "steps": [
                {
                    "kind": "split",
                    "id": "build",
                    "title": "Build lane",
                    "maxParallel": 1,
                    "onFail": "pause",
                    "lanes": [
                        {
                            "id": "w1",
                            "title": "Worker 1",
                            "model": "claude:sonnet",
                            "worktree": "isolated",
                            "allow": ["src/**"],
                            "deny": ["**/*.secret"],
                            "retries": 1,
                            "timeoutMinutes": 5,
                            "prompt": "Create src/lane_work.txt",
                            "promptFile": null
                        }
                    ]
                },
                {
                    "kind": "merge",
                    "id": "merge-1",
                    "title": "Merge w1 into staging",
                    "from": ["w1"],
                    "strategy": "no-ff",
                    "onConflict": "pause",
                    "prompt": null
                },
                {
                    "kind": "gate",
                    "id": "verify",
                    "title": "Verify staging gate",
                    "commands": ["echo gate-ok && test -f src/lane_work.txt"],
                    "onFail": "pause",
                    "retries": 0,
                    "timeoutMinutes": 5
                }
            ]
        });

        let start_res = client1.request(&rpc(
            "rtn-start-1",
            "clanker/routine.start",
            json!({
                "sessionDir": session_dir.to_string_lossy(),
                "routine": routine,
                "parentChatId": "parent-chat-1",
                "projectId": "proj-rtn",
                "repoRoot": repo.to_string_lossy(),
                "gateTrustApproved": true,
                "defaultAgent": "claude",
                "defaultModel": "claude-sonnet-4-6",
                "permissionMode": "fullAccess",
                "env": {
                    "CLANKER_BINARY_PATH": fake_claude.to_string_lossy(),
                    "CLANKER_WORKTREES": wt_dir.to_string_lossy()
                }
            }),
        ));
        assert_eq!(start_res["ok"], true, "{start_res}");
        let run_id = start_res["result"]["run"]["runId"]
            .as_str()
            .expect("runId")
            .to_owned();
        assert_eq!(start_res["result"]["run"]["status"], "running");

        // IMMEDIATELY drop the UI client connection to simulate VS Code reload/close!
        drop(client1);
        thread::sleep(Duration::from_millis(120));

        // Release the mock CLI gate so the entire routine executes with 0 UI clients attached!
        std::fs::write(&gate_file, "go").unwrap();

        let run_file = session_dir.join("routines").join(format!("{run_id}.json"));
        assert!(
            common::wait_until(Duration::from_secs(20), || {
                let Ok(raw) = std::fs::read_to_string(&run_file) else {
                    return false;
                };
                let Ok(val) = serde_json::from_str::<Value>(&raw) else {
                    return false;
                };
                val["status"] == "done"
            }),
            "detached routine did not reach status=done; last state: {:?}",
            std::fs::read_to_string(&run_file).ok()
        );

        let persisted: Value =
            serde_json::from_str(&std::fs::read_to_string(&run_file).unwrap()).unwrap();
        assert_eq!(persisted["status"], "done", "{persisted}");
        assert_eq!(persisted["lanes"]["w1"]["status"], "merged", "{persisted}");
        assert_eq!(
            persisted["lanes"]["w1"]["changedFiles"],
            json!(["src/lane_work.txt"])
        );
        assert_eq!(
            persisted["stepStates"]["verify"]["gateResults"][0]["ok"],
            true
        );
        assert!(persisted["stepStates"]["verify"]["gateResults"][0]["tail"]
            .as_str()
            .unwrap_or("")
            .contains("gate-ok"));
        let log_path = persisted["stepStates"]["verify"]["gateResults"][0]["logPath"]
            .as_str()
            .expect("gate logPath");
        assert!(Path::new(log_path).exists(), "gate log missing: {log_path}");

        // Verify lane executed inside an isolated worktree with CLANKER_CTL_* injected!
        let marker: Value =
            serde_json::from_str(&std::fs::read_to_string(&env_marker).unwrap()).unwrap();
        let lane_cwd = marker["cwd"].as_str().unwrap();
        assert_ne!(
            std::fs::canonicalize(lane_cwd).unwrap(),
            std::fs::canonicalize(&repo).unwrap(),
            "lane must run in an isolated worktree, not main repo"
        );
        assert!(
            !marker["socket"].as_str().unwrap_or("").is_empty(),
            "CLANKER_CTL_SOCKET must be injected: {marker}"
        );
        assert!(
            !marker["token"].as_str().unwrap_or("").is_empty(),
            "CLANKER_CTL_TOKEN must be injected: {marker}"
        );
        assert!(
            !marker["mailbox"].as_str().unwrap_or("").is_empty(),
            "CLANKER_CTL_MAILBOX must be injected: {marker}"
        );

        // Verify worker token was revoked after turn completion!
        let ctl_sock = marker["socket"].as_str().unwrap();
        let lane_tok = marker["token"].as_str().unwrap();
        let revoked_check = send_ctl_socket(
            ctl_sock,
            &json!({ "token": lane_tok, "op": "routine.status", "params": {} }),
        );
        assert_eq!(
            revoked_check["ok"], false,
            "lane ctl token must be revoked after TurnComplete: {revoked_check}"
        );

        // Reconnect UI client and verify `clanker/routine.list` and `clanker/routine.get`.
        let mut client2 = daemon.authed();
        let list_res = client2.request(&rpc(
            "rtn-list-1",
            "clanker/routine.list",
            json!({
                "sessionDir": session_dir.to_string_lossy(),
                "parentChatId": "parent-chat-1"
            }),
        ));
        assert_eq!(list_res["ok"], true, "{list_res}");
        let runs = list_res["result"]["runs"].as_array().unwrap();
        assert_eq!(runs.len(), 1);
        assert_eq!(runs[0]["runId"], run_id);
        assert_eq!(runs[0]["status"], "done");

        let get_res = client2.request(&rpc(
            "rtn-get-1",
            "clanker/routine.get",
            json!({ "runId": run_id }),
        ));
        assert_eq!(get_res["ok"], true, "{get_res}");
        assert_eq!(get_res["result"]["run"]["status"], "done");

        let shut = client2.request(&cmd("shut-rtn", json!({ "type": "shutdown" })));
        assert_eq!(shut["ok"], true, "{shut}");
        daemon.expect_clean_exit(Duration::from_secs(15));
    }
}
