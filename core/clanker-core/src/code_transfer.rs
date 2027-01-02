//! Moves the state of a Git working folder between machines without a Git server.
//!
//! The sender records the folder as a commit nobody sees ([`snapshot`]), packs the objects the other
//! side lacks into a bundle ([`create_bundle`]) and the receiver unpacks them under `refs/clanker/`
//! ([`import_bundle`]). Branches, the index and the working folder stay as they are on both sides;
//! only [`apply_result`] writes to the user's files, and it refuses when anything would be lost.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fs;
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex, PoisonError};
use std::thread;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use crate::process::env::current_cli_env;

mod brought;
mod kept;
mod verified;
pub use brought::{note_brought, start_of, still_marked, Start};
pub use kept::keep_folder;
pub use verified::MergePreview;

/// Generous: the first transfer of a large repository packs its whole history.
const GIT_TIMEOUT: Duration = Duration::from_secs(15 * 60);
/// A new untracked file above this stays behind: it is almost always a build product or a dataset.
pub const MAX_UNTRACKED_BYTES: u64 = 50 * 1024 * 1024;

/// Moving code runs nothing that belongs to a repository or to the user's Git setup.
const NO_HOOKS: [&str; 4] = [
    "-c",
    "core.hooksPath=/dev/null",
    "-c",
    "core.fsmonitor=false",
];
/// How often [`apply_result`] starts over because somebody keeps saving files.
const APPLY_TRIES: usize = 4;

static SEQ: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, thiserror::Error)]
#[error("{0}")]
pub struct CodeError(pub String);

type Result<T> = std::result::Result<T, CodeError>;

fn fail<T>(message: impl Into<String>) -> Result<T> {
    Err(CodeError(message.into()))
}

struct Output {
    code: i32,
    stdout: Vec<u8>,
    stderr: String,
}

fn run(cwd: &Path, args: &[&str], extra: &[(&str, &str)], stdin: Option<&[u8]>) -> Result<Output> {
    let mut env = current_cli_env(&BTreeMap::new(), None);
    // The folder decides which repository is meant, never a variable left over from a hook or a shell.
    for key in [
        "GIT_DIR",
        "GIT_WORK_TREE",
        "GIT_INDEX_FILE",
        "GIT_OBJECT_DIRECTORY",
        "GIT_ALTERNATE_OBJECT_DIRECTORIES",
        "GIT_COMMON_DIR",
        "GIT_NAMESPACE",
    ] {
        env.remove(key);
    }
    env.insert("GIT_TERMINAL_PROMPT".into(), "0".into());
    env.insert("GIT_OPTIONAL_LOCKS".into(), "0".into());
    env.insert("LC_ALL".into(), "C".into());
    for (key, value) in extra {
        env.insert((*key).to_owned(), (*value).to_owned());
    }
    let mut cmd = Command::new("git");
    cmd.args(NO_HOOKS)
        .args(args)
        .current_dir(cwd)
        .env_clear()
        .envs(&env)
        .stdin(if stdin.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = cmd.spawn().map_err(|e| {
        CodeError(if e.kind() == std::io::ErrorKind::NotFound {
            "Git is not installed on this computer.".to_owned()
        } else {
            format!("Git could not start: {e}")
        })
    })?;
    let writer = child.stdin.take().zip(stdin).map(|(mut pipe, bytes)| {
        let bytes = bytes.to_vec();
        thread::spawn(move || {
            let _ = pipe.write_all(&bytes);
        })
    });
    let (out_tx, out_rx) = mpsc::channel();
    if let Some(mut pipe) = child.stdout.take() {
        thread::spawn(move || {
            let mut buf = Vec::new();
            let _ = pipe.read_to_end(&mut buf);
            let _ = out_tx.send(buf);
        });
    } else {
        let _ = out_tx.send(Vec::new());
    }
    let (err_tx, err_rx) = mpsc::channel();
    if let Some(mut pipe) = child.stderr.take() {
        thread::spawn(move || {
            let mut buf = Vec::new();
            let _ = pipe.read_to_end(&mut buf);
            let _ = err_tx.send(buf);
        });
    } else {
        let _ = err_tx.send(Vec::new());
    }
    let deadline = Instant::now() + GIT_TIMEOUT;
    let remaining = || deadline.saturating_duration_since(Instant::now());
    let kill_timeout = |child: &mut std::process::Child| -> Result<Output> {
        let _ = child.kill();
        let _ = child.wait();
        fail(format!(
            "Git took too long: {}",
            args.first().unwrap_or(&"")
        ))
    };
    let Ok(stdout) = out_rx.recv_timeout(remaining()) else {
        return kill_timeout(&mut child);
    };
    let Ok(stderr_bytes) = err_rx.recv_timeout(remaining()) else {
        return kill_timeout(&mut child);
    };
    // Enforce GIT_TIMEOUT even if a child closes stdout/stderr early without exiting.
    // In the normal case the child has already exited and the first `try_wait` succeeds with 0ms sleep.
    let mut pause = Duration::from_millis(1);
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() < deadline => {
                thread::sleep(pause);
                pause = (pause * 2).min(Duration::from_millis(20));
            }
            Ok(None) => return kill_timeout(&mut child),
            Err(e) => return fail(format!("Git stopped unexpectedly: {e}")),
        }
    };
    if let Some(handle) = writer {
        let _ = handle.join();
    }
    Ok(Output {
        code: status.code().unwrap_or(-1),
        stdout,
        stderr: String::from_utf8_lossy(&stderr_bytes).trim().to_owned(),
    })
}

fn git_with(
    cwd: &Path,
    args: &[&str],
    extra: &[(&str, &str)],
    stdin: Option<&[u8]>,
) -> Result<String> {
    let out = run(cwd, args, extra, stdin)?;
    if out.code != 0 {
        let detail: String = out.stderr.chars().take(600).collect();
        return fail(format!(
            "git {} failed: {}",
            args.iter()
                .find(|a| !a.starts_with('-') && !a.contains('='))
                .unwrap_or(&""),
            if detail.is_empty() {
                format!("exit code {}", out.code)
            } else {
                detail
            }
        ));
    }
    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
}

fn git(cwd: &Path, args: &[&str]) -> Result<String> {
    git_with(cwd, args, &[], None).map(|s| s.trim().to_owned())
}

fn git_ok(cwd: &Path, args: &[&str]) -> bool {
    run(cwd, args, &[], None).is_ok_and(|o| o.code == 0)
}

/// Git returns 1 for a file that is tracked or not ignored. Fail closed on Git errors.
pub fn included_in_workspace(dir: &Path, relative: &str) -> bool {
    run(dir, &["check-ignore", "-q", "--", relative], &[], None).is_ok_and(|o| o.code == 1)
}

fn nul_list(raw: &str) -> Vec<String> {
    raw.split('\0')
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .collect()
}

pub fn is_commit_id(id: &str) -> bool {
    (id.len() == 40 || id.len() == 64) && id.bytes().all(|b| b.is_ascii_hexdigit())
}

fn check_commit(id: &str) -> Result<()> {
    if is_commit_id(id) {
        Ok(())
    } else {
        fail("That is not a commit id.")
    }
}

/// A folder for bundles and indexes that no other user of this computer can look into.
fn private_dir() -> PathBuf {
    let base = std::env::temp_dir();
    #[cfg(unix)]
    {
        use std::os::unix::fs::{DirBuilderExt, MetadataExt};
        // SAFETY: `geteuid` has no preconditions and cannot fail.
        let me = unsafe { libc::geteuid() };
        let mut dir = base.join(format!("clanker-code-{me}"));
        for _ in 0..4 {
            let made = fs::DirBuilder::new().mode(0o700).create(&dir).is_ok();
            let ours = fs::symlink_metadata(&dir)
                .is_ok_and(|m| m.is_dir() && m.uid() == me && m.mode() & 0o077 == 0);
            if made || ours {
                return dir;
            }
            // Somebody else has that name. What follows cannot be guessed beforehand.
            let now = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map_or(0, |d| d.as_nanos());
            dir = base.join(format!("clanker-code-{me}-{}-{now}", std::process::id()));
        }
        dir.join("missing")
    }
    #[cfg(not(unix))]
    base // belongs to the user already
}

/// A new name for a file that nobody else can read.
pub fn temp_file(label: &str) -> PathBuf {
    private_dir().join(format!(
        "clanker-{label}-{}-{}",
        std::process::id(),
        SEQ.fetch_add(1, Ordering::Relaxed)
    ))
}

struct TempIndex(PathBuf);

impl TempIndex {
    fn path(&self) -> String {
        self.0.to_string_lossy().into_owned()
    }

    /// Copies the index with its time. Git reads a file again when it is not older than the index. With the
    /// time of the copy it would miss an edit of the same size made right after the index was written.
    fn copy_from(&self, real: &Path) -> Result<()> {
        let copy = || {
            let written = fs::metadata(real)?.modified()?;
            fs::copy(real, &self.0)?;
            fs::File::options()
                .write(true)
                .open(&self.0)?
                .set_modified(written)
        };
        copy().map_err(|e: std::io::Error| CodeError(format!("cannot copy the index: {e}")))
    }
}

impl Drop for TempIndex {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
        let mut lock = self.0.clone().into_os_string();
        lock.push(".lock");
        let _ = fs::remove_file(lock);
    }
}

/// Names that hold secrets often enough that a *new, unignored* file with one stays on its machine.
/// A tracked file is already part of the repository's history, so it travels.
pub fn looks_secret(path: &str) -> bool {
    let name = path
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(path)
        .to_ascii_lowercase();
    let example = [".example", ".sample", ".template", ".dist"]
        .iter()
        .any(|s| name.ends_with(s));
    if example {
        return false;
    }
    name == ".env"
        || name.starts_with(".env.")
        || name.ends_with(".env")
        || [
            ".pem",
            ".key",
            ".p12",
            ".pfx",
            ".jks",
            ".keystore",
            ".kdbx",
            ".ppk",
            ".ovpn",
        ]
        .iter()
        .any(|s| name.ends_with(s))
        || name.contains("oauth-token")
        || (name.starts_with("id_") && !name.ends_with(".pub") && !name.contains('.'))
        || matches!(
            name.as_str(),
            ".npmrc"
                | ".netrc"
                | "_netrc"
                | ".pypirc"
                | ".git-credentials"
                | ".htpasswd"
                | ".dockercfg"
                | ".dockerconfigjson"
                | "kubeconfig"
                | "credentials"
                | "credentials.json"
                | "auth.json"
                | ".credentials.json"
                | ".claude.json"
                | "oauth_creds.json"
                | "service-account.json"
                | "secrets.json"
                | "secrets.yaml"
                | "secrets.yml"
                | "secrets.toml"
                | "google_accounts.json"
        )
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkippedFile {
    pub path: String,
    /// `secret`, `large` or `nested_repo`.
    pub reason: String,
}

/// The exact state of a working folder, kept as a commit under no branch.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    /// Equals `head` when nothing is uncommitted.
    pub commit: String,
    pub tree: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub head: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub skipped: Vec<SkippedFile>,
}

pub fn repo_root(dir: &Path) -> Result<PathBuf> {
    git(dir, &["rev-parse", "--show-toplevel"])
        .map(PathBuf::from)
        .map_err(|e| {
            if e.0.contains("not a git repository") {
                CodeError("This folder is not a Git repository. Remote work needs one, so that changes can come back safely.".into())
            } else {
                e
            }
        })
}

/// Current `HEAD` commit id, or `None` when the repository has no commits yet.
pub fn head_commit(root: &Path) -> Option<String> {
    git(root, &["rev-parse", "--verify", "-q", "HEAD^{commit}"])
        .ok()
        .filter(|s| is_commit_id(s))
}

/// How a folder stands, for somebody who goes on with the same project on another computer.
pub fn folder_state(dir: &Path) -> Option<serde_json::Value> {
    let root = repo_root(dir).ok()?;
    let commit = head_commit(&root);
    let raw = git_with(
        &root,
        &["status", "--porcelain", "-z", "--untracked-files=normal"],
        &[],
        None,
    )
    .ok()?;
    let mut tracked: Vec<String> = Vec::new();
    let mut untracked: Vec<String> = Vec::new();
    let mut iter = raw.split('\0');
    while let Some(entry) = iter.next() {
        if entry.len() < 4 || entry.as_bytes()[2] != b' ' {
            continue;
        }
        let xy = entry.as_bytes();
        let path = entry[3..].to_owned();
        if matches!(xy[0], b'R' | b'C') || matches!(xy[1], b'R' | b'C') {
            let _ = iter.next(); // porcelain -z follows renames/copies with the original path
        }
        if xy[0] == b'?' && xy[1] == b'?' {
            untracked.push(path);
        } else {
            tracked.push(path);
        }
    }
    let tracked_changed = tracked.len();
    let untracked_changed = untracked.len();
    let changed = tracked_changed + untracked_changed;
    let mut files: Vec<String> = Vec::with_capacity(changed.min(12));
    for path in tracked.into_iter().chain(untracked).take(12) {
        files.push(path);
    }
    Some(serde_json::json!({
        "branch": git(&root, &["branch", "--show-current"]).ok().filter(|b| !b.is_empty()),
        "changed": changed,
        "trackedChanged": tracked_changed,
        "untrackedChanged": untracked_changed,
        "files": files,
        "commit": commit,
    }))
}

