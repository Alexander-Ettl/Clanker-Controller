//! Moves the state of a Git working folder between machines without a Git server.
//!
//! The sender records the folder as a commit nobody sees ([`snapshot`]), packs the objects the other
//! side lacks into a bundle ([`create_bundle`]) and the receiver unpacks them under `refs/clanker/`
//! ([`import_bundle`]). Branches, the index and the working folder stay as they are on both sides;
//! only [`apply_result`] writes to the user's files, and it refuses when anything would be lost.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::thread;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use crate::process::env::current_cli_env;

/// Generous: the first transfer of a large repository packs its whole history.
const GIT_TIMEOUT: Duration = Duration::from_secs(15 * 60);
/// A new untracked file above this stays behind: it is almost always a build product or a dataset.
pub const MAX_UNTRACKED_BYTES: u64 = 50 * 1024 * 1024;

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
    cmd.args(args)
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
    let out = child.stdout.take().map(|mut pipe| {
        thread::spawn(move || {
            let mut buf = Vec::new();
            let _ = pipe.read_to_end(&mut buf);
            buf
        })
    });
    let err = child.stderr.take().map(|mut pipe| {
        thread::spawn(move || {
            let mut buf = Vec::new();
            let _ = pipe.read_to_end(&mut buf);
            buf
        })
    });
    let deadline = Instant::now() + GIT_TIMEOUT;
    let mut pause = Duration::from_millis(1);
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() < deadline => {
                thread::sleep(pause);
                pause = (pause * 2).min(Duration::from_millis(25));
            }
            other => {
                let _ = child.kill();
                let _ = child.wait();
                return fail(match other {
                    Err(e) => format!("Git stopped unexpectedly: {e}"),
                    _ => format!("Git took too long: {}", args.first().unwrap_or(&"")),
                });
            }
        }
    };
    if let Some(handle) = writer {
        let _ = handle.join();
    }
    let join =
        |h: Option<thread::JoinHandle<Vec<u8>>>| h.and_then(|h| h.join().ok()).unwrap_or_default();
    Ok(Output {
        code: status.code().unwrap_or(-1),
        stdout: join(out),
        stderr: String::from_utf8_lossy(&join(err)).trim().to_owned(),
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

fn temp_file(label: &str) -> PathBuf {
    std::env::temp_dir().join(format!(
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

/// The same project on two computers has the same first commit, whatever its folder is called.
pub fn project_key(root: &Path) -> Result<String> {
    let raw = git(root, &["rev-list", "--max-parents=0", "HEAD"]).map_err(|_| {
        CodeError("This repository has no commits yet. Commit once, then try again.".into())
    })?;
    let mut roots: Vec<&str> = raw
        .lines()
        .map(str::trim)
        .filter(|s| is_commit_id(s))
        .collect();
    roots.sort_unstable();
    match roots.first() {
        Some(id) => Ok(id[..20].to_owned()),
        None => fail("This repository has no commits yet. Commit once, then try again."),
    }
}

/// Records tracked changes and new files, without touching the index, the branch or any file.
pub fn snapshot(dir: &Path, message: &str) -> Result<Snapshot> {
    let root = repo_root(dir)?;
    let head = git(&root, &["rev-parse", "--verify", "-q", "HEAD^{commit}"])
        .ok()
        .filter(|s| !s.is_empty());
    let branch = git(&root, &["symbolic-ref", "--short", "-q", "HEAD"])
        .ok()
        .filter(|s| !s.is_empty());

    let index = TempIndex(temp_file("index"));
    let real = git(&root, &["rev-parse", "--git-path", "index"])?;
    let real = if Path::new(&real).is_absolute() {
        PathBuf::from(real)
    } else {
        root.join(real)
    };
    // Starting from the real index keeps its file times, so unchanged files are not read again.
    if real.is_file() {
        fs::copy(&real, &index.0).map_err(|e| CodeError(format!("cannot copy the index: {e}")))?;
    }
    let index_path = index.path();
    let env = [("GIT_INDEX_FILE", index_path.as_str())];

    let mut skipped = Vec::new();
    let mut add = Vec::new();
    let untracked = git_with(
        &root,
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
    git_with(&root, &["add", "-u", "--", "."], &env, None)?;
    if !add.is_empty() {
        let mut list = add.join("\0").into_bytes();
        list.push(0);
        git_with(
            &root,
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
    let tree = git_with(&root, &["write-tree"], &env, None)?
        .trim()
        .to_owned();
    if let Some(head) = &head {
        if git(&root, &["rev-parse", &format!("{head}^{{tree}}")])? == tree {
            return Ok(Snapshot {
                commit: head.clone(),
                tree,
                head: Some(head.clone()),
                branch,
                skipped,
            });
        }
    }
    let commit = loose_commit(&root, &tree, message, head.as_deref())?;
    Ok(Snapshot {
        commit,
        tree,
        head,
        branch,
        skipped,
    })
}

/// Which of `commits` this repository already has, in the given order.
pub fn known_commits(repo: &Path, commits: &[String]) -> Vec<String> {
    commits
        .iter()
        .filter(|id| is_commit_id(id))
        .filter(|id| git_ok(repo, &["cat-file", "-e", &format!("{id}^{{commit}}")]))
        .cloned()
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

/// Packs `commit` and everything the receiver lacks. `None`: it already has the commit.
pub fn create_bundle(repo: &Path, commit: &str, have: &[String]) -> Result<Option<PathBuf>> {
    check_commit(commit)?;
    let have = known_commits(repo, have);
    if have.iter().any(|id| id == commit) {
        return Ok(None);
    }
    let name = format!(
        "refs/clanker/outgoing/{}-{}",
        std::process::id(),
        SEQ.fetch_add(1, Ordering::Relaxed)
    );
    git(repo, &["update-ref", &name, commit])?;
    let file = temp_file("bundle");
    let mut list = format!("{name}\n");
    for id in &have {
        list.push_str(&format!("^{id}\n"));
    }
    let made = git_with(
        repo,
        &["bundle", "create", "-q", &file.to_string_lossy(), "--stdin"],
        &[],
        Some(list.as_bytes()),
    );
    let _ = git(repo, &["update-ref", "-d", &name]);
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

pub fn ensure_bare_repo(path: &Path) -> Result<()> {
    if path.join("HEAD").is_file() {
        return Ok(());
    }
    fs::create_dir_all(path)
        .map_err(|e| CodeError(format!("cannot create {}: {e}", path.display())))?;
    git(path, &["init", "-q", "--bare", "."])?;
    // Snapshots hang under refs/clanker only; an automatic clean-up must not drop one in use.
    git(path, &["config", "gc.auto", "0"])?;
    git(path, &["config", "core.longpaths", "true"]).map(|_| ())
}

/// Commit identity and origin for work done in the hub's copy. A password inside the URL stays home.
pub fn configure_repo(repo: &Path, name: Option<&str>, email: Option<&str>, origin: Option<&str>) {
    let clean = |s: Option<&str>| {
        s.map(str::trim)
            .filter(|s| !s.is_empty() && !s.starts_with('-') && !s.contains(['\n', '\r', '\0']))
            .map(str::to_owned)
    };
    if let Some(v) = clean(name) {
        let _ = git(repo, &["config", "user.name", &v]);
    }
    if let Some(v) = clean(email) {
        let _ = git(repo, &["config", "user.email", &v]);
    }
    if let Some(v) = clean(origin).and_then(|v| public_remote(&v)) {
        let _ = git(repo, &["config", "remote.origin.url", &v]);
        let _ = git(
            repo,
            &[
                "config",
                "remote.origin.fetch",
                "+refs/heads/*:refs/remotes/origin/*",
            ],
        );
    }
}

/// Only addresses that mean the same thing on another computer, without the login part.
pub fn public_remote(url: &str) -> Option<String> {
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
    let rest = url
        .split_once("github.com")
        .filter(|(before, _)| before.is_empty() || before.ends_with(['/', '@', '.']))?
        .1;
    let path = rest.strip_prefix([':', '/'])?.trim_end_matches('/');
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

/// Asks `origin` which commit a branch, or `HEAD`, is at. `None` when there is no such branch.
pub fn remote_tip(repo: &Path, branch: Option<&str>) -> Result<Option<String>> {
    let name = branch.map_or_else(|| "HEAD".to_owned(), |b| format!("refs/heads/{b}"));
    let text = git_with(repo, &["ls-remote", "origin", &name], &QUIET, None)?;
    Ok(text
        .split_whitespace()
        .next()
        .filter(|id| is_commit_id(id))
        .map(str::to_owned))
}

/// Whether `commit` is part of a branch that was pushed to (or fetched from) `origin`; with `main_only`, of its
/// default branch. Uses what this repository knows, without asking the network.
pub fn is_pushed(repo: &Path, commit: &str, main_only: bool) -> bool {
    let contains = |pattern: &str| {
        git(
            repo,
            &[
                "for-each-ref",
                "--count=1",
                "--format=%(refname)",
                &format!("--contains={commit}"),
                pattern,
            ],
        )
        .is_ok_and(|s| !s.is_empty())
    };
    is_commit_id(commit)
        && if main_only
            && git_ok(
                repo,
                &["rev-parse", "-q", "--verify", "refs/remotes/origin/HEAD"],
            )
        {
            contains("refs/remotes/origin/HEAD")
        } else {
            contains("refs/remotes/origin/")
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
        Some(branch) if git_ok(repo, &["check-ref-format", "--branch", branch]) => {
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
    let get = |key: &str| {
        git(repo, &["config", "--get", key])
            .ok()
            .filter(|s| !s.is_empty())
    };
    RepoIdentity {
        name: get("user.name"),
        email: get("user.email"),
        origin: get("remote.origin.url").and_then(|u| public_remote(&u)),
    }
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
    if !git_ok(repo, &["check-ref-format", "--branch", branch]) {
        return fail("That is not a valid branch name.");
    }
    if let Some(parent) = dir.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| CodeError(format!("cannot create {}: {e}", parent.display())))?;
    }
    let _ = git(repo, &["worktree", "prune"]);
    let path = dir.to_string_lossy();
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

pub fn remove_worktree(repo: &Path, dir: &Path) -> Result<()> {
    if dir.exists() {
        git(
            repo,
            &["worktree", "remove", "--force", &dir.to_string_lossy()],
        )?;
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
    let status = git_with(
        repo,
        &[
            "diff-tree",
            "-r",
            "-z",
            "--no-renames",
            "--name-status",
            from,
            to,
        ],
        &[],
        None,
    )?;
    let numbers = git_with(
        repo,
        &[
            "diff-tree",
            "-r",
            "-z",
            "--no-renames",
            "--numstat",
            from,
            to,
        ],
        &[],
        None,
    )?;
    let mut counts: BTreeMap<&str, (Option<u64>, Option<u64>)> = BTreeMap::new();
    for row in numbers.split('\0').filter(|s| !s.is_empty()) {
        let mut cols = row.splitn(3, '\t');
        if let (Some(a), Some(r), Some(path)) = (cols.next(), cols.next(), cols.next()) {
            counts.insert(path, (a.parse().ok(), r.parse().ok()));
        }
    }
    let parts: Vec<&str> = status.split('\0').filter(|s| !s.is_empty()).collect();
    Ok(parts
        .chunks_exact(2)
        .map(|pair| {
            let (added, removed) = counts.get(pair[1]).copied().unwrap_or((None, None));
            FileChange {
                path: pair[1].to_owned(),
                status: match pair[0] {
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

/// `ours` with the changes between `base` and `theirs`, as a tree. Files that don't fit together are
/// listed; the tree has them with conflict marks (a binary file stays as in `ours`).
fn merged_tree(root: &Path, base: &str, ours: &str, theirs: &str) -> Result<(String, Vec<String>)> {
    let tree_of = |commit: &str| git(root, &["rev-parse", &format!("{commit}^{{tree}}")]);
    if tree_of(base)? == tree_of(ours)? {
        return Ok((tree_of(theirs)?, Vec::new())); // the usual case, and one an older Git can do too
    }
    let merge_base = format!("--merge-base={base}");
    let out = run(
        root,
        &[
            "merge-tree",
            "--write-tree",
            "--name-only",
            "--no-messages",
            "-z",
            &merge_base,
            ours,
            theirs,
        ],
        &[],
        None,
    )?;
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

/// Brings the changes between `base` and `result` into the folder, keeping edits made here meanwhile.
///
/// All or nothing: one conflicting file means no file is written. With `marks` the files that conflict
/// are written too, with the usual conflict marks in them, and listed in the outcome.
///
/// `undo_ref` then names the folder as it is afterwards, with the folder as it was before as parent.
pub fn apply_result(
    dir: &Path,
    base: &str,
    result: &str,
    undo_ref: &str,
    marks: bool,
) -> Result<ApplyOutcome> {
    check_commit(base)?;
    check_commit(result)?;
    check_ref(undo_ref)?;
    let root = repo_root(dir)?;
    let here = snapshot(&root, "Clanker: folder before remote changes")?;
    let (merged, conflicts) = merged_tree(&root, base, &here.commit, result)?;
    if !conflicts.is_empty() && !marks {
        return Ok(ApplyOutcome {
            applied: false,
            changed: Vec::new(),
            conflicts,
            undo: None,
        });
    }
    let mut outcome = write_tree_over(&root, &here, &merged)?;
    if outcome.applied {
        outcome.conflicts = conflicts;
        if !outcome.changed.is_empty() {
            let after = loose_commit(
                &root,
                &merged,
                "Clanker: folder after remote changes",
                Some(&here.commit),
            )?;
            git(&root, &["update-ref", undo_ref, &after])?;
            outcome.undo = Some(after);
        }
    }
    Ok(outcome)
}

/// Takes back what [`apply_result`] changed and keeps everything edited since. A file that was edited in
/// the same place since then is a conflict, and nothing is written.
pub fn undo_apply(dir: &Path, applied: &str) -> Result<ApplyOutcome> {
    check_commit(applied)?;
    let root = repo_root(dir)?;
    let before = git(&root, &["rev-parse", "--verify", &format!("{applied}^1")])?;
    let here = snapshot(&root, "Clanker: folder before undo")?;
    let (tree, conflicts) = merged_tree(&root, applied, &here.commit, &before)?;
    if !conflicts.is_empty() {
        return Ok(ApplyOutcome {
            applied: false,
            changed: Vec::new(),
            conflicts,
            undo: None,
        });
    }
    write_tree_over(&root, &here, &tree)
}

fn changes_between_trees(root: &Path, from: &str, to: &str) -> Result<Vec<FileChange>> {
    changes(root, from, to)
}

fn write_tree_over(root: &Path, here: &Snapshot, tree: &str) -> Result<ApplyOutcome> {
    let changed = changes_between_trees(root, &here.tree, tree)?;
    // A new file must not replace one that the snapshot left out (ignored, secret or too large).
    let blocked: Vec<String> = changed
        .iter()
        .filter(|c| c.status == "added" && fs::symlink_metadata(root.join(&c.path)).is_ok())
        .map(|c| c.path.clone())
        .collect();
    if !blocked.is_empty() {
        return Ok(ApplyOutcome {
            applied: false,
            changed: Vec::new(),
            conflicts: blocked,
            undo: None,
        });
    }
    for change in changed.iter().filter(|c| c.status == "deleted") {
        let rel = Path::new(&change.path);
        if rel.components().any(|c| !matches!(c, Component::Normal(_))) {
            return fail("Refusing a path outside the project.");
        }
        fs::remove_file(root.join(rel))
            .map_err(|e| CodeError(format!("cannot remove {}: {e}", change.path)))?;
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
    if !write.is_empty() {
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
        )?;
    }
    Ok(ApplyOutcome {
        applied: true,
        changed,
        conflicts: Vec::new(),
        undo: None,
    })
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
            "https://github.com/owner",
            "https://github.com/owner/re po",
            "git@github.com:-x/repo",
        ] {
            assert_eq!(github_repo(url), None, "{url}");
        }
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
        let snap = snapshot(&from.0, "snap").unwrap();
        let bundle = create_bundle(&from.0, &snap.commit, &[]).unwrap().unwrap();
        import_bundle(&repo, Some(&bundle), &snap.commit, "refs/clanker/chat/base").unwrap();
        let _ = fs::remove_file(bundle);
        configure_repo(&repo, Some("Test"), Some("test@example.com"), None);
        let work = hub.0.join("work");
        assert!(prepare_worktree(
            &repo,
            &work,
            "clanker/chat",
            &snap.commit,
            snap.head.as_deref()
        )
        .unwrap());
        (hub, work, snap)
    }

    fn bring_back(work: &Path, to: &Dir, snap: &Snapshot) -> Snapshot {
        let result = snapshot(work, "result").unwrap();
        let have = recent_commits(&to.0, &snap.commit, 50).unwrap();
        let bundle = create_bundle(work, &result.commit, &have).unwrap();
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
        let full = create_bundle(&from.0, &first.commit, &[]).unwrap().unwrap();
        from.write("small.txt", "x\n");
        let second = snapshot(&from.0, "s").unwrap();
        let part = create_bundle(&from.0, &second.commit, std::slice::from_ref(&first.commit))
            .unwrap()
            .unwrap();
        let (a, b) = (
            fs::metadata(&full).unwrap().len(),
            fs::metadata(&part).unwrap().len(),
        );
        assert!(b * 20 < a, "full {a}, incremental {b}");
        assert!(create_bundle(
            &from.0,
            &second.commit,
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
        assert!(create_bundle(&from.0, "--all", &[]).is_err());
    }

    #[test]
    fn remote_addresses_lose_their_password() {
        assert_eq!(
            public_remote("https://me:token@github.com/o/r.git").as_deref(),
            Some("https://github.com/o/r.git")
        );
        assert_eq!(
            public_remote("git@github.com:o/r.git").as_deref(),
            Some("git@github.com:o/r.git")
        );
        assert_eq!(public_remote("/srv/repo.git"), None);
        assert_eq!(public_remote(r"C:\repo"), None);
    }
}
