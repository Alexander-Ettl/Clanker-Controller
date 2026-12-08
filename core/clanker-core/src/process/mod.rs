//! Cross-platform CLI process spawn, process-tree kill (Linux process groups /
//! systemd scopes, Windows Job Objects), stdin-EOF parent-death reap, warm `agy`
//! reuse, and git snapshot diffs.

pub mod env;
pub mod git_snapshot;
pub mod kill;
pub mod registry;
pub mod warm_agy;

pub use env::{
    current_cli_env, find_bundled_ripgrep_dir, has_on_path, headless_env, parse_cmd_shim_script,
    prepare_cli_env, repair_git_config_env, resolve_shim, resolve_shim_with_node,
    resolve_spawn_command, GitConfigRepairResult, ResolvedShim, ResolvedSpawnCommand,
};
pub use git_snapshot::{git_root, git_snapshot, repo_snapshots, CodexFileChange, TurnDiffTracker};
pub use kill::{
    descendant_pids, kill_tree_pid, spawn_managed, ManagedChild, SpawnOptions,
    DEFAULT_SIGKILL_DELAY,
};
pub use registry::{reap_on_eof, ParentDeathGuard, ProcessRegistry};
pub use warm_agy::{
    WarmAgyCache, WarmAgyConfig, WarmAgyEntry, WarmAgyRequest, DEFAULT_AGY_IDLE_MS,
};