/// Whether this folder knows the commit, on whatever branch.
pub fn has_commit(dir: &Path, commit: &str) -> bool {
    is_commit_id(commit) && git_ok(dir, &["cat-file", "-e", &format!("{commit}^{{commit}}")])
}

/// The same project on two computers has the same first commit, whatever its folder is called.
pub fn project_key(root: &Path) -> Result<String> {
    project_key_for_head(root, head_commit(root).as_deref())
}

/// Same as [`project_key`], reusing an already-known `HEAD` commit id and caching the immutable result.
pub fn project_key_for_head(root: &Path, head: Option<&str>) -> Result<String> {
    static CACHE: Mutex<Option<HashMap<(PathBuf, String), String>>> = Mutex::new(None);
    let canon = fs::canonicalize(root).unwrap_or_else(|_| root.to_path_buf());
    if let Some(head) = head.filter(|h| is_commit_id(h)) {
        let guard = CACHE.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(key) = guard
            .as_ref()
            .and_then(|map| map.get(&(canon.clone(), head.to_owned())))
        {
            return Ok(key.clone());
        }
    }
    let target = head.unwrap_or("HEAD");
    let raw = git(root, &["rev-list", "--max-parents=0", target]).map_err(|_| {
        CodeError("This repository has no commits yet. Commit once, then try again.".into())
    })?;
    let mut roots: Vec<&str> = raw
        .lines()
        .map(str::trim)
        .filter(|s| is_commit_id(s))
        .collect();
    roots.sort_unstable();
    let Some(id) = roots.first() else {
        return fail("This repository has no commits yet. Commit once, then try again.");
    };
    let key = id[..20].to_owned();
    if let Some(head) = head.filter(|h| is_commit_id(h)) {
        let mut guard = CACHE.lock().unwrap_or_else(PoisonError::into_inner);
        let map = guard.get_or_insert_with(HashMap::new);
        if map.len() >= 256 {
            map.clear();
        }
        map.insert((canon, head.to_owned()), key.clone());
    }
    Ok(key)
}

/// Records tracked changes and new files, without touching the index, the branch or any file.
pub fn snapshot(dir: &Path, message: &str) -> Result<Snapshot> {
    let root = repo_root(dir)?;
    snapshot_in_root(&root, message)
}

/// Same as [`snapshot`], when the caller already resolved `root` via [`repo_root`].
pub fn snapshot_in_root(root: &Path, message: &str) -> Result<Snapshot> {
    snapshot_inner(root, message, None, SnapshotScope::Local)
}

/// Like [`snapshot_in_root`]. When nothing changed since the snapshot `previous` it is that one, so that
/// the same content keeps the same id.
pub fn snapshot_again(root: &Path, message: &str, previous: Option<&str>) -> Result<Snapshot> {
    snapshot_since(root, message, previous, SnapshotScope::Local)
}

/// For sending to another computer: like [`snapshot_in_root`], but changes that are not committed yet stay here when
/// the file looks like a secret, also when Git knows the file already. Its committed content goes along. Fails
/// immediately on an unborn repository without writing objects.
pub fn snapshot_to_send(root: &Path, message: &str) -> Result<Snapshot> {
    snapshot_inner(root, message, None, SnapshotScope::Handoff)
}

#[derive(PartialEq)]
enum SnapshotScope {
    Local,
    Handoff,
    RemoteChat,
}

/// Only untracked render outputs in top-level scratch folders. Staged and tracked
/// assets, source files, explicit attachments and on-demand reads stay intact.
pub fn temporary_media(path: &str) -> bool {
    let Some((folder, rest)) = path.split_once('/') else {
        return false;
    };
    if !folder.eq_ignore_ascii_case("tmp") && !folder.eq_ignore_ascii_case("temp") {
        return false;
    }
    rest.rsplit_once('.').is_some_and(|(_, ext)| {
        matches!(
            ext.to_ascii_lowercase().as_str(),
            "jpg"
                | "jpeg"
                | "png"
                | "gif"
                | "webp"
                | "avif"
                | "bmp"
                | "exr"
                | "mp4"
                | "mov"
                | "webm"
                | "mkv"
                | "wav"
                | "mp3"
                | "f32"
                | "flac"
                | "ogg"
                | "m4a"
        )
    })
}

/// Recheck the actual files even after a background upload. Reuse an identical
/// snapshot only when its sole parent is still HEAD, including across restarts.
pub fn remote_snapshot(root: &Path, message: &str, previous: Option<&str>) -> Result<Snapshot> {
    snapshot_since(root, message, previous, SnapshotScope::RemoteChat)
}

fn snapshot_since(
    root: &Path,
    message: &str,
    previous: Option<&str>,
    scope: SnapshotScope,
) -> Result<Snapshot> {
    let prior = previous
        .filter(|id| is_commit_id(id))
        .and_then(|id| git(root, &["show", "-s", "--format=%T %P", id]).ok());
    let reuse = previous.zip(prior.as_deref()).and_then(|(id, meta)| {
        let (tree, parent) = meta.split_once(' ')?;
        Some((Some(parent), tree, id))
    });
    snapshot_inner(root, message, reuse, scope)
}

/// Captures the working tree in `root`. When `reuse_if_same` is `Some((head, tree, commit))` and the
/// resulting tree and `HEAD` match, skips creating a redundant loose commit.
fn snapshot_inner(
    root: &Path,
    message: &str,
    reuse_if_same: Option<(Option<&str>, &str, &str)>,
    scope: SnapshotScope,
) -> Result<Snapshot> {
    let hold_secrets = scope != SnapshotScope::Local;
    let meta = git_with(
        root,
        &[
            "rev-parse",
            "--git-path",
            "index",
            "HEAD^{commit}",
            "HEAD^{tree}",
            "--symbolic-full-name",
            "HEAD",
        ],
        &[],
        None,
    );
    let (index_rel, branch, head, head_tree) = match meta {
        Ok(raw) => {
            let mut lines = raw.lines();
            let index_rel = lines.next().unwrap_or("").trim().to_owned();
            let head = lines
                .next()
                .map(str::trim)
                .filter(|s| is_commit_id(s))
                .map(str::to_owned);
            let head_tree = lines
                .next()
                .map(str::trim)
                .filter(|s| is_commit_id(s))
                .map(str::to_owned);
            let sym = lines.next().unwrap_or("").trim();
            let branch = sym.strip_prefix("refs/heads/").map(str::to_owned);
            (index_rel, branch, head, head_tree)
        }
        Err(_) => {
            if scope != SnapshotScope::Local {
                return fail("This repository has no commits yet. Commit once, then try again.");
            }
            // Unborn repository (no commits yet).
            let index_rel = git(root, &["rev-parse", "--git-path", "index"])?;
            let branch = git(root, &["symbolic-ref", "--short", "-q", "HEAD"])
                .ok()
                .filter(|s| !s.is_empty());
            (index_rel, branch, None, None)
        }
    };
    let real = if Path::new(&index_rel).is_absolute() {
        PathBuf::from(index_rel)
    } else {
        root.join(index_rel)
    };

    if let (Some(head), Some(head_tree)) = (&head, &head_tree) {
        let status = git_with(
            root,
            &["status", "--porcelain=v1", "-z", "-uall", "--no-renames"],
            &[],
            None,
        )?;
        let mut skipped = Vec::new();
        let mut untracked_add = Vec::new();
        let mut tracked_update = Vec::new();
        let mut to_remove = Vec::new();
        let mut staged_secrets = Vec::new();
        let mut held_secrets = Vec::new();
        let mut has_staged_or_tracked = false;
        let mut needs_full_add_u = false;

        for entry in status.split('\0').filter(|s| s.len() >= 4) {
            let bytes = entry.as_bytes();
            let (x, y) = (bytes[0], bytes[1]);
            let path = &entry[3..];
            if x == b'?' && y == b'?' {
                if scope == SnapshotScope::RemoteChat && temporary_media(path) {
                    continue;
                }
                let reason = if path.ends_with('/') {
                    Some("nested_repo")
                } else if looks_secret(path) {
                    Some("secret")
                } else if fs::symlink_metadata(root.join(path))
                    .is_ok_and(|m| m.len() > MAX_UNTRACKED_BYTES)
                {
                    Some("large")
                } else {
                    None
                };
                match reason {
                    Some(reason) => skipped.push(SkippedFile {
                        path: path.to_owned(),
                        reason: reason.to_owned(),
                    }),
                    None => untracked_add.push(path.to_owned()),
                }
                continue;
            }
            has_staged_or_tracked = true;
            if x == b'U' || y == b'U' || (x == b'A' && y == b'A') || (x == b'D' && y == b'D') {
                needs_full_add_u = true;
                continue;
            }
            let newly_added = (x == b'A' || y == b'A') && y != b'D';
            if newly_added && looks_secret(path) {
                staged_secrets.push(path.to_owned());
                continue;
            }
            // A deletion gives nothing away.
            if hold_secrets && looks_secret(path) && x != b'D' && y != b'D' {
                held_secrets.push(path.to_owned());
                continue;
            }
            if y == b'D' {
                // Remove deleted tracked entries without recursing if a directory replaced the file.
                to_remove.push(path.to_owned());
            } else if y != b' ' {
                tracked_update.push(path.to_owned());
            }
        }

        // Clean working tree (or only skipped untracked files): avoid copying index and spawning add/write-tree.
        if !has_staged_or_tracked && untracked_add.is_empty() {
            return Ok(Snapshot {
                commit: head.clone(),
                tree: head_tree.clone(),
                head: Some(head.clone()),
                branch,
                skipped,
            });
        }

        let index = TempIndex(temp_file("index"));
        if real.is_file() {
            index.copy_from(&real)?;
        }
        let index_path = index.path();
        let env = [("GIT_INDEX_FILE", index_path.as_str())];

        if needs_full_add_u {
            git_with(root, &["add", "-u", "--", "."], &env, None)?;
            // Unmerged states may introduce newly-added secrets; check index against HEAD explicitly.
            let new = git_with(
                root,
                &[
                    "diff-index",
                    "--cached",
                    "--name-only",
                    "--diff-filter=A",
                    "--no-renames",
                    "-z",
                    head,
                ],
                &env,
                None,
            )?;
            for path in nul_list(&new) {
                if looks_secret(&path) && !staged_secrets.contains(&path) {
                    staged_secrets.push(path);
                }
            }
            if hold_secrets {
                let changed = git_with(
                    root,
                    &[
                        "diff-index",
                        "--cached",
                        "--name-only",
                        "--diff-filter=MT",
                        "--no-renames",
                        "-z",
                        head,
                    ],
                    &env,
                    None,
                )?;
                for path in nul_list(&changed) {
                    if looks_secret(&path) && !held_secrets.contains(&path) {
                        held_secrets.push(path);
                    }
                }
            }
        } else if !tracked_update.is_empty() {
            let mut list = tracked_update.join("\0").into_bytes();
            list.push(0);
            git_with(
                root,
                &[
                    "--literal-pathspecs",
                    "add",
                    "-u",
                    "--pathspec-from-file=-",
                    "--pathspec-file-nul",
                ],
                &env,
                Some(&list),
            )?;
        }
        // Remove deleted tracked entries and staged secrets before adding untracked paths
        // so file<->directory replacements never hit an index D/F conflict.
        let mut force_remove = to_remove;
        force_remove.extend(staged_secrets.iter().cloned());
        if !force_remove.is_empty() {
            let mut list = force_remove.join("\0").into_bytes();
            list.push(0);
            git_with(
                root,
                &["update-index", "--force-remove", "-z", "--stdin"],
                &env,
                Some(&list),
            )?;
        }
        if !untracked_add.is_empty() {
            let mut list = untracked_add.join("\0").into_bytes();
            list.push(0);
            git_with(
                root,
                &[
                    "--literal-pathspecs",
                    "add",
                    "--pathspec-from-file=-",
                    "--pathspec-file-nul",
                ],
                &env,
                Some(&list),
            )?;
        }
        if !held_secrets.is_empty() {
            let mut list = held_secrets.join("\0").into_bytes();
            list.push(0);
            git_with(
                root,
                &[
                    "--literal-pathspecs",
                    "reset",
                    "-q",
                    "--pathspec-from-file=-",
                    "--pathspec-file-nul",
                    head,
                ],
                &env,
                Some(&list),
            )?;
        }
        skipped.extend(
            staged_secrets
                .into_iter()
                .chain(held_secrets)
                .map(|path| SkippedFile {
                    path,
                    reason: "secret".to_owned(),
                }),
        );
        let tree = git_with(root, &["write-tree"], &env, None)?
            .trim()
            .to_owned();
        if &tree == head_tree {
            return Ok(Snapshot {
                commit: head.clone(),
                tree,
                head: Some(head.clone()),
                branch,
                skipped,
            });
        }
        if let Some((prev_head, prev_tree, prev_commit)) = reuse_if_same {
            if prev_head == Some(head.as_str()) && prev_tree == tree {
                return Ok(Snapshot {
                    commit: prev_commit.to_owned(),
                    tree,
                    head: Some(head.clone()),
                    branch,
                    skipped,
                });
            }
        }
        let commit = loose_commit(root, &tree, message, Some(head.as_str()))?;
        return Ok(Snapshot {
            commit,
            tree,
            head: Some(head.clone()),
            branch,
            skipped,
        });
    }

    // Fallback for unborn repositories with no commits yet.
    let index = TempIndex(temp_file("index"));
    if real.is_file() {
        index.copy_from(&real)?;
    }
    let index_path = index.path();
    let env = [("GIT_INDEX_FILE", index_path.as_str())];

    let mut skipped = Vec::new();
    let mut add = Vec::new();
    let untracked = git_with(
        root,
        &["ls-files", "-o", "--exclude-standard", "-z"],
        &env,
        None,
    )?;
    for path in nul_list(&untracked) {
        let reason = if path.ends_with('/') {
            Some("nested_repo")
        } else if looks_secret(&path) {
            Some("secret")
        } else if fs::symlink_metadata(root.join(&path))
            .is_ok_and(|m| m.len() > MAX_UNTRACKED_BYTES)
        {
            Some("large")
        } else {
            None
        };
        match reason {
            Some(reason) => skipped.push(SkippedFile {
                path,
                reason: reason.to_owned(),
            }),
            None => add.push(path),
        }
    }
    git_with(root, &["add", "-u", "--", "."], &env, None)?;
    if !add.is_empty() {
        let mut list = add.join("\0").into_bytes();
        list.push(0);
        git_with(
            root,
            &[
                "--literal-pathspecs",
                "add",
                "--pathspec-from-file=-",
                "--pathspec-file-nul",
            ],
            &env,
            Some(&list),
        )?;
    }
    // Somebody may have staged a secret before the first commit.
    let staged = git_with(root, &["ls-files", "-c", "-z"], &env, None)?;
    let staged: Vec<String> = nul_list(&staged)
        .into_iter()
        .filter(|path| looks_secret(path))
        .collect();
    if !staged.is_empty() {
        let mut list = staged.join("\0").into_bytes();
        list.push(0);
        git_with(
            root,
            &["update-index", "--force-remove", "-z", "--stdin"],
            &env,
            Some(&list),
        )?;
        skipped.extend(staged.into_iter().map(|path| SkippedFile {
            path,
            reason: "secret".to_owned(),
        }));
    }
    let tree = git_with(root, &["write-tree"], &env, None)?
        .trim()
        .to_owned();
    let commit = loose_commit(root, &tree, message, None)?;
    Ok(Snapshot {
        commit,
        tree,
        head: None,
        branch,
        skipped,
    })
}

