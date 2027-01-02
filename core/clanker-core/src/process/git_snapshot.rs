//! Git working-tree snapshots and per-edit file diffs.
//!
//! Direct port of `gitSnapshot`, `gitRoot`, `repoSnapshots`, `StreamEngine#fileDiff`,
//! and `codexDiff` from `ai-chat-panel/lib/stream-engine.js`.

use std::collections::BTreeMap;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

use clanker_protocol::TurnBaseEntry;
use clanker_stream::common::diff::{basename_any, cap_diff, diff_body, edit_diff_strings};

use super::env::current_cli_env;

const GIT_SNAPSHOT_TIMEOUT: Duration = Duration::from_secs(5);
const GIT_SNAPSHOT_MAX_BYTES: u64 = 1024 * 1024;

fn run_git(args: &[&str], cwd: &Path) -> Option<String> {
    let env = current_cli_env(&BTreeMap::new(), None);
    let mut cmd = Command::new("git");
    cmd.args(args)
        .current_dir(cwd)
        .env_clear()
        .envs(&env)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = cmd.spawn().ok()?;
    let stdout_pipe = child.stdout.take();
    let reader = stdout_pipe.map(|pipe| {
        thread::spawn(move || {
            let mut buf = Vec::new();
            let _ = pipe.take(GIT_SNAPSHOT_MAX_BYTES).read_to_end(&mut buf);
            buf
        })
    });

    let deadline = Instant::now() + GIT_SNAPSHOT_TIMEOUT;
    let status = loop {
        match child.try_wait() {
            Ok(Some(st)) => break Some(st),
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    break None;
                }
                thread::sleep(Duration::from_millis(15));
            }
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                break None;
            }
        }
    };

    let bytes = reader
        .and_then(|handle| handle.join().ok())
        .unwrap_or_default();
    let status = status?;
    if !status.success() {
        return None;
    }
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

/// Resolves the canonical git top-level root containing `dir`, or `None` outside a git repo.
pub fn git_root(dir: &Path) -> Option<PathBuf> {
    let raw = run_git(&["rev-parse", "--show-toplevel"], dir)?;
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let path = PathBuf::from(trimmed);
    Some(fs::canonicalize(&path).unwrap_or(path))
}

/// Captures a non-destructive working-tree snapshot via `git stash create`, falling back to `HEAD`.
pub fn git_snapshot(cwd: &Path) -> Option<String> {
    if let Some(stash) = run_git(&["stash", "create"], cwd) {
        let trimmed = stash.trim();
        if !trimmed.is_empty() {
            return Some(trimmed.to_owned());
        }
    }
    run_git(&["rev-parse", "HEAD"], cwd)
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty())
}

fn real_file(file: &Path) -> PathBuf {
    if let Ok(canon) = fs::canonicalize(file) {
        return canon;
    }
    if let (Some(parent), Some(name)) = (file.parent(), file.file_name()) {
        if let Ok(canon_parent) = fs::canonicalize(parent) {
            return canon_parent.join(name);
        }
    }
    file.to_path_buf()
}

/// Captures snapshots for `cwd`'s repository plus any immediate child subdirectories containing `.git`.
pub fn repo_snapshots(cwd: &Path) -> Vec<TurnBaseEntry> {
    let mut map: BTreeMap<PathBuf, String> = BTreeMap::new();
    let mut order: Vec<PathBuf> = Vec::new();

    let mut add = |dir: &Path| {
        if let Some(root) = git_root(dir) {
            if !map.contains_key(&root) {
                let git_ref = git_snapshot(&root).unwrap_or_default();
                map.insert(root.clone(), git_ref);
                order.push(root);
            }
        }
    };

    add(cwd);
    if let Ok(entries) = fs::read_dir(cwd) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() && path.join(".git").exists() {
                add(&path);
            }
        }
    }

    order
        .into_iter()
        .map(|root| {
            let git_ref = map.remove(&root).unwrap_or_default();
            TurnBaseEntry {
                kept: None,
                root: root.to_string_lossy().into_owned(),
                git_ref,
            }
        })
        .collect()
}