/// Cross-platform check for whether an OS process ID is currently alive.
pub fn is_pid_alive(pid: u32) -> bool {
    if pid <= 1 {
        return false;
    }
    #[cfg(unix)]
    {
        // SAFETY: `kill(pid, 0)` performs no signal delivery and only checks existence/permissions.
        let rc = unsafe { libc::kill(pid as libc::pid_t, 0) };
        if rc == 0 {
            return true;
        }
        std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM)
    }
    #[cfg(windows)]
    {
        use windows_sys::Win32::Foundation::{CloseHandle, STILL_ACTIVE};
        use windows_sys::Win32::System::Threading::{
            GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
        };
        // SAFETY: `OpenProcess` returns a valid handle or null; we always close non-null handles.
        unsafe {
            let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if handle.is_null() {
                return false;
            }
            let mut code: u32 = 0;
            let ok = GetExitCodeProcess(handle, &mut code) != 0;
            CloseHandle(handle);
            ok && code == STILL_ACTIVE as u32
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use clanker_protocol::PermissionMode;
    use std::collections::BTreeMap;
    use std::fs;
    use std::io::Cursor;
    use std::path::{Path, PathBuf};
    use std::process::{Command, Stdio};
    use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

    fn make_temp_dir(prefix: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("{prefix}-{}-{nanos}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[cfg(unix)]
    fn spawn_sleeper(cwd: &Path) -> ManagedChild {
        let mut opts = SpawnOptions::new("sh", vec!["-c".to_owned(), "sleep 60".to_owned()], cwd);
        opts.stdin_piped = true;
        opts.stdout_piped = false;
        opts.stderr_piped = false;
        spawn_managed(&opts).expect("spawn sh sleeper")
    }

    #[cfg(windows)]
    fn spawn_sleeper(cwd: &Path) -> ManagedChild {
        let mut opts = SpawnOptions::new(
            "powershell.exe",
            vec![
                "-NoProfile".to_owned(),
                "-Command".to_owned(),
                "Start-Sleep -Seconds 60".to_owned(),
            ],
            cwd,
        );
        opts.stdin_piped = true;
        opts.stdout_piped = false;
        opts.stderr_piped = false;
        spawn_managed(&opts).expect("spawn powershell sleeper")
    }

    #[test]
    fn prepare_cli_env_repairs_and_drops_broken_git_config_env() {
        // Case 1: missing GIT_CONFIG_VALUE_0 -> filled with ""
        let mut env1 = BTreeMap::new();
        env1.insert("GIT_CONFIG_COUNT".to_owned(), "2".to_owned());
        env1.insert(
            "GIT_CONFIG_KEY_0".to_owned(),
            "credential.helper".to_owned(),
        );
        env1.insert("GIT_CONFIG_KEY_1".to_owned(), "user.name".to_owned());
        env1.insert("GIT_CONFIG_VALUE_1".to_owned(), "alex".to_owned());
        env1.insert("KEEP".to_owned(), "yes".to_owned());

        let cleaned1 = prepare_cli_env(&env1, None, Some(None));
        assert_eq!(
            cleaned1.get("GIT_CONFIG_COUNT").map(String::as_str),
            Some("2")
        );
        assert_eq!(
            cleaned1.get("GIT_CONFIG_VALUE_0").map(String::as_str),
            Some("")
        );
        assert_eq!(
            cleaned1.get("GIT_CONFIG_VALUE_1").map(String::as_str),
            Some("alex")
        );
        assert_eq!(cleaned1.get("KEEP").map(String::as_str), Some("yes"));

        // Case 2: missing GIT_CONFIG_KEY_1 -> entire GIT_CONFIG_* indexed set dropped
        let mut env2 = BTreeMap::new();
        env2.insert("GIT_CONFIG_COUNT".to_owned(), "2".to_owned());
        env2.insert("GIT_CONFIG_KEY_0".to_owned(), "a".to_owned());
        env2.insert("GIT_CONFIG_VALUE_0".to_owned(), "b".to_owned());
        env2.insert("GIT_CONFIG_GLOBAL".to_owned(), "/tmp/global".to_owned());

        let cleaned2 = prepare_cli_env(&env2, None, Some(None));
        assert!(!cleaned2.contains_key("GIT_CONFIG_COUNT"));
        assert!(!cleaned2.contains_key("GIT_CONFIG_KEY_0"));
        assert!(!cleaned2.contains_key("GIT_CONFIG_VALUE_0"));
        assert_eq!(
            cleaned2.get("GIT_CONFIG_GLOBAL").map(String::as_str),
            Some("/tmp/global")
        );

        // Case 3: non-numeric GIT_CONFIG_COUNT -> dropped
        let mut env3 = BTreeMap::new();
        env3.insert("GIT_CONFIG_COUNT".to_owned(), "NaN".to_owned());
        env3.insert("GIT_CONFIG_VALUE_0".to_owned(), "x".to_owned());
        let res3 = repair_git_config_env(&mut env3);
        assert!(res3.repaired && res3.dropped);
        assert!(env3.is_empty());
    }

    #[test]
    fn resolve_shim_parses_npm_cmd_wrapper() {
        let tmp = make_temp_dir("shim-test");
        let pkg_dir = tmp
            .join("node_modules")
            .join("@openai")
            .join("codex")
            .join("bin");
        fs::create_dir_all(&pkg_dir).unwrap();
        let script = pkg_dir.join("codex.js");
        fs::write(&script, "// cli").unwrap();

        let cmd_file = tmp.join("codex.cmd");
        fs::write(
            &cmd_file,
            "@ECHO off\r\n\"%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js\" %*\r\n",
        )
        .unwrap();

        let fake_node = tmp.join("node.exe");
        let resolved = resolve_shim_with_node(&cmd_file, &fake_node).expect("shim should resolve");
        assert_eq!(resolved.command, fake_node.to_string_lossy());
        assert_eq!(resolved.args, vec![script.to_string_lossy().into_owned()]);

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn kill_tree_reaps_real_child_and_grandchild_without_orphans() {
        let tmp = make_temp_dir("kill-tree-test");
        let pid_file = tmp.join("grandchild.pid");

        #[cfg(unix)]
        let mut child = {
            let script = r#"sleep 60 & echo $! > "$1"; wait"#;
            let mut opts = SpawnOptions::new(
                "sh",
                vec![
                    "-c".to_owned(),
                    script.to_owned(),
                    "sh".to_owned(),
                    pid_file.to_string_lossy().into_owned(),
                ],
                &tmp,
            );
            opts.stdin_piped = false;
            opts.stdout_piped = false;
            opts.stderr_piped = false;
            spawn_managed(&opts).expect("spawn child+grandchild")
        };

        #[cfg(windows)]
        let mut child = {
            let script = format!(
                "$p = Start-Process -FilePath powershell.exe -ArgumentList '-NoProfile','-Command','Start-Sleep -Seconds 60' -PassThru -WindowStyle Hidden; Set-Content -LiteralPath '{}' -Value $p.Id; Start-Sleep -Seconds 60",
                pid_file.to_string_lossy().replace('\'', "''")
            );
            let mut opts = SpawnOptions::new(
                "powershell.exe",
                vec!["-NoProfile".to_owned(), "-Command".to_owned(), script],
                &tmp,
            );
            opts.stdin_piped = false;
            opts.stdout_piped = false;
            opts.stderr_piped = false;
            spawn_managed(&opts).expect("spawn child+grandchild")
        };

        let child_pid = child.pid();
        assert!(is_pid_alive(child_pid), "child should be alive before kill");

        // Wait up to 5s for the child to spawn the grandchild and flush its PID to disk.
        let deadline = Instant::now() + Duration::from_secs(5);
        let grandchild_pid: u32 = loop {
            if let Ok(text) = fs::read_to_string(&pid_file) {
                if let Ok(pid) = text.trim().parse::<u32>() {
                    if pid > 1 {
                        break pid;
                    }
                }
            }
            assert!(
                Instant::now() < deadline,
                "timed out waiting for grandchild PID file"
            );
            std::thread::sleep(Duration::from_millis(25));
        };

        assert!(
            is_pid_alive(grandchild_pid),
            "grandchild {grandchild_pid} should be alive before kill_tree"
        );

        child.kill_tree(Duration::from_millis(500));

        // Allow brief kernel reap settlement if needed.
        let settle = Instant::now() + Duration::from_secs(2);
        while Instant::now() < settle && (is_pid_alive(child_pid) || is_pid_alive(grandchild_pid)) {
            std::thread::sleep(Duration::from_millis(20));
        }

        assert!(
            !is_pid_alive(child_pid),
            "child PID {child_pid} must be dead after kill_tree"
        );
        assert!(
            !is_pid_alive(grandchild_pid),
            "grandchild PID {grandchild_pid} must be dead after kill_tree"
        );

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn warm_agy_config_matching_ttl_reap_and_registry_eof_reap() {
        let tmp = make_temp_dir("warm-agy-test");
        let ws = tmp.join("ws");
        let extra = tmp.join("extra");
        fs::create_dir_all(&ws).unwrap();
        fs::create_dir_all(&extra).unwrap();

        let cfg = WarmAgyConfig::new(
            "acct-1",
            None,
            "gemini-4-neon-high",
            None,
            PermissionMode::FullAccess,
            &ws,
            Some("conv-1".to_owned()),
            &[
                ws.to_string_lossy().into_owned(),
                extra.to_string_lossy().into_owned(),
            ],
        );

        let mut req = WarmAgyRequest {
            keep_agy_warm: true,
            compact: false,
            auto_compact: false,
            account: "acct-1".to_owned(),
            api_key_id: None,
            model: "gemini-4-neon-high".to_owned(),
            effort: None,
            permission_mode: PermissionMode::FullAccess,
            cwd: ws.clone(),
            resume: Some("conv-1".to_owned()),
            add_dirs: vec![ws.to_string_lossy().into_owned()],
        };
        assert!(
            cfg.can_reuse(&req),
            "subset of add_dirs + matching fields must reuse"
        );

        let mut req_diff_conv = req.clone();
        req_diff_conv.resume = Some("conv-2".to_owned());
        assert!(
            !cfg.can_reuse(&req_diff_conv),
            "different conversation must not reuse"
        );

        let mut req_extra_dir = req.clone();
        req_extra_dir
            .add_dirs
            .push(tmp.join("unregistered").to_string_lossy().into_owned());
        assert!(
            !cfg.can_reuse(&req_extra_dir),
            "uncovered add_dir must not reuse"
        );

        let mut req_compact = req.clone();
        req_compact.compact = true;
        assert!(!cfg.can_reuse(&req_compact), "compact turns must not reuse");

        req.permission_mode = PermissionMode::Auto;
        assert!(
            !cfg.can_reuse(&req),
            "different permission mode must not reuse"
        );

        // Live registry + warm cache + active_pids + release_idle_warm + reap_on_eof
        let registry = ProcessRegistry::new();
        let active_child = spawn_sleeper(&ws);
        let active_pid = active_child.pid();
        registry.register_active("chat-a", active_child);

        let warm_child = spawn_sleeper(&ws);
        let warm_pid = warm_child.pid();
        registry.park_warm_agy(
            "chat-b",
            WarmAgyEntry::new(cfg.clone(), warm_child, Duration::from_secs(60)),
        );

        let all_pids = registry.active_pids(None);
        assert!(all_pids.contains(&active_pid));
        assert!(all_pids.contains(&warm_pid));
        assert_eq!(registry.active_pids(Some("chat-b")), vec![warm_pid]);

        // Reaping expired warm process when simulated clock advances past TTL.
        let future = Instant::now() + Duration::from_secs(120);
        assert_eq!(registry.reap_expired_warm(future), 1);
        assert!(!is_pid_alive(warm_pid));

        // Park another warm process and test release_idle_warm.
        let warm_child2 = spawn_sleeper(&ws);
        let warm_pid2 = warm_child2.pid();
        registry.park_warm_agy(
            "chat-c",
            WarmAgyEntry::new(cfg, warm_child2, Duration::from_secs(60)),
        );
        let released = registry.release_idle_warm(Some("chat-c"));
        assert!(released.closed);
        assert_eq!(released.released, 1);
        assert!(!is_pid_alive(warm_pid2));

        // Stdin EOF triggers kill_all and reaps the remaining active child.
        reap_on_eof(Cursor::new(Vec::<u8>::new()), &registry);
        assert!(!is_pid_alive(active_pid));
        assert!(registry.active_pids(None).is_empty());

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn repo_snapshots_and_file_diff_track_unstaged_and_sequential_edits() {
        let tmp = make_temp_dir("git-snap-test");
        let run = |args: &[&str], dir: &Path| {
            let env = current_cli_env(&BTreeMap::new(), None);
            let status = Command::new("git")
                .args(args)
                .current_dir(dir)
                .env_clear()
                .envs(&env)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .expect("git must be installed");
            assert!(status.success(), "git {args:?} failed");
        };

        run(&["init"], &tmp);
        run(&["config", "user.email", "test@example.com"], &tmp);
        run(&["config", "user.name", "Test User"], &tmp);

        let tracked = tmp.join("hello.txt");
        fs::write(&tracked, "line1\nline2\n").unwrap();
        run(&["add", "hello.txt"], &tmp);
        run(&["commit", "-m", "initial"], &tmp);

        // User already has an unstaged edit BEFORE the turn starts.
        fs::write(&tracked, "line1\nuser-unstaged\n").unwrap();

        let (mut tracker, entries) = TurnDiffTracker::from_cwd(&tmp);
        assert_eq!(entries.len(), 1);
        assert!(
            !entries[0].git_ref.is_empty(),
            "snapshot ref must be non-empty"
        );

        // Now the agent edits the file during the turn: diff must be against `user-unstaged`, NOT `line2`!
        fs::write(&tracked, "line1\nagent-edit-1\n").unwrap();
        let diff1 = tracker.file_diff(&tracked);
        assert_eq!(diff1, " line1\n-user-unstaged\n+agent-edit-1");

        // Second edit in the same turn diffs against `agent-edit-1` via edit_cache.
        fs::write(&tracked, "line1\nagent-edit-2\n").unwrap();
        let diff2 = tracker.file_diff(&tracked);
        assert_eq!(diff2, " line1\n-agent-edit-1\n+agent-edit-2");

        // Codex multi-file batch diff including a brand-new file.
        let added = tmp.join("new.txt");
        fs::write(&added, "fresh\n").unwrap();
        let batch = tracker.codex_diff(
            &[
                CodexFileChange {
                    path: "new.txt".to_owned(),
                    kind: Some("add".to_owned()),
                    diff: None,
                },
                CodexFileChange {
                    path: "hello.txt".to_owned(),
                    kind: Some("update".to_owned()),
                    diff: Some("--- a/hello.txt\n+++ b/hello.txt\n@@ -1,2 +1,2 @@\n line1\n-agent-edit-2\n+agent-edit-3".to_owned()),
                },
            ],
            &tmp,
        );
        assert!(batch.contains(" ── new.txt"));
        assert!(batch.contains("+fresh"));
        assert!(batch.contains(" ── hello.txt"));
        assert!(batch.contains("+agent-edit-3"));

        let _ = fs::remove_dir_all(&tmp);
    }
}