/// Files in `commit` that look like secrets. They are part of the repository, so they travel with it.
pub fn committed_secrets(repo: &Path, commit: &str) -> Vec<String> {
    if !is_commit_id(commit) {
        return Vec::new();
    }
    let all = git(repo, &["ls-tree", "-r", "-z", "--name-only", commit]).unwrap_or_default();
    nul_list(&all)
        .into_iter()
        .filter(|path| looks_secret(path))
        .take(50)
        .collect()
}

/// Files added between `from` and `to` that look like secrets, without scanning the whole tree.
pub fn committed_secrets_added(repo: &Path, from: &str, to: &str) -> Vec<String> {
    if from == to || !is_commit_id(from) || !is_commit_id(to) {
        return Vec::new();
    }
    let added = git_with(
        repo,
        &[
            "diff-tree",
            "-r",
            "-z",
            "--no-renames",
            "--diff-filter=A",
            "--name-only",
            from,
            to,
        ],
        &[],
        None,
    )
    .unwrap_or_default();
    nul_list(&added)
        .into_iter()
        .filter(|path| looks_secret(path))
        .take(50)
        .collect()
}

/// Which of `commits` this repository already has, in the given order.
pub fn known_commits(repo: &Path, commits: &[String]) -> Vec<String> {
    let valid: Vec<&String> = commits.iter().filter(|id| is_commit_id(id)).collect();
    if valid.is_empty() {
        return Vec::new();
    }
    let mut input = String::with_capacity(valid.len() * 52);
    for id in &valid {
        input.push_str(id);
        input.push_str("^{commit}\n");
    }
    let Ok(out) = run(
        repo,
        &["cat-file", "--batch-check=%(objecttype)"],
        &[],
        Some(input.as_bytes()),
    ) else {
        return Vec::new();
    };
    if out.code != 0 {
        return Vec::new();
    }
    let text = String::from_utf8_lossy(&out.stdout);
    valid
        .into_iter()
        .zip(text.lines())
        .filter(|(_, kind)| kind.trim() == "commit")
        .map(|(id, _)| id.clone())
        .collect()
}

/// Recent commits to offer to the other side, so only what it lacks is sent.
pub fn recent_commits(repo: &Path, tip: &str, limit: usize) -> Result<Vec<String>> {
    check_commit(tip)?;
    let mut all = git(repo, &["rev-list", &format!("--max-count={limit}"), tip])?
        .lines()
        .map(str::to_owned)
        .collect::<Vec<_>>();
    // Branch tips and earlier transfers reach further back than the last few commits do.
    if let Ok(refs) = git(
        repo,
        &[
            "for-each-ref",
            "--format=%(objectname)",
            "--count=200",
            "--sort=-creatordate",
            "refs/heads",
            "refs/remotes",
            "refs/clanker",
        ],
    ) {
        let seen: BTreeSet<String> = all.iter().cloned().collect();
        all.extend(
            refs.lines()
                .map(str::to_owned)
                .filter(|id| !seen.contains(id)),
        );
    }
    Ok(all)
}

/// Packs `commits` and everything the receiver lacks. `None`: it already has all of them.
pub fn create_bundle(repo: &Path, commits: &[&str], have: &[String]) -> Result<Option<PathBuf>> {
    incremental_bundle(repo, commits, have, None)
}

/// Uncommitted snapshots are sibling commits. Excluding a sibling commit alone
/// does not make Git walk its tree, so explicitly exclude the confirmed tree too.
pub fn incremental_bundle(
    repo: &Path,
    commits: &[&str],
    have: &[String],
    previous: Option<&str>,
) -> Result<Option<PathBuf>> {
    let have = known_commits(repo, have);
    let mut names = Vec::new();
    for commit in commits {
        check_commit(commit)?;
        if !have.iter().any(|id| id == commit) {
            let name = format!(
                "refs/clanker/outgoing/{}-{}",
                std::process::id(),
                SEQ.fetch_add(1, Ordering::Relaxed)
            );
            names.push((name, *commit));
        }
    }
    if names.is_empty() {
        return Ok(None);
    }
    let mut list = String::new();
    for (name, commit) in &names {
        git(repo, &["update-ref", name, commit])?;
        list.push_str(&format!("{name}\n"));
    }
    let file = temp_file("bundle");
    for id in &have {
        list.push_str(&format!("^{id}\n"));
    }
    if let Some(id) = previous.filter(|id| have.iter().any(|known| known == id)) {
        list.push_str(&format!("^{id}^{{tree}}\n"));
    }
    let made = git_with(
        repo,
        &["bundle", "create", "-q", &file.to_string_lossy(), "--stdin"],
        &[],
        Some(list.as_bytes()),
    );
    for (name, _) in &names {
        let _ = git(repo, &["update-ref", "-d", name]);
    }
    match made {
        Ok(_) => Ok(Some(file)),
        Err(e) => {
            let _ = fs::remove_file(&file);
            if e.0.contains("empty bundle") {
                Ok(None)
            } else {
                Err(e)
            }
        }
    }
}

fn check_ref(name: &str) -> Result<()> {
    let ok = name.starts_with("refs/clanker/")
        && !name.contains("..")
        && !name.contains("//")
        && !name.ends_with('/')
        && !name.ends_with(".lock")
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'/' | b'-' | b'_' | b'.'));
    if ok {
        Ok(())
    } else {
        fail("Refusing to write a Git reference outside refs/clanker/.")
    }
}

/// Unpacks a bundle (when there is one) and points `ref_name` at `commit`.
pub fn import_bundle(
    repo: &Path,
    bundle: Option<&Path>,
    commit: &str,
    ref_name: &str,
) -> Result<()> {
    check_commit(commit)?;
    check_ref(ref_name)?;
    if let Some(file) = bundle {
        git(repo, &["bundle", "unbundle", &file.to_string_lossy()])?;
    }
    if known_commits(repo, &[commit.to_owned()]).is_empty() {
        return fail("The transfer is incomplete: the expected commit did not arrive.");
    }
    git(repo, &["update-ref", ref_name, commit]).map(|_| ())
}

pub fn resolve_ref(repo: &Path, name: &str) -> Result<String> {
    check_ref(name)?;
    git(
        repo,
        &["rev-parse", "--verify", "-q", &format!("{name}^{{commit}}")],
    )
}

pub fn delete_ref(repo: &Path, name: &str) -> Result<()> {
    check_ref(name)?;
    git(repo, &["update-ref", "-d", name]).map(|_| ())
}

/// Removes every reference of a chat and its branch. Its objects go with the next [`pack`].
pub fn forget_chat(repo: &Path, chat_id: &str, branch: &str) -> Result<()> {
    let space = format!("refs/clanker/{chat_id}/");
    check_ref(&format!("{space}result"))?;
    if !is_branch_name(repo, branch) {
        return fail("That is not a valid branch name.");
    }
    let branch = format!("refs/heads/{branch}");
    let names = git(
        repo,
        &["for-each-ref", "--format=%(refname)", &space, &branch],
    )?;
    for name in names
        .lines()
        .filter(|n| n.starts_with(&space) || *n == branch)
    {
        git(repo, &["update-ref", "-d", name])?;
    }
    Ok(())
}

/// Whether anything still needs this repository. Copies from before a turn are no reason to keep it.
pub fn has_refs(repo: &Path) -> bool {
    git(repo, &["for-each-ref", "--format=%(refname)"]).is_ok_and(|refs| {
        refs.lines()
            .any(|name| !name.starts_with("refs/clanker/kept/"))
    })
}

/// The commit a transferred state stands on: the state itself when there was nothing uncommitted.
pub fn stands_on(repo: &Path, commit: &str) -> Option<String> {
    let message = commit_message(repo, commit).ok()?;
    if message.trim() == "Clanker: result" {
        first_parent(repo, commit)
    } else {
        Some(commit.to_owned())
    }
}

/// Whether `commit` and what is checked out here are two lines of work: neither one continues the other.
pub fn is_apart(root: &Path, commit: &str) -> bool {
    let within = |old: &str, new: &str| git_ok(root, &["merge-base", "--is-ancestor", old, new]);
    head_commit(root).is_some_and(|head| !within(commit, &head) && !within(&head, commit))
}

/// Puts the objects of a repository together and drops those nothing refers to. Newer ones than a day stay: an agent
/// in another worktree, or a transfer, may just have written them and not named them yet.
pub fn pack(repo: &Path) -> Result<()> {
    git(repo, &["gc", "-q", "--prune=1.day.ago"]).map(|_| ())
}

/// Everything a repository has in one file, all references included.
pub fn bundle_everything(repo: &Path, file: &Path) -> Result<()> {
    git(
        repo,
        &["bundle", "create", "-q", &file.to_string_lossy(), "--all"],
    )
    .map(|_| ())
}

/// Fills an empty repository from a file made by [`bundle_everything`].
pub fn take_everything(repo: &Path, file: &Path) -> Result<()> {
    git(
        repo,
        &["fetch", "-q", &file.to_string_lossy(), "+refs/*:refs/*"],
    )
    .map(|_| ())
}

pub fn ensure_bare_repo(path: &Path) -> Result<()> {
    if path.join("HEAD").is_file() {
        return split_settings(path);
    }
    fs::create_dir_all(path)
        .map_err(|e| CodeError(format!("cannot create {}: {e}", path.display())))?;
    git(path, &["init", "-q", "--bare", "."])?;
    // Snapshots hang under refs/clanker only; an automatic clean-up must not drop one in use.
    git(path, &["config", "gc.auto", "0"])?;
    git(path, &["config", "core.longpaths", "true"])?;
    split_settings(path)
}