/// Keeps a full copy of each folder with uncommitted work, new files included, so that a turn cannot lose it.
/// A folder that cannot be copied runs its turn all the same.
pub fn keep_folders(bases: &mut [TurnBaseEntry]) {
    std::thread::scope(|scope| {
        for base in bases {
            scope.spawn(|| {
                base.kept = crate::code_transfer::keep_folder(Path::new(&base.root))
                    .ok()
                    .flatten();
            });
        }
    });
}

/// One file change entry reported by Codex (`exec` or `app-server`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CodexFileChange {
    pub path: String,
    pub kind: Option<String>,
    pub diff: Option<String>,
}

/// Tracks per-turn git base snapshots and per-file edit baselines for `file_diff` and `codex_diff`.
#[derive(Debug, Clone, Default)]
pub struct TurnDiffTracker {
    bases: BTreeMap<PathBuf, String>,
    edit_cache: BTreeMap<PathBuf, String>,
}

impl TurnDiffTracker {
    /// Snapshots `cwd` (and immediate nested repos) and returns both the tracker and the
    /// `Vec<TurnBaseEntry>` for `StreamEvent::TurnBases`.
    pub fn from_cwd(cwd: &Path) -> (Self, Vec<TurnBaseEntry>) {
        let entries = repo_snapshots(cwd);
        let mut bases = BTreeMap::new();
        for entry in &entries {
            bases.insert(PathBuf::from(&entry.root), entry.git_ref.clone());
        }
        (
            Self {
                bases,
                edit_cache: BTreeMap::new(),
            },
            entries,
        )
    }

    pub fn from_entries(entries: &[TurnBaseEntry]) -> Self {
        let mut bases = BTreeMap::new();
        for entry in entries {
            bases.insert(PathBuf::from(&entry.root), entry.git_ref.clone());
        }
        Self {
            bases,
            edit_cache: BTreeMap::new(),
        }
    }

    pub fn bases(&self) -> &BTreeMap<PathBuf, String> {
        &self.bases
    }

    /// Computes what an edit changed in `file`: current disk contents against the last seen edit
    /// in this turn, else against the repo's turn snapshot (`git show <base>:<rel>`).
    pub fn file_diff(&mut self, file: &Path) -> String {
        let after = fs::read_to_string(file).unwrap_or_default();
        let before = if let Some(cached) = self.edit_cache.get(file) {
            cached.clone()
        } else {
            let parent = file.parent().unwrap_or_else(|| Path::new("."));
            if let Some(root) = git_root(parent) {
                let base = self
                    .bases
                    .get(&root)
                    .filter(|s| !s.is_empty())
                    .map(String::as_str)
                    .unwrap_or("HEAD");
                let real = real_file(file);
                if let Ok(rel) = real.strip_prefix(&root) {
                    let rel_posix = rel
                        .components()
                        .map(|c| c.as_os_str().to_string_lossy().into_owned())
                        .collect::<Vec<_>>()
                        .join("/");
                    let spec = format!("{base}:{rel_posix}");
                    run_git(&["show", &spec], &root).unwrap_or_default()
                } else {
                    String::new()
                }
            } else {
                String::new()
            }
        };
        self.edit_cache.insert(file.to_path_buf(), after.clone());
        edit_diff_strings(Some(&before), Some(&after))
    }

    /// Builds a combined edit-card diff for a Codex file-change batch (`codexDiff` in JS).
    pub fn codex_diff(&mut self, changes: &[CodexFileChange], cwd: &Path) -> String {
        let mut out: Vec<String> = Vec::new();
        for change in changes {
            let file = if Path::new(&change.path).is_absolute() {
                PathBuf::from(&change.path)
            } else {
                cwd.join(&change.path)
            };
            let is_delete = change.kind.as_deref() == Some("delete");
            if changes.len() > 1 {
                let label = basename_any(&file.to_string_lossy()).to_owned();
                out.push(format!(" ── {label}"));
            }
            let own = change.diff.as_deref().map(diff_body).unwrap_or_default();
            if own.iter().any(|l| l.starts_with('+') || l.starts_with('-')) {
                out.extend(own);
                if !is_delete {
                    let _ = self.file_diff(&file);
                }
            } else if !is_delete {
                let computed = self.file_diff(&file);
                if !computed.is_empty() {
                    out.extend(computed.split('\n').map(ToOwned::to_owned));
                }
            }
        }
        let filtered: Vec<String> = out.into_iter().filter(|l| !l.is_empty()).collect();
        cap_diff(&filtered)
    }
}