/// Lets every worktree of the hub's copy have settings of its own.
fn split_settings(repo: &Path) -> Result<()> {
    if git(repo, &["config", "--get", "extensions.worktreeConfig"]).is_ok_and(|v| v == "true") {
        return Ok(());
    }
    git(repo, &["config", "extensions.worktreeConfig", "true"])?;
    // Left where it is, this would count for the worktrees too.
    git(repo, &["config", "--worktree", "core.bare", "true"])?;
    for key in [
        "core.bare",
        "user.name",
        "user.email",
        "remote.origin.url",
        "remote.origin.fetch",
    ] {
        let _ = git(repo, &["config", "--local", "--unset-all", key]);
    }
    Ok(())
}

/// Commit identity and origin for work done in a chat's worktree. A password inside the URL stays home.
///
/// They count for this worktree only: a project and its fork begin with the same commit and share one copy
/// here, and a push must not end up in the other one.
pub fn configure_worktree(
    dir: &Path,
    name: Option<&str>,
    email: Option<&str>,
    origin: Option<&str>,
) {
    let clean = |s: Option<&str>| {
        s.map(str::trim)
            .filter(|s| !s.is_empty() && !s.starts_with('-') && !s.contains(['\n', '\r', '\0']))
            .map(str::to_owned)
    };
    let set = |key: &str, value: Option<String>| {
        let _ = match value {
            Some(value) => git(dir, &["config", "--worktree", key, &value]),
            None => git(dir, &["config", "--worktree", "--unset-all", key]),
        };
    };
    set("user.name", clean(name));
    set("user.email", clean(email));
    let origin = clean(origin).and_then(|v| public_remote(&v));
    let fetch = origin
        .is_some()
        .then(|| "+refs/heads/*:refs/remotes/origin/*".to_owned());
    set("remote.origin.url", origin);
    set("remote.origin.fetch", fetch);
}

/// Only addresses that mean the same thing on another computer, without the login part.
pub fn public_remote(url: &str) -> Option<String> {
    // A token can also stand behind the path.
    let url = url.split(['?', '#']).next().unwrap_or(url);
    if let Some((scheme, rest)) = url.split_once("://") {
        if !matches!(scheme, "https" | "ssh" | "git" | "http") {
            return None;
        }
        let (authority, path) = rest.split_once('/')?;
        let host = authority.rsplit('@').next()?;
        let user = (scheme == "ssh")
            .then(|| authority.rsplit_once('@'))
            .flatten()
            .and_then(|(u, _)| u.split(':').next())
            .map(|u| format!("{u}@"))
            .unwrap_or_default();
        return Some(format!("{scheme}://{user}{host}/{path}"));
    }
    // git@host:owner/repo.git, but not C:\repo or a local path
    let (left, right) = url.split_once(':')?;
    (left.contains('@') && !left.contains(['/', '\\']) && !right.starts_with('\\'))
        .then(|| url.to_owned())
}

/// `owner/name` when `url` is a repository on GitHub.
pub fn github_repo(url: &str) -> Option<String> {
    let url = url.split_once("://").map_or(url, |(_, rest)| rest);
    let host_end = url.find(['/', ':'])?;
    let host = url[..host_end].rsplit('@').next()?.to_ascii_lowercase();
    if !matches!(host.as_str(), "github.com" | "www.github.com") {
        return None;
    }
    let path = url[host_end + 1..].trim_end_matches('/');
    let path = path.strip_suffix(".git").unwrap_or(path);
    let (owner, name) = path.split_once('/')?;
    let plain = |s: &str| {
        !s.is_empty()
            && !s.starts_with('-')
            && s.bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
    };
    (plain(owner) && plain(name)).then(|| format!("{owner}/{name}"))
}

/// Where a repository comes from, whatever way of writing its address was used. A fork has another one.
pub fn origin_key(url: &str) -> String {
    let rest = url.split_once("://").map_or(url, |(_, rest)| rest);
    let rest = rest.split_once('@').map_or(rest, |(_, rest)| rest);
    let rest = rest.trim_end_matches('/');
    rest.strip_suffix(".git")
        .unwrap_or(rest)
        .replacen(':', "/", 1)
        .to_ascii_lowercase()
}

/// Tests point this at a folder that plays GitHub.
const GITHUB_ENV: &str = "CLANKER_GITHUB";

/// Whether everybody can read a repository on GitHub: asked without any sign-in and without the person's own
/// settings, which may lead elsewhere. `None` when GitHub cannot be reached.
pub fn is_public_on_github(repo: &str) -> Option<bool> {
    let base = std::env::var(GITHUB_ENV).unwrap_or_else(|_| "https://github.com".into());
    let nothing = if cfg!(windows) { "NUL" } else { "/dev/null" };
    let env = [
        ("GIT_CONFIG_GLOBAL", nothing),
        ("GIT_CONFIG_NOSYSTEM", "1"),
        ("GIT_ASKPASS", ""),
        ("SSH_ASKPASS", ""),
        QUIET[0],
        QUIET[1],
    ];
    let url = format!("{base}/{repo}.git");
    let asked = run(
        &std::env::temp_dir(),
        &["ls-remote", &url, "HEAD"],
        &env,
        None,
    )
    .ok()?;
    if asked.code == 0 {
        return Some(true);
    }
    // GitHub asks for a sign-in when a repository is private or does not exist.
    [
        "could not read Username",
        "Authentication failed",
        "not found",
    ]
    .iter()
    .any(|sign| asked.stderr.contains(sign))
    .then_some(false)
}

pub fn is_branch_name(repo: &Path, name: &str) -> bool {
    !name.starts_with('-') && git_ok(repo, &["check-ref-format", "--branch", name])
}

/// Asks `origin` which commit a branch, or `HEAD`, is at. `None` when there is no such branch.
pub fn remote_tip(repo: &Path, branch: Option<&str>) -> Result<Option<String>> {
    // `ls-remote` reads `*` as "any branch"; no branch can be called that.
    if branch.is_some_and(|b| !is_branch_name(repo, b)) {
        return fail("That is not a valid branch name.");
    }
    let name = branch.map_or_else(|| "HEAD".to_owned(), |b| format!("refs/heads/{b}"));
    let text = git_with(repo, &["ls-remote", "origin", &name], &QUIET, None)?;
    Ok(text
        .split_whitespace()
        .next()
        .filter(|id| is_commit_id(id))
        .map(str::to_owned))
}

/// Returns `(pushed, on_default_branch)` for `commit` using what this repository knows locally.
pub fn push_status(repo: &Path, commit: &str) -> (bool, bool) {
    if !is_commit_id(commit) {
        return (false, false);
    }
    let Ok(raw) = git_with(
        repo,
        &[
            "for-each-ref",
            "--format=%(refname) %(symref)",
            &format!("--contains={commit}"),
            "refs/remotes/origin/",
        ],
        &[],
        None,
    ) else {
        return (false, false);
    };
    let mut pushed = false;
    let mut has_origin_head_match = false;
    for line in raw.lines() {
        let name = line.split_whitespace().next().unwrap_or("");
        if name.is_empty() {
            continue;
        }
        pushed = true;
        if name == "refs/remotes/origin/HEAD" {
            has_origin_head_match = true;
        }
    }
    if !pushed {
        return (false, false);
    }
    if has_origin_head_match {
        return (true, true);
    }
    // Only check whether origin/HEAD exists at all if we matched another remote ref.
    let has_origin_head = git_ok(
        repo,
        &["rev-parse", "-q", "--verify", "refs/remotes/origin/HEAD"],
    );
    (true, !has_origin_head)
}

/// Whether `commit` is part of a branch that was pushed to (or fetched from) `origin`; with `main_only`, of its
/// default branch. Uses what this repository knows, without asking the network.
pub fn is_pushed(repo: &Path, commit: &str, main_only: bool) -> bool {
    let (pushed, on_default) = push_status(repo, commit);
    if main_only {
        on_default
    } else {
        pushed
    }
}

/// Never opens a window to ask for a password.
const QUIET: [(&str, &str); 2] = [
    ("SSH_ASKPASS_REQUIRE", "never"),
    ("GCM_INTERACTIVE", "never"),
];

/// Branches on `origin` that are exactly at `commit`.
pub fn remote_branches_at(repo: &Path, commit: &str) -> Result<Vec<String>> {
    check_commit(commit)?;
    let text = git_with(repo, &["ls-remote", "--heads", "origin"], &QUIET, None)?;
    Ok(text
        .lines()
        .filter_map(|line| line.split_once('\t'))
        .filter(|(id, _)| *id == commit)
        .filter_map(|(_, name)| name.strip_prefix("refs/heads/"))
        .map(str::to_owned)
        .collect())
}

/// Gets one branch, or `HEAD`, from `origin` into `ref_name` and returns its commit.
pub fn fetch_tip(repo: &Path, branch: Option<&str>, ref_name: &str) -> Result<String> {
    check_ref(ref_name)?;
    let from = match branch {
        Some(branch) if is_branch_name(repo, branch) => {
            format!("refs/heads/{branch}")
        }
        Some(_) => return fail("That is not a valid branch name."),
        None => "HEAD".to_owned(),
    };
    git_with(
        repo,
        &[
            "fetch",
            "-q",
            "--no-tags",
            "--no-recurse-submodules",
            "--no-write-fetch-head",
            "origin",
            &format!("+{from}:{ref_name}"),
        ],
        &QUIET,
        None,
    )?;
    resolve_ref(repo, ref_name)
}

pub fn commit_message(repo: &Path, commit: &str) -> Result<String> {
    check_commit(commit)?;
    git(repo, &["show", "-s", "--format=%B", commit])
}

/// Where two lines of work parted.
pub fn merge_base(repo: &Path, a: &str, b: &str) -> Option<String> {
    (is_commit_id(a) && is_commit_id(b))
        .then(|| git(repo, &["merge-base", a, b]).ok())
        .flatten()
        .filter(|id| is_commit_id(id))
}

pub fn first_parent(repo: &Path, commit: &str) -> Option<String> {
    is_commit_id(commit)
        .then(|| {
            git(
                repo,
                &["rev-parse", "--verify", "-q", &format!("{commit}^1")],
            )
            .ok()
        })
        .flatten()
        .filter(|id| is_commit_id(id))
}

/// The options that make a patch prove itself, see [`commit_from_patch`].
pub const PATCH_OPTIONS: &str =
    "--no-color --no-ext-diff --no-textconv --no-renames --src-prefix=a/ --dst-prefix=b/ --full-index";

/// Turns a patch that somebody passed on as text into a commit on `base`.
///
/// Every file header in the patch carries the full hashes of the file before and after. They have to come out
/// the same here, so a patch with even one wrong or missing character is refused.
pub fn commit_from_patch(repo: &Path, base: &str, patch: &str) -> Result<String> {
    check_commit(base)?;
    let index = TempIndex(temp_file("index"));
    let index_path = index.path();
    let env = [("GIT_INDEX_FILE", index_path.as_str())];
    git_with(repo, &["read-tree", base], &env, None)?;
    let mut patch = patch.trim_matches(['\r', '\n']).to_owned();
    patch.push('\n');
    git_with(
        repo,
        &["apply", "--cached", "--whitespace=nowarn", "-"],
        &env,
        Some(patch.as_bytes()),
    )?;
    let tree = git_with(repo, &["write-tree"], &env, None)?
        .trim()
        .to_owned();
    let mut args = vec!["diff"];
    args.extend(PATCH_OPTIONS.split(' '));
    args.extend([base, &tree]);
    let made = git_with(repo, &args, &[], None)?;
    if patch_heads(&made) != patch_heads(&patch) {
        return fail("The changes did not arrive intact.");
    }
    loose_commit(repo, &tree, "Clanker: changes from the cloud", Some(base))
}

/// The files of a patch with their hashes before and after.
fn patch_heads(patch: &str) -> BTreeSet<String> {
    let mut heads = BTreeSet::new();
    let mut file = "";
    for line in patch.lines() {
        if line.starts_with("diff --git ") {
            file = line;
            heads.insert(line.to_owned());
        } else if let Some(hashes) = line.strip_prefix("index ") {
            // The file mode after the hashes is left out by some versions of Git.
            heads.insert(format!("{file} {}", hashes.split(' ').next().unwrap_or("")));
        }
    }
    heads
}

pub struct RepoIdentity {
    pub name: Option<String>,
    pub email: Option<String>,
    pub origin: Option<String>,
}

pub fn read_identity(repo: &Path) -> RepoIdentity {
    let mut identity = RepoIdentity {
        name: None,
        email: None,
        origin: None,
    };
    let Ok(out) = run(
        repo,
        &[
            "config",
            "--get-regexp",
            "-z",
            r"^(user\.name|user\.email|remote\.origin\.url)$",
        ],
        &[],
        None,
    ) else {
        return identity;
    };
    if out.code != 0 {
        return identity;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    for entry in text.split('\0').filter(|s| !s.is_empty()) {
        let Some((key, value)) = entry.split_once('\n') else {
            continue;
        };
        let value = value.trim();
        let val = (!value.is_empty()).then(|| value.to_owned());
        match key {
            "user.name" => identity.name = val,
            "user.email" => identity.email = val,
            "remote.origin.url" => identity.origin = val.and_then(|u| public_remote(&u)),
            _ => {}
        }
    }
    identity
}

/// Checks `snapshot` out into its own folder on a new branch at `head`, so uncommitted work shows up
/// as uncommitted there too. An existing worktree is left alone: an agent may have work in it.
pub fn prepare_worktree(
    repo: &Path,
    dir: &Path,
    branch: &str,
    snapshot: &str,
    head: Option<&str>,
) -> Result<bool> {
    check_commit(snapshot)?;
    if dir.join(".git").exists() {
        return Ok(false);
    }
    if !is_branch_name(repo, branch) {
        return fail("That is not a valid branch name.");
    }
    if let Some(parent) = dir.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| CodeError(format!("cannot create {}: {e}", parent.display())))?;
    }
    let _ = git(repo, &["worktree", "prune"]);
    let path = git_path(dir);
    git(
        repo,
        &["worktree", "add", "-q", "-B", branch, &path, snapshot],
    )?;
    if let Some(head) = head.filter(|h| *h != snapshot) {
        check_commit(head)?;
        git(dir, &["reset", "-q", "--mixed", head])?;
        // `reset` leaves new files untracked, exactly as they were on the sending computer.
    }
    Ok(true)
}

/// Git for Windows does not create a worktree at a verbatim path (`\\?\C:\…`), which is what `canonicalize` returns.
fn git_path(dir: &Path) -> String {
    let path = dir.to_string_lossy();
    match path.strip_prefix(r"\\?\UNC\") {
        Some(share) => format!(r"\\{share}"),
        None => path.strip_prefix(r"\\?\").unwrap_or(&path).to_owned(),
    }
}

pub fn remove_worktree(repo: &Path, dir: &Path) -> Result<()> {
    if dir.exists() {
        git(repo, &["worktree", "remove", "--force", &git_path(dir)])?;
    }
    git(repo, &["worktree", "prune"]).map(|_| ())
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileChange {
    pub path: String,
    /// `added`, `modified` or `deleted`.
    pub status: String,
    /// `None` for binary files.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub added: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub removed: Option<u64>,
}

pub fn changes(repo: &Path, from: &str, to: &str) -> Result<Vec<FileChange>> {
    check_commit(from)?;
    check_commit(to)?;
    if from == to {
        return Ok(Vec::new());
    }
    let raw = git_with(
        repo,
        &[
            "diff-tree",
            "-r",
            "-z",
            "--no-renames",
            "--raw",
            "--numstat",
            from,
            to,
        ],
        &[],
        None,
    )?;
    let mut statuses: Vec<(&str, &str)> = Vec::new();
    let mut counts: BTreeMap<&str, (Option<u64>, Option<u64>)> = BTreeMap::new();
    let mut tokens = raw.split('\0').filter(|s| !s.is_empty());
    while let Some(token) = tokens.next() {
        if let Some(meta) = token.strip_prefix(':') {
            let status = meta.rsplit(' ').next().unwrap_or("M");
            if let Some(path) = tokens.next() {
                statuses.push((status, path));
            }
        } else {
            let mut cols = token.splitn(3, '\t');
            if let (Some(a), Some(r), Some(path)) = (cols.next(), cols.next(), cols.next()) {
                counts.insert(path, (a.parse().ok(), r.parse().ok()));
            }
        }
    }
    Ok(statuses
        .into_iter()
        .map(|(status, path)| {
            let (added, removed) = counts.get(path).copied().unwrap_or((None, None));
            FileChange {
                path: path.to_owned(),
                status: match status {
                    "A" => "added",
                    "D" => "deleted",
                    _ => "modified",
                }
                .to_owned(),
                added,
                removed,
            }
        })
        .collect())
}

pub fn diff_text(repo: &Path, from: &str, to: &str, max_bytes: usize) -> Result<(String, bool)> {
    check_commit(from)?;
    check_commit(to)?;
    let mut text = git_with(
        repo,
        &[
            "diff",
            "--no-color",
            "--no-ext-diff",
            "--no-textconv",
            from,
            to,
        ],
        &[],
        None,
    )?;
    let truncated = text.len() > max_bytes;
    if truncated {
        let mut cut = max_bytes;
        while !text.is_char_boundary(cut) {
            cut -= 1;
        }
        text.truncate(cut);
    }
    Ok((text, truncated))
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplyOutcome {
    pub applied: bool,
    #[serde(default)]
    pub changed: Vec<FileChange>,
    /// Files changed in both places in ways that don't fit together. Unless `applied`, nothing was written.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub conflicts: Vec<String>,
    /// What [`undo_apply`] needs to take it back.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub undo: Option<String>,
}

/// A commit that belongs to no branch.
fn loose_commit(root: &Path, tree: &str, message: &str, parent: Option<&str>) -> Result<String> {
    let mut args = vec!["commit-tree", tree, "-m", message];
    if let Some(parent) = parent {
        args.extend(["-p", parent]);
    }
    let env = [
        ("GIT_AUTHOR_NAME", "Clanker"),
        ("GIT_AUTHOR_EMAIL", "clanker@localhost"),
        ("GIT_COMMITTER_NAME", "Clanker"),
        ("GIT_COMMITTER_EMAIL", "clanker@localhost"),
    ];
    Ok(git_with(root, &args, &env, None)?.trim().to_owned())
}

/// Git ends with this when it does not know an option.
const USAGE_ERROR: i32 = 129;

fn merge_from_commits(
    root: &Path,
    [base, ours, theirs]: [&str; 3],
    merge: &dyn Fn(&[&str]) -> Result<Output>,
) -> Result<Output> {
    let base = loose_commit(root, base, "Clanker: base", None)?;
    let ours = loose_commit(root, ours, "Clanker: ours", Some(&base))?;
    let theirs = loose_commit(root, theirs, "Clanker: theirs", Some(&base))?;
    merge(&[&ours, &theirs])
}

/// `ours` with the changes between `base` and `theirs`, as a tree. Files that don't fit together are
/// listed; the tree has them with conflict marks (a binary file stays as in `ours`).
fn merged_tree(root: &Path, base: &str, ours: &str, theirs: &str) -> Result<(String, Vec<String>)> {
    let raw = git_with(
        root,
        &[
            "rev-parse",
            &format!("{base}^{{tree}}"),
            &format!("{ours}^{{tree}}"),
            &format!("{theirs}^{{tree}}"),
        ],
        &[],
        None,
    )?;
    let mut trees = raw.lines().map(str::trim);
    let base_tree = trees.next().unwrap_or("");
    let ours_tree = trees.next().unwrap_or("");
    let theirs_tree = trees.next().unwrap_or("");
    if base_tree == ours_tree {
        return Ok((theirs_tree.to_owned(), Vec::new())); // the usual case, and one an older Git can do too
    }
    let merge = |sides: &[&str]| {
        let args = [
            "merge-tree",
            "--write-tree",
            "--name-only",
            "--no-messages",
            "-z",
        ];
        run(root, &[&args[..], sides].concat(), &[], None)
    };
    let mut out = merge(&[&format!("--merge-base={base}"), ours, theirs])?;
    if out.code == USAGE_ERROR {
        // Git 2.38 and 2.39 cannot be told the base, but find it when both sides come from the same commit.
        out = merge_from_commits(root, [base_tree, ours_tree, theirs_tree], &merge)?;
    }
    if out.code == USAGE_ERROR {
        return fail(
            "Git on this computer is too old to combine changes. It needs version 2.38 or newer.",
        );
    }
    let text = String::from_utf8_lossy(&out.stdout).into_owned();
    let mut fields = nul_list(&text).into_iter();
    let tree = fields.next().unwrap_or_default().trim().to_owned();
    match out.code {
        0 => Ok((tree, Vec::new())),
        1 => {
            let conflicts: BTreeSet<String> = fields.collect();
            Ok((tree, conflicts.into_iter().collect()))
        }
        _ => fail(format!("Git could not combine the changes: {}", out.stderr)),
    }
}

/// Only one change of a folder at a time.
fn folder_lock(root: &Path) -> Arc<Mutex<()>> {
    static LOCKS: Mutex<BTreeMap<PathBuf, Arc<Mutex<()>>>> = Mutex::new(BTreeMap::new());
    let mut locks = LOCKS.lock().unwrap_or_else(PoisonError::into_inner);
    Arc::clone(locks.entry(root.to_path_buf()).or_default())
}

/// Brings the changes between `base` and `result` into the folder, keeping edits made here meanwhile.
///
/// All or nothing: one conflicting file means no file is written. With `marks` the files that conflict
/// are written too, with the usual conflict marks in them, and listed in the outcome.
///
/// `undo_ref` then names the folder as it is afterwards, with the folder as it was before as parent. It is
/// there before the first file changes, so a computer that goes off halfway can still take all of it back.
pub fn apply_result(
    dir: &Path,
    base: &str,
    result: &str,
    undo_ref: &str,
    marks: bool,
) -> Result<ApplyOutcome> {
    let root = repo_root(dir)?;
    apply_result_in_root(&root, base, result, undo_ref, marks)
}

/// Same as [`apply_result`], when the caller already resolved `root` via [`repo_root`].
pub fn apply_result_in_root(
    root: &Path,
    base: &str,
    result: &str,
    undo_ref: &str,
    marks: bool,
) -> Result<ApplyOutcome> {
    apply_inner(root, base, result, undo_ref, marks, None)
}

fn apply_inner(
    root: &Path,
    base: &str,
    result: &str,
    undo_ref: &str,
    marks: bool,
    verified: Option<&Snapshot>,
) -> Result<ApplyOutcome> {
    check_commit(base)?;
    check_commit(result)?;
    check_ref(undo_ref)?;
    let guard = folder_lock(root);
    let _guard = guard.lock().unwrap_or_else(PoisonError::into_inner);
    let earlier = resolve_ref(root, undo_ref).ok();
    let mut here = snapshot_in_root(root, "Clanker: folder before remote changes")?;
    for _ in 0..APPLY_TRIES {
        let (merged, conflicts) = if let Some(expected) = verified {
            if expected.head != here.head || expected.tree != here.tree {
                return fail(
                    "Local files changed during verification. Bring the changes here again.",
                );
            }
            (result.to_owned(), Vec::new())
        } else {
            merged_tree(root, base, &here.commit, result)?
        };
        if !conflicts.is_empty() && !marks {
            return Ok(in_the_way(conflicts));
        }
        let changed = changes(root, &here.tree, &merged)?;
        let blocked = blocked_by_other_files(root, &merged, &changed);
        if !blocked.is_empty() {
            return Ok(in_the_way(blocked));
        }
        if changed.is_empty() {
            return Ok(ApplyOutcome {
                applied: true,
                changed,
                conflicts,
                undo: None,
            });
        }
        let after = loose_commit(
            root,
            &merged,
            "Clanker: folder after remote changes",
            Some(&here.commit),
        )?;
        git(root, &["update-ref", undo_ref, &after])?;
        let done = still_the_same(root, &here).and_then(|newer| match newer {
            Some(newer) => Ok(Some(newer)),
            None => write_or_restore(root, &here, &merged, &changed).map(|()| None),
        });
        match done {
            Ok(None) => {
                return Ok(ApplyOutcome {
                    applied: true,
                    changed,
                    conflicts,
                    undo: Some(after),
                });
            }
            other => {
                // Nothing of it is in the folder, so there is nothing to undo either.
                let _ = match &earlier {
                    Some(earlier) => git(root, &["update-ref", undo_ref, earlier]).map(|_| ()),
                    None => delete_ref(root, undo_ref),
                };
                if let Some(newer) = other? {
                    here = newer;
                }
            }
        }
    }
    fail("Files in this folder keep changing. Try again when nothing is writing to it.")
}

/// Takes back what [`apply_result`] changed and keeps everything edited since. A file that was edited in
/// the same place since then is a conflict, and nothing is written.
pub fn undo_apply(dir: &Path, applied: &str) -> Result<ApplyOutcome> {
    let root = repo_root(dir)?;
    undo_apply_in_root(&root, applied)
}

/// Same as [`undo_apply`], when the caller already resolved `root` via [`repo_root`].
pub fn undo_apply_in_root(root: &Path, applied: &str) -> Result<ApplyOutcome> {
    check_commit(applied)?;
    let guard = folder_lock(root);
    let _guard = guard.lock().unwrap_or_else(PoisonError::into_inner);
    let before = git(root, &["rev-parse", "--verify", &format!("{applied}^1")])?;
    let mut here = snapshot_in_root(root, "Clanker: folder before undo")?;
    for _ in 0..APPLY_TRIES {
        let (tree, conflicts) = merged_tree(root, applied, &here.commit, &before)?;
        if !conflicts.is_empty() {
            return Ok(in_the_way(conflicts));
        }
        let changed = changes(root, &here.tree, &tree)?;
        let blocked = blocked_by_other_files(root, &tree, &changed);
        if !blocked.is_empty() {
            return Ok(in_the_way(blocked));
        }
        if let Some(newer) = still_the_same(root, &here)? {
            here = newer;
            continue;
        }
        write_or_restore(root, &here, &tree, &changed)?;
        return Ok(ApplyOutcome {
            applied: true,
            changed,
            conflicts: Vec::new(),
            undo: None,
        });
    }
    fail("Files in this folder keep changing. Try again when nothing is writing to it.")
}

fn in_the_way(conflicts: Vec<String>) -> ApplyOutcome {
    ApplyOutcome {
        applied: false,
        changed: Vec::new(),
        conflicts,
        undo: None,
    }
}

/// Whether nothing stands at `path`, or only a folder whose files all go.
fn gives_way(root: &Path, path: &str, gone: &BTreeSet<&str>) -> bool {
    let at = root.join(path);
    match fs::symlink_metadata(&at) {
        Err(_) => true,
        Ok(meta) if meta.is_dir() => fs::read_dir(&at).is_ok_and(|entries| {
            entries.flatten().all(|entry| {
                let name = entry.file_name();
                let inside = format!("{path}/{}", name.to_string_lossy());
                gone.contains(inside.as_str())
                    || (entry.file_type().is_ok_and(|t| t.is_dir())
                        && gives_way(root, &inside, gone))
            })
        }),
        Ok(_) => false,
    }
}

/// Whether the file at `path` already has the content it has in `tree`.
fn came_in_already(root: &Path, tree: &str, path: &str) -> bool {
    fs::symlink_metadata(root.join(path)).is_ok_and(|m| m.is_file())
        && git(root, &["hash-object", "--", path]).is_ok_and(|here| {
            git(root, &["rev-parse", "--verify", &format!("{tree}:{path}")])
                .is_ok_and(|there| here == there)
        })
}

/// A new file must not replace one that the snapshot left out (ignored, secret or too large), unless both are
/// the same: a computer that went off after writing it, but before noting so, finds its own file there.
fn blocked_by_other_files(root: &Path, tree: &str, changed: &[FileChange]) -> Vec<String> {
    let gone: BTreeSet<&str> = changed
        .iter()
        .filter(|c| c.status == "deleted")
        .map(|c| c.path.as_str())
        .collect();
    let mut blocked = BTreeSet::new();
    for change in changed.iter().filter(|c| c.status == "added") {
        if !gives_way(root, &change.path, &gone) && !came_in_already(root, tree, &change.path) {
            blocked.insert(change.path.clone());
        }
        // Git would also clear away a file that stands where a folder has to be.
        for (end, _) in change.path.match_indices('/') {
            let folder = &change.path[..end];
            let other = fs::symlink_metadata(root.join(folder)).is_ok_and(|m| !m.is_dir());
            if other && !gone.contains(folder) {
                blocked.insert(folder.to_owned());
            }
        }
    }
    blocked.into_iter().collect()
}

/// `None` when nobody saved a file since `here` was taken, otherwise the folder as it is now.
fn still_the_same(root: &Path, here: &Snapshot) -> Result<Option<Snapshot>> {
    let now = snapshot_inner(
        root,
        "Clanker: folder before remote changes",
        Some((here.head.as_deref(), &here.tree, &here.commit)),
        SnapshotScope::Local,
    )?;
    Ok((now.tree != here.tree || now.head != here.head).then_some(now))
}

/// Changes the files from `here` to `tree`. When that breaks off, they go back to how they were.
fn write_or_restore(
    root: &Path,
    here: &Snapshot,
    tree: &str,
    changed: &[FileChange],
) -> Result<()> {
    let Err(problem) = write_files(root, tree, changed) else {
        return Ok(());
    };
    // Only what did change: a file that could not be written cannot be written back either.
    let back = snapshot(root, "Clanker: folder after a problem")
        .and_then(|now| changes(root, &now.tree, &here.tree))
        .map(|all| {
            let ours: BTreeSet<&str> = changed.iter().map(|c| c.path.as_str()).collect();
            all.into_iter()
                .filter(|c| ours.contains(c.path.as_str()))
                .collect::<Vec<_>>()
        })
        .and_then(|back| write_files(root, &here.tree, &back));
    match back {
        Ok(()) => fail(format!("{problem} Nothing was changed.")),
        Err(e) => fail(format!(
            "{problem} Some files were changed already and could not be put back: {e} The folder as it was is kept as commit {}.",
            here.commit
        )),
    }
}

fn write_files(root: &Path, tree: &str, changed: &[FileChange]) -> Result<()> {
    for change in changed.iter().filter(|c| c.status == "deleted") {
        let rel = Path::new(&change.path);
        if rel.components().any(|c| !matches!(c, Component::Normal(_))) {
            return fail("Refusing a path outside the project.");
        }
        // Through a link the file would be one somewhere else.
        let linked = rel
            .ancestors()
            .skip(1)
            .filter(|p| !p.as_os_str().is_empty())
            .any(|p| fs::symlink_metadata(root.join(p)).is_ok_and(|m| m.is_symlink()));
        if linked {
            return fail(format!(
                "Refusing to delete {} through a link.",
                change.path
            ));
        }
        fs::remove_file(root.join(rel))
            .map_err(|e| CodeError(format!("Cannot remove {}: {e}.", change.path)))?;
        // Git does not keep empty folders, so neither does this.
        let mut parent = rel.parent();
        while let Some(dir) = parent.filter(|p| !p.as_os_str().is_empty()) {
            if fs::remove_dir(root.join(dir)).is_err() {
                break;
            }
            parent = dir.parent();
        }
    }
    let write: Vec<&str> = changed
        .iter()
        .filter(|c| c.status != "deleted")
        .map(|c| c.path.as_str())
        .collect();
    if write.is_empty() {
        return Ok(());
    }
    let index = TempIndex(temp_file("index"));
    let index_path = index.path();
    let env = [("GIT_INDEX_FILE", index_path.as_str())];
    git_with(root, &["read-tree", tree], &env, None)?;
    let mut list = write.join("\0").into_bytes();
    list.push(0);
    // checkout-index applies line-ending settings and refuses to write through a symlinked folder.
    git_with(
        root,
        &["checkout-index", "-f", "-z", "--stdin"],
        &env,
        Some(&list),
    )
    .map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Dir(PathBuf);
    impl Dir {
        fn new(label: &str) -> Self {
            let dir = temp_file(label);
            fs::create_dir_all(&dir).unwrap();
            Self(fs::canonicalize(dir).unwrap())
        }
        fn write(&self, path: &str, text: &str) {
            let file = self.0.join(path);
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(file, text).unwrap();
        }
        fn read(&self, path: &str) -> String {
            fs::read_to_string(self.0.join(path)).unwrap()
        }
        fn has(&self, path: &str) -> bool {
            self.0.join(path).exists()
        }
    }
    impl Drop for Dir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn a_patch_passed_on_as_text_has_to_prove_itself() {
        let dir = laptop();
        let repo = &dir.0;
        let base = git(repo, &["rev-parse", "HEAD"]).unwrap();
        dir.write("new.txt", "one\ntwo  \nüber\n");
        git(repo, &["add", "-A"]).unwrap();
        let mut args = vec!["diff"];
        args.extend(PATCH_OPTIONS.split(' '));
        args.push(&base);
        let patch = git_with(repo, &args, &[], None).unwrap();
        let commit = commit_from_patch(repo, &base, &patch).unwrap();
        assert_eq!(
            git(repo, &["show", &format!("{commit}:new.txt")]).unwrap(),
            "one\ntwo  \nüber"
        );
        let trimmed = patch.replace("two  ", "two");
        assert!(
            commit_from_patch(repo, &base, &trimmed).is_err(),
            "lost spaces"
        );
        let other = patch.replace("über", "ueber");
        assert!(
            commit_from_patch(repo, &base, &other).is_err(),
            "changed words"
        );
        assert!(commit_from_patch(repo, &base, "Sure, here is the patch").is_err());
    }

    #[test]
    fn github_addresses_are_recognised() {
        for url in [
            "https://github.com/owner/repo.git",
            "git@github.com:owner/repo.git",
            "ssh://git@github.com/owner/repo",
            "https://github.com/owner/repo/",
        ] {
            assert_eq!(github_repo(url).as_deref(), Some("owner/repo"), "{url}");
        }
        for url in [
            "https://gitlab.com/owner/repo",
            "https://notgithub.com/owner/repo",
            "https://example.com/github.com/owner/repo",
            "https://github.com.example.com/owner/repo",
            "https://github.com/owner",
            "https://github.com/owner/re po",
            "git@github.com:-x/repo",
        ] {
            assert_eq!(github_repo(url), None, "{url}");
        }
    }

    #[test]
    fn git_gets_plain_windows_paths() {
        for (path, plain) in [
            (r"\\?\C:\Users\a\work", r"C:\Users\a\work"),
            (r"\\?\UNC\nas\share\work", r"\\nas\share\work"),
            (r"C:\work", r"C:\work"),
            ("/home/a/work", "/home/a/work"),
        ] {
            assert_eq!(git_path(Path::new(path)), plain);
        }
    }

    #[test]
    fn verification_keeps_conflicts_private_and_applies_only_the_checked_tree() {
        let dir = laptop();
        let root = &dir.0;
        let base = head_commit(root).unwrap();
        dir.write("a.txt", "server\ntwo\nthree\nfour\nfive\n");
        dir.write("new.txt", "remote");
        // An incoming doc with a literal conflict marker example must not abort MergePreview.
        dir.write(
            "docs.md",
            "Example:\n<<<<<<< HEAD\nno closing marker here\n",
        );
        let result = snapshot(root, "remote").unwrap().commit;
        fs::remove_file(root.join("new.txt")).unwrap();
        fs::remove_file(root.join("docs.md")).unwrap();
        dir.write("a.txt", "local\ntwo\nthree\nfour\nfive\n");
        let plan = || MergePreview::new(root, &base, &result).unwrap();
        let undo = "refs/clanker/example/undo";
        let mut bad = plan();
        assert!(bad.resolve(&["<<<<<<< still broken".into()]).is_err());
        assert!(bad.apply(undo).is_err());
        let mut p = plan();
        assert_eq!(p.describe().unwrap()["hunks"][0]["path"], "a.txt");
        let merged = ["local and server".to_owned()];
        p.resolve(&merged).unwrap();
        fs::write(
            Path::new(p.describe().unwrap()["dir"].as_str().unwrap()).join("new.txt"),
            "altered",
        )
        .unwrap();
        assert!(p.apply(undo).is_err());
        let mut p = plan();
        p.resolve(&merged).unwrap();
        dir.write("late.txt", "saved while testing");
        assert!(p.apply(undo).is_err());
        assert!(!dir.has("new.txt"));
        let mut p = plan();
        p.resolve(&merged).unwrap();
        let checked = p.apply(undo).unwrap();
        assert_eq!(
            dir.read("a.txt"),
            "local and server\ntwo\nthree\nfour\nfive\n"
        );
        assert_eq!(dir.read("new.txt"), "remote");
        assert!(undo_apply(root, &checked.undo.unwrap()).unwrap().applied);
        assert_eq!(dir.read("a.txt"), "local\ntwo\nthree\nfour\nfive\n");
        assert_eq!(dir.read("late.txt"), "saved while testing");
        assert!(!dir.has("new.txt"));
    }

    fn laptop() -> Dir {
        let dir = Dir::new("laptop");
        git(&dir.0, &["init", "-q", "-b", "main"]).unwrap();
        for (k, v) in [
            ("user.name", "Test"),
            ("user.email", "test@example.com"),
            ("core.autocrlf", "false"),
        ] {
            git(&dir.0, &["config", k, v]).unwrap();
        }
        dir.write("a.txt", "one\ntwo\nthree\nfour\nfive\n");
        dir.write("gone.txt", "bye\n");
        dir.write(".gitignore", "ignored/\n");
        git(&dir.0, &["add", "-A"]).unwrap();
        git(&dir.0, &["commit", "-qm", "first"]).unwrap();
        dir
    }

    /// Sends `from` to a hub and returns the hub folder, its worktree and the snapshot.
    fn send(from: &Dir) -> (Dir, PathBuf, Snapshot) {
        let hub = Dir::new("hub");
        let repo = hub.0.join("repo.git");
        ensure_bare_repo(&repo).unwrap();
        // The tests compare bytes; Git for Windows checks files out with CRLF unless told otherwise.
        git(&repo, &["config", "core.autocrlf", "false"]).unwrap();
        let snap = snapshot(&from.0, "snap").unwrap();
        let bundle = create_bundle(&from.0, &[&snap.commit], &[])
            .unwrap()
            .unwrap();
        import_bundle(&repo, Some(&bundle), &snap.commit, "refs/clanker/chat/base").unwrap();
        let _ = fs::remove_file(bundle);
        let work = hub.0.join("work");
        assert!(prepare_worktree(
            &repo,
            &work,
            "clanker/chat",
            &snap.commit,
            snap.head.as_deref()
        )
        .unwrap());
        configure_worktree(&work, Some("Test"), Some("test@example.com"), None);
        (hub, work, snap)
    }

    fn bring_back(work: &Path, to: &Dir, snap: &Snapshot) -> Snapshot {
        let result = snapshot(work, "result").unwrap();
        let have = recent_commits(&to.0, &snap.commit, 50).unwrap();
        let bundle = create_bundle(work, &[&result.commit], &have).unwrap();
        import_bundle(
            &to.0,
            bundle.as_deref(),
            &result.commit,
            "refs/clanker/chat/result",
        )
        .unwrap();
        if let Some(b) = bundle {
            let _ = fs::remove_file(b);
        }
        result
    }

    #[test]
    fn uncommitted_work_arrives_uncommitted_and_the_sender_is_untouched() {
        let from = laptop();
        from.write("a.txt", "one\nTWO\nthree\nfour\nfive\n");
        from.write("new file.txt", "fresh\n");
        from.write("ignored/x.txt", "no\n");
        fs::remove_file(from.0.join("gone.txt")).unwrap();
        git(&from.0, &["add", "a.txt"]).unwrap();
        let before = git(&from.0, &["status", "--porcelain"]).unwrap();

        let (_hub, work, snap) = send(&from);

        assert_eq!(git(&from.0, &["status", "--porcelain"]).unwrap(), before);
        assert!(snap.commit != snap.head.clone().unwrap());
        assert_eq!(
            fs::read_to_string(work.join("a.txt")).unwrap(),
            "one\nTWO\nthree\nfour\nfive\n"
        );
        assert!(!work.join("gone.txt").exists() && !work.join("ignored").exists());
        let status = git(&work, &["status", "--porcelain"]).unwrap();
        assert!(
            status.contains("M a.txt")
                && status.contains("D gone.txt")
                && status.contains("?? \"new file.txt\""),
            "{status}"
        );
        assert_eq!(
            git(&work, &["rev-parse", "HEAD"]).unwrap(),
            snap.head.unwrap()
        );
    }

    #[test]
    fn new_secret_files_stay_home_and_are_named() {
        let from = laptop();
        for name in [
            ".env",
            "keys/id_ed25519",
            "cert.pem",
            "app/.env.local",
            ".codex/auth.json",
            ".claude/.credentials.json",
            ".gemini/oauth_creds.json",
            ".gemini/antigravity-cli/antigravity-oauth-token",
        ] {
            from.write(name, "SECRET\n");
        }
        from.write(".env.example", "KEY=\n");
        from.write("keys/id_ed25519.pub", "public\n");
        let (_hub, work, snap) = send(&from);
        let mut names: Vec<_> = snap.skipped.iter().map(|s| s.path.as_str()).collect();
        names.sort_unstable();
        assert_eq!(
            names,
            [
                ".claude/.credentials.json",
                ".codex/auth.json",
                ".env",
                ".gemini/antigravity-cli/antigravity-oauth-token",
                ".gemini/oauth_creds.json",
                "app/.env.local",
                "cert.pem",
                "keys/id_ed25519"
            ]
        );
        assert!(snap.skipped.iter().all(|s| s.reason == "secret"));
        assert!(!work.join(".env").exists() && work.join(".env.example").exists());
        assert!(work.join("keys/id_ed25519.pub").exists());
    }

    #[test]
    fn a_change_to_a_secret_that_git_knows_stays_here_until_it_is_committed() {
        let from = laptop();
        for name in ["old.env", "both.env", "staged.env", "gone.env"] {
            from.write(name, "committed\n");
        }
        git(&from.0, &["add", "-f", "."]).unwrap();
        git(&from.0, &["commit", "-q", "-m", "secrets"]).unwrap();
        from.write("staged.env", "SECRET\n");
        from.write("both.env", "SECRET\n");
        git(&from.0, &["add", "."]).unwrap();
        from.write("both.env", "ANOTHER SECRET\n");
        from.write("old.env", "SECRET\n");
        from.write("new.txt", "goes along\n");
        fs::remove_file(from.0.join("gone.env")).unwrap();
        let before = git(&from.0, &["status", "--porcelain"]).unwrap();
        let snap = snapshot_to_send(&from.0, "s").unwrap();
        let held: Vec<_> = snap.skipped.iter().map(|s| s.path.as_str()).collect();
        assert_eq!(held, ["both.env", "old.env", "staged.env"]);
        let sent = |name: &str| git(&from.0, &["show", &format!("{}:{name}", snap.commit)]);
        for name in held {
            assert_eq!(sent(name).unwrap().trim(), "committed", "{name}");
        }
        assert_eq!(sent("new.txt").unwrap().trim(), "goes along");
        assert!(sent("gone.env").is_err());
        assert_eq!(git(&from.0, &["status", "--porcelain"]).unwrap(), before);
        // A copy for this computer has everything: it is what an undo goes back to.
        let here = snapshot(&from.0, "s").unwrap();
        let kept = git(&from.0, &["show", &format!("{}:old.env", here.commit)]).unwrap();
        assert_eq!(kept.trim(), "SECRET");
    }

    #[test]
    fn a_staged_secret_does_not_go_along_before_the_first_commit() {
        let from = laptop();
        git(&from.0, &["checkout", "-q", "--orphan", "empty"]).unwrap();
        from.write("staged.env", "SECRET\n");
        git(&from.0, &["add", "-f", "staged.env"]).unwrap();
        let snap = snapshot(&from.0, "s").unwrap();
        assert!(snap.head.is_none());
        assert!(snap.skipped.iter().any(|s| s.path == "staged.env"));
        assert!(git(&from.0, &["show", &format!("{}:staged.env", snap.commit)]).is_err());
    }

    #[test]
    fn an_older_git_combines_changes_in_the_same_way() {
        let from = laptop();
        let state = |name: &str, text: &str| {
            from.write(name, text);
            snapshot(&from.0, "s").unwrap().commit
        };
        let base = state("one.txt", "1\n");
        let ours = state("two.txt", "ours\n");
        fs::remove_file(from.0.join("two.txt")).unwrap();
        let theirs = state("one.txt", "theirs\n");
        let (wanted, conflicts) = merged_tree(&from.0, &base, &ours, &theirs).unwrap();
        assert!(conflicts.is_empty());
        let trees = [&base, &ours, &theirs]
            .map(|c| git(&from.0, &["rev-parse", &format!("{c}^{{tree}}")]).unwrap());
        let merge = |sides: &[&str]| {
            assert_eq!(sides.len(), 2, "nothing an older Git does not know");
            let args = [
                "merge-tree",
                "--write-tree",
                "--name-only",
                "--no-messages",
                "-z",
            ];
            run(&from.0, &[&args[..], sides].concat(), &[], None)
        };
        let out = merge_from_commits(&from.0, [&trees[0], &trees[1], &trees[2]], &merge).unwrap();
        let tree = String::from_utf8_lossy(&out.stdout);
        assert_eq!(
            (out.code, tree.trim_end_matches('\0').trim()),
            (0, wanted.as_str())
        );
    }

    #[test]
    fn a_fork_is_another_project_and_the_way_of_writing_is_not() {
        let same = origin_key("git@github.com:Me/App.git");
        for url in [
            "https://github.com/me/app",
            "https://x@github.com/me/app.git/",
            "ssh://git@github.com/me/app",
        ] {
            assert_eq!(origin_key(url), same, "{url}");
        }
        assert_ne!(origin_key("https://github.com/you/app"), same);
    }

    #[test]
    fn result_merges_with_edits_made_here_meanwhile_and_can_be_undone() {
        let here = laptop();
        let (_hub, work, snap) = send(&here);
        // The agent commits one change and leaves another uncommitted.
        fs::write(work.join("a.txt"), "ONE\ntwo\nthree\nfour\nfive\n").unwrap();
        git(&work, &["commit", "-qam", "agent"]).unwrap();
        fs::create_dir_all(work.join("sub")).unwrap();
        fs::write(work.join("sub/added.txt"), "added\n").unwrap();
        fs::remove_file(work.join("gone.txt")).unwrap();
        // Meanwhile the user edits another line and stages something else.
        here.write("a.txt", "one\ntwo\nthree\nfour\nFIVE\n");
        here.write("mine.txt", "mine\n");
        git(&here.0, &["add", "mine.txt"]).unwrap();
        let staged = git(&here.0, &["diff", "--cached", "--name-only"]).unwrap();

        let result = bring_back(&work, &here, &snap);
        let done = apply_result(
            &here.0,
            &snap.commit,
            &result.commit,
            "refs/clanker/chat/undo",
            false,
        )
        .unwrap();
        assert!(done.applied, "{done:?}");
        assert_eq!(here.read("a.txt"), "ONE\ntwo\nthree\nfour\nFIVE\n");
        assert_eq!(here.read("sub/added.txt"), "added\n");
        assert!(!here.has("gone.txt") && here.has("mine.txt"));
        assert_eq!(
            git(&here.0, &["diff", "--cached", "--name-only"]).unwrap(),
            staged
        );
        assert_eq!(
            git(&here.0, &["rev-parse", "HEAD"]).unwrap(),
            snap.head.clone().unwrap(),
            "no commit is made in the user's branch"
        );

        // An edit on another line and one in another file stay; one on a line that came from there stops the undo.
        here.write("later.txt", "later\n");
        here.write("a.txt", "one more\ntwo\nthree\nfour\nFIVE\n");
        let applied = done.undo.unwrap();
        let stopped = undo_apply(&here.0, &applied).unwrap();
        assert!(!stopped.applied);
        assert_eq!(stopped.conflicts, ["a.txt"]);
        assert!(here.has("sub/added.txt"));
        here.write("a.txt", "ONE\ntwo\nthree\nfour\nfive again\n");
        let undone = undo_apply(&here.0, &applied).unwrap();
        assert!(undone.applied, "{undone:?}");
        assert_eq!(here.read("a.txt"), "one\ntwo\nthree\nfour\nfive again\n");
        assert!(here.has("gone.txt") && !here.has("sub"));
        assert_eq!(here.read("later.txt"), "later\n");
    }

    const UNDO: &str = "refs/clanker/chat/undo";

    #[cfg(unix)]
    #[test]
    fn a_change_that_breaks_off_is_taken_back() {
        use std::os::unix::fs::PermissionsExt;
        // SAFETY: `geteuid` has no preconditions and cannot fail.
        if unsafe { libc::geteuid() } == 0 {
            return; // nothing is read-only for root
        }
        let here = laptop();
        here.write("locked/file.txt", "before\n");
        let (_hub, work, snap) = send(&here);
        fs::remove_file(work.join("gone.txt")).unwrap();
        fs::write(work.join("a.txt"), "agent\n").unwrap();
        fs::write(work.join("locked/file.txt"), "agent\n").unwrap();
        let result = bring_back(&work, &here, &snap);
        let locked = here.0.join("locked");
        fs::set_permissions(&locked, fs::Permissions::from_mode(0o555)).unwrap();
        let done = apply_result(&here.0, &snap.commit, &result.commit, UNDO, false);
        fs::set_permissions(&locked, fs::Permissions::from_mode(0o755)).unwrap();
        let problem = done.unwrap_err().0;
        assert!(problem.ends_with("Nothing was changed."), "{problem}");
        assert!(here.has("gone.txt"));
        assert_eq!(here.read("a.txt"), "one\ntwo\nthree\nfour\nfive\n");
        assert_eq!(here.read("locked/file.txt"), "before\n");
        assert!(resolve_ref(&here.0, UNDO).is_err());

        // Now that nothing is in the way it works, and the point to go back to is there.
        let done = apply_result(&here.0, &snap.commit, &result.commit, UNDO, false).unwrap();
        assert_eq!(resolve_ref(&here.0, UNDO).ok(), done.undo);
        // A computer that went off halfway: one file is not written yet.
        here.write("a.txt", "one\ntwo\nthree\nfour\nfive\n");
        assert!(undo_apply(&here.0, &done.undo.unwrap()).unwrap().applied);
        assert!(here.has("gone.txt"));
        assert_eq!(here.read("locked/file.txt"), "before\n");
    }

    #[test]
    fn a_staged_secret_is_as_new_as_any_other() {
        let from = laptop();
        from.write(".env", "KEY=1\n");
        from.write("later.env", "KEY=1\n");
        from.write("new.txt", "new\n");
        git(&from.0, &["add", ".env", "new.txt"]).unwrap();
        git(&from.0, &["add", "-N", "later.env"]).unwrap();
        let snap = snapshot(&from.0, "x").unwrap();
        let skipped: Vec<&str> = snap.skipped.iter().map(|s| s.path.as_str()).collect();
        assert_eq!(skipped, [".env", "later.env"]);
        let files = git(&from.0, &["ls-tree", "-r", "--name-only", &snap.commit]).unwrap();
        assert!(
            files.contains("new.txt") && !files.contains(".env"),
            "{files}"
        );
        let staged = git(&from.0, &["diff", "--cached", "--name-only"]).unwrap();
        assert_eq!(staged, ".env\nnew.txt", "the user's index is as it was");
    }

    #[test]
    fn a_secret_that_was_committed_is_named() {
        let from = laptop();
        from.write("server/.env", "KEY=1\n");
        assert!(committed_secrets(&from.0, &snapshot(&from.0, "s").unwrap().commit).is_empty());
        git(&from.0, &["add", "-f", "server/.env"]).unwrap();
        git(&from.0, &["commit", "-qm", "oops"]).unwrap();
        let snap = snapshot(&from.0, "s").unwrap();
        assert_eq!(committed_secrets(&from.0, &snap.commit), ["server/.env"]);
    }

    #[test]
    fn a_secret_file_does_not_give_way_to_a_folder() {
        let here = laptop();
        let (_hub, work, snap) = send(&here);
        fs::create_dir_all(work.join("local.env")).unwrap();
        fs::write(work.join("local.env/readme.txt"), "agent\n").unwrap();
        here.write("local.env", "KEY=1\n");
        let result = bring_back(&work, &here, &snap);
        let done = apply_result(&here.0, &snap.commit, &result.commit, UNDO, false).unwrap();
        assert!(!done.applied);
        assert_eq!(done.conflicts, ["local.env"]);
        assert_eq!(here.read("local.env"), "KEY=1\n");
    }

    #[test]
    fn a_file_can_become_a_folder() {
        let here = laptop();
        let (_hub, work, snap) = send(&here);
        fs::remove_file(work.join("gone.txt")).unwrap();
        fs::create_dir_all(work.join("gone.txt")).unwrap();
        fs::write(work.join("gone.txt/new.txt"), "agent\n").unwrap();
        let result = bring_back(&work, &here, &snap);
        let done = apply_result(&here.0, &snap.commit, &result.commit, UNDO, false).unwrap();
        assert!(done.applied, "{done:?}");
        assert_eq!(here.read("gone.txt/new.txt"), "agent\n");
        assert!(undo_apply(&here.0, &done.undo.unwrap()).unwrap().applied);
        assert_eq!(here.read("gone.txt"), "bye\n");
    }

    #[cfg(unix)]
    #[test]
    fn hooks_do_not_run_and_other_people_cannot_look() {
        use std::os::unix::fs::PermissionsExt;
        let here = laptop();
        let hook = here.0.join(".git/hooks/reference-transaction");
        fs::create_dir_all(hook.parent().unwrap()).unwrap();
        fs::write(&hook, "#!/bin/sh\ntouch hook-ran\n").unwrap();
        fs::set_permissions(&hook, fs::Permissions::from_mode(0o755)).unwrap();
        let (_hub, _work, snap) = send(&here);
        import_bundle(&here.0, None, &snap.commit, "refs/clanker/chat/base").unwrap();
        assert!(!here.has("hook-ran") && !here.has(".git/hook-ran"));
        let mode = fs::metadata(private_dir()).unwrap().permissions().mode();
        assert_eq!(mode & 0o077, 0);
    }

    /// A fork begins with the same commit, so both use one copy on the hub.
    #[test]
    fn a_project_and_its_fork_keep_their_own_origin() {
        let from = laptop();
        let (hub, one, snap) = send(&from);
        let repo = hub.0.join("repo.git");
        let two = hub.0.join("two");
        prepare_worktree(&repo, &two, "clanker/two", &snap.commit, None).unwrap();
        let url = |who: &str| format!("https://github.com/{who}/project.git");
        configure_worktree(&one, Some("One"), None, Some(&url("one")));
        configure_worktree(&two, Some("Two"), None, Some(&url("two")));
        ensure_bare_repo(&repo).unwrap();
        for (dir, who) in [(&one, "one"), (&two, "two")] {
            let identity = read_identity(dir);
            assert_eq!(identity.origin, Some(url(who)));
            assert_eq!(
                identity.name.map(|n| n.to_lowercase()).as_deref(),
                Some(who)
            );
            git(dir, &["status", "--porcelain"]).unwrap();
        }
        configure_worktree(&two, None, None, None);
        assert_eq!(read_identity(&two).origin, None);
        assert_eq!(read_identity(&one).origin, Some(url("one")));
    }

    #[test]
    fn a_conflict_writes_nothing() {
        let here = laptop();
        let (_hub, work, snap) = send(&here);
        fs::write(work.join("a.txt"), "agent\n").unwrap();
        fs::write(work.join("other.txt"), "other\n").unwrap();
        here.write("a.txt", "user\n");
        let result = bring_back(&work, &here, &snap);
        let done = apply_result(
            &here.0,
            &snap.commit,
            &result.commit,
            "refs/clanker/chat/undo",
            false,
        )
        .unwrap();
        assert!(!done.applied);
        assert_eq!(done.conflicts, ["a.txt"]);
        assert_eq!(here.read("a.txt"), "user\n");
        assert!(!here.has("other.txt"));

        // Asked for, both versions are written, and it can be taken back.
        let undo = "refs/clanker/chat/undo";
        let done = apply_result(&here.0, &snap.commit, &result.commit, undo, true).unwrap();
        assert!(done.applied);
        assert_eq!(done.conflicts, ["a.txt"]);
        let text = here.read("a.txt");
        assert!(text.contains("<<<<<<<") && text.contains("user\n") && text.contains("agent\n"));
        assert_eq!(here.read("other.txt"), "other\n");
        assert!(undo_apply(&here.0, &done.undo.unwrap()).unwrap().applied);
        assert_eq!(here.read("a.txt"), "user\n");
        assert!(!here.has("other.txt"));
    }

    #[test]
    fn an_ignored_file_is_never_overwritten() {
        let here = laptop();
        let (_hub, work, snap) = send(&here);
        fs::create_dir_all(work.join("ignored")).unwrap();
        fs::write(work.join("ignored/keep.txt"), "agent\n").unwrap();
        git(&work, &["add", "-f", "ignored/keep.txt"]).unwrap();
        here.write("ignored/keep.txt", "user\n");
        let result = bring_back(&work, &here, &snap);
        let done = apply_result(
            &here.0,
            &snap.commit,
            &result.commit,
            "refs/clanker/chat/undo",
            false,
        )
        .unwrap();
        assert!(!done.applied);
        assert_eq!(done.conflicts, ["ignored/keep.txt"]);
        assert_eq!(here.read("ignored/keep.txt"), "user\n");
    }

    /// As after a hub that ended between writing the files and noting it.
    #[test]
    fn a_secret_that_came_in_already_is_not_in_the_way() {
        let here = laptop();
        let (_hub, work, snap) = send(&here);
        fs::write(work.join("local.env"), "agent\n").unwrap();
        fs::write(work.join("other.txt"), "other\n").unwrap();
        git(&work, &["add", "-f", "local.env"]).unwrap();
        git(&work, &["commit", "-qm", "settings"]).unwrap();
        let result = bring_back(&work, &here, &snap);
        for _ in 0..2 {
            let done = apply_result(&here.0, &snap.commit, &result.commit, UNDO, false).unwrap();
            assert!(done.applied, "{done:?}");
            assert_eq!(here.read("local.env"), "agent\n");
            assert_eq!(here.read("other.txt"), "other\n");
        }
        here.write("local.env", "KEY=1\n");
        let done = apply_result(&here.0, &snap.commit, &result.commit, UNDO, false).unwrap();
        assert_eq!(done.conflicts, ["local.env"]);
        assert_eq!(here.read("local.env"), "KEY=1\n");
    }

    #[test]
    fn a_second_transfer_sends_only_what_is_missing() {
        let from = laptop();
        let mut state = 1u64;
        let noise: String = (0..200_000)
            .map(|_| {
                state = state
                    .wrapping_mul(6_364_136_223_846_793_005)
                    .wrapping_add(1_442_695_040_888_963_407);
                char::from(b'a' + ((state >> 33) % 26) as u8)
            })
            .collect();
        from.write("big.txt", &noise);
        git(&from.0, &["add", "-A"]).unwrap();
        git(&from.0, &["commit", "-qm", "big"]).unwrap();
        let first = snapshot(&from.0, "s").unwrap();
        let full = create_bundle(&from.0, &[&first.commit], &[])
            .unwrap()
            .unwrap();
        from.write("small.txt", "x\n");
        let second = snapshot(&from.0, "s").unwrap();
        let part = create_bundle(
            &from.0,
            &[&second.commit],
            std::slice::from_ref(&first.commit),
        )
        .unwrap()
        .unwrap();
        let (a, b) = (
            fs::metadata(&full).unwrap().len(),
            fs::metadata(&part).unwrap().len(),
        );
        assert!(b * 20 < a, "full {a}, incremental {b}");
        assert!(create_bundle(
            &from.0,
            &[&second.commit],
            std::slice::from_ref(&second.commit)
        )
        .unwrap()
        .is_none());
        assert!(git(&from.0, &["for-each-ref", "refs/clanker"])
            .unwrap()
            .is_empty());
        let _ = (fs::remove_file(full), fs::remove_file(part));
    }

    #[test]
    fn refuses_references_outside_its_own_space() {
        let from = laptop();
        let head = git(&from.0, &["rev-parse", "HEAD"]).unwrap();
        for bad in [
            "refs/heads/main",
            "refs/clanker/../heads/main",
            "refs/clanker/a b",
        ] {
            assert!(import_bundle(&from.0, None, &head, bad).is_err(), "{bad}");
        }
        assert!(create_bundle(&from.0, &["--all"], &[]).is_err());
    }

    #[test]
    fn replacing_a_file_with_a_folder_containing_a_secret_keeps_the_secret_home() {
        let from = laptop();
        fs::remove_file(from.0.join("gone.txt")).unwrap();
        from.write("gone.txt/.env", "SECRET=1\n");
        from.write("gone.txt/ok.txt", "safe\n");
        let snap = snapshot(&from.0, "s").unwrap();
        assert!(snap
            .skipped
            .iter()
            .any(|s| s.path == "gone.txt/.env" && s.reason == "secret"));
        let files = git(&from.0, &["ls-tree", "-r", "--name-only", &snap.commit]).unwrap();
        assert!(files.contains("gone.txt/ok.txt"), "{files}");
        assert!(
            !files.contains(".env"),
            "secret leaked into snapshot: {files}"
        );
    }

    #[test]
    fn batch_known_commits_preserves_order_and_skips_missing() {
        let dir = laptop();
        let first = git(&dir.0, &["rev-parse", "HEAD"]).unwrap();
        dir.write("b.txt", "two\n");
        git(&dir.0, &["add", "-A"]).unwrap();
        git(&dir.0, &["commit", "-qm", "second"]).unwrap();
        let second = git(&dir.0, &["rev-parse", "HEAD"]).unwrap();
        let missing = "0".repeat(40);
        let found = known_commits(
            &dir.0,
            &[second.clone(), missing, "not-a-sha".into(), first.clone()],
        );
        assert_eq!(found, vec![second, first]);
        assert!(known_commits(&dir.0, &[]).is_empty());
    }

    #[test]
    fn remote_addresses_lose_their_password() {
        assert_eq!(
            public_remote("https://me:token@github.com/o/r.git").as_deref(),
            Some("https://github.com/o/r.git")
        );
        assert_eq!(
            public_remote("https://git.example.com/o/r.git?private_token=x#y").as_deref(),
            Some("https://git.example.com/o/r.git")
        );
        assert_eq!(
            public_remote("git@github.com:o/r.git").as_deref(),
            Some("git@github.com:o/r.git")
        );
        assert_eq!(public_remote("/srv/repo.git"), None);
        assert_eq!(public_remote(r"C:\repo"), None);
    }
}
