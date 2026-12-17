//! Public GitHub planning and verification. Shared IPC only prepares local plans.
//! The native host invokes send and status separately, outside shared IPC.
#[path = "dots_github_send.rs"]
pub(crate) mod host_send;
use std::collections::BTreeSet;
use std::fs;
use std::path::PathBuf;
use std::process::Command;

use clanker_core::redact::redact;
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use crate::agent_bridge::{append_event, hex, now_ms, read_events};
use crate::agent_bridge_files::is_denied_path;
use crate::dots_batch::{authorize_project, repo_lock};

const VERSION: u8 = 1;
const BASE_REF: &str = "refs/heads/main";
const MAX_API_BYTES: usize = 64 * 1024;
const MAX_PATHS: usize = 12;
const MAX_TODOS: usize = 6;
const UNAVAILABLE: &str = "Couldn't verify this public GitHub repository and published main. Nothing was staged or published.";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Request {
    session_dir: PathBuf,
    contact_id: String,
    project_id: String,
    source_queue_id: String,
    title: String,
    summary: String,
    paths: Vec<String>,
    #[serde(default)]
    todo_ids: Vec<String>,
    expected_preview_key: Option<String>,
}

#[derive(Debug, PartialEq, Eq)]
struct RepoScope {
    root: PathBuf,
    slug: String,
}

struct PublishedMain {
    id: u64,
    slug: String,
    sha: String,
}

trait PublicMetadata {
    fn get(&self, path: &str) -> Result<Value, String>;
}

struct GithubPublic;

impl PublicMetadata for GithubPublic {
    fn get(&self, path: &str) -> Result<Value, String> {
        // Fixed host; path comes only from validated ASCII repo components and fixed routes.
        // No auth, redirects, config file, cookies, or local Git credential helpers.
        let output = Command::new("curl")
            .args([
                "-q",
                "--proto",
                "=https",
                "--noproxy",
                "*",
                "--connect-timeout",
                "4",
                "--max-time",
                "8",
                "--max-filesize",
                "65536",
                "--fail",
                "--silent",
                "--show-error",
                "--header",
                "Accept: application/vnd.github+json",
                "--user-agent",
                "Clanker-Controller",
                &format!("https://api.github.com{path}"),
            ])
            .output()
            .map_err(|_| UNAVAILABLE.to_owned())?;
        if !output.status.success() || output.stdout.len() > MAX_API_BYTES {
            return Err(UNAVAILABLE.into());
        }
        serde_json::from_slice(&output.stdout).map_err(|_| UNAVAILABLE.into())
    }
}

fn segment(value: &str, max: usize, allow_dot: bool) -> bool {
    !value.is_empty()
        && value.len() <= max
        && !matches!(value, "." | "..")
        && value.bytes().all(|b| {
            b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_') || (allow_dot && b == b'.')
        })
}

fn github_slug(remote: &str) -> Option<String> {
    let path = remote
        .strip_prefix("https://github.com/")
        .or_else(|| remote.strip_prefix("git@github.com:"))?;
    let path = path.strip_suffix(".git").unwrap_or(path);
    let (owner, repo) = path.split_once('/')?;
    if !segment(owner, 39, false) || !segment(repo, 100, true) {
        return None;
    }
    Some(format!("{owner}/{repo}"))
}

fn scope(request: &Request) -> Result<RepoScope, String> {
    if !request.session_dir.is_absolute()
        || request.source_queue_id.len() > 128
        || !request
            .source_queue_id
            .split_once(':')
            .is_some_and(|(kind, id)| {
                matches!(kind, "turn" | "scheduled") && segment(id, 100, false)
            })
    {
        return Err("A registered session and one queued task are required.".into());
    }
    project_scope(
        &request.session_dir,
        &request.contact_id,
        &request.project_id,
    )
}

fn project_scope(
    session: &std::path::Path,
    contact: &str,
    project: &str,
) -> Result<RepoScope, String> {
    if !session.is_absolute() {
        return Err("A registered session is required.".into());
    }
    let (_, root) = authorize_project(session, contact, project)?;
    let root = fs::canonicalize(root).map_err(|_| "Project root is unavailable.")?;
    // The local config is destination identity only. Do not fetch, snapshot or read source.
    let top = Command::new("git")
        .arg("-C")
        .arg(&root)
        .args(["rev-parse", "--show-toplevel"])
        .env_remove("GIT_CONFIG_COUNT")
        .env_remove("GIT_CONFIG_PARAMETERS")
        .env_remove("GIT_DIR")
        .env_remove("GIT_WORK_TREE")
        .env_remove("GIT_COMMON_DIR")
        .output()
        .map_err(|_| "Project Git root could not be read.")?;
    if !top.status.success()
        || !std::str::from_utf8(&top.stdout)
            .ok()
            .and_then(|path| fs::canonicalize(path.trim()).ok())
            .is_some_and(|top| top == root)
    {
        return Err("Register the original Git root before preparing a GitHub plan.".into());
    }
    let output = Command::new("git")
        .arg("-C")
        .arg(&root)
        .args(["config", "--local", "--get-all", "remote.origin.url"])
        .env_remove("GIT_CONFIG_COUNT")
        .env_remove("GIT_CONFIG_PARAMETERS")
        .env_remove("GIT_DIR")
        .env_remove("GIT_WORK_TREE")
        .env_remove("GIT_COMMON_DIR")
        .env_remove("GIT_CONFIG")
        .output()
        .map_err(|_| "Project Git config could not be read.")?;
    let raw = std::str::from_utf8(&output.stdout).map_err(|_| "Invalid origin configuration.")?;
    let urls: Vec<_> = raw.lines().collect();
    if !output.status.success() || urls.len() != 1 {
        return Err("Use a registered checkout with one GitHub origin.".into());
    }
    let slug =
        github_slug(urls[0]).ok_or("Origin must name one unambiguous github.com repository.")?;
    Ok(RepoScope { root, slug })
}

fn full_sha(value: &str) -> bool {
    value.len() == 40
        && value
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
        && value.bytes().any(|b| b != b'0')
}

fn published_main(api: &impl PublicMetadata, slug: &str) -> Result<PublishedMain, String> {
    let repo = api.get(&format!("/repos/{slug}"))?;
    let name = repo["full_name"]
        .as_str()
        .filter(|name| name.eq_ignore_ascii_case(slug))
        .ok_or(UNAVAILABLE)?;
    if repo["private"] != false
        || repo["visibility"] != "public"
        || repo["default_branch"] != "main"
        || repo["archived"] != false
        || repo["disabled"] != false
    {
        return Err(UNAVAILABLE.into());
    }
    let id = repo["id"]
        .as_u64()
        .filter(|id| *id != 0)
        .ok_or(UNAVAILABLE)?;
    let reference = api.get(&format!("/repos/{slug}/git/ref/heads/main"))?;
    if reference["ref"] != BASE_REF || reference["object"]["type"] != "commit" {
        return Err(UNAVAILABLE.into());
    }
    let sha = reference["object"]["sha"]
        .as_str()
        .filter(|sha| full_sha(sha))
        .ok_or(UNAVAILABLE)?;
    Ok(PublishedMain {
        id,
        slug: name.to_owned(),
        sha: sha.to_owned(),
    })
}

fn clean_text(value: &str, limit: usize) -> Result<String, String> {
    if value.chars().count() > limit {
        return Err(format!(
            "GitHub plan text is limited to {limit} characters."
        ));
    }
    let clean: String = redact(value.trim())
        .chars()
        .map(|c| match c {
            '@' => '＠',
            '#' => '＃',
            '<' => '＜',
            '>' => '＞',
            c if c.is_control() => ' ',
            c => c,
        })
        .collect();
    if clean.trim().is_empty() {
        return Err("Enter the public title and summary explicitly.".into());
    }
    Ok(clean.trim().to_owned())
}

fn selected_paths(input: &[String]) -> Result<BTreeSet<String>, String> {
    if input.is_empty() || input.len() > MAX_PATHS {
        return Err("Enter 1 to 12 explicit repository-relative files or directories.".into());
    }
    input.iter().map(|input| {
        let path = input.trim().trim_end_matches('/');
        let lower = path.to_ascii_lowercase();
        if path.is_empty() || path.len() > 200 || is_denied_path(path)
            || path.split('/').any(|part| !segment(part, 100, true))
            || lower.split('/').any(|part| part == ".git" || part == ".github")
        {
            return Err("Scope paths must be plain repository-relative file or directory names; protected and workflow paths aren't accepted.".into());
        }
        Ok(path.to_owned())
    }).collect()
}

fn todo_ids(input: &[String]) -> Result<BTreeSet<String>, String> {
    if input.len() > MAX_TODOS {
        return Err("Select at most six delegated TODO IDs.".into());
    }
    input
        .iter()
        .map(|input| {
            let value = input.trim();
            if !segment(value, 64, false) {
                return Err(
                    "TODO IDs must be explicit letters, numbers, underscores or hyphens.".into(),
                );
            }
            Ok(value.to_owned())
        })
        .collect()
}

fn fingerprint(value: &Value) -> String {
    hex(&Sha256::digest(value.to_string().as_bytes()))
}

fn overlaps(
    scope: &BTreeSet<String>,
    events: &[Value],
    project: &str,
    repo_id: u64,
    id: &str,
) -> Vec<Value> {
    events
        .iter()
        .filter(|event| {
            event["type"] == "github-plan"
                && event["projectId"] == project
                && event["plan"]["repositoryId"] == repo_id
                && event["id"] != id
        })
        .filter_map(|event| {
            let other = event["plan"]["paths"].as_array()?;
            let paths: Vec<_> = scope
                .iter()
                .filter(|path| {
                    other.iter().filter_map(Value::as_str).any(|p| {
                        *path == p
                            || path.starts_with(&format!("{p}/"))
                            || p.starts_with(&format!("{path}/"))
                    })
                })
                .take(3)
                .collect();
            (!paths.is_empty()).then(|| json!({"headRef":event["plan"]["headRef"], "paths":paths}))
        })
        .take(8)
        .collect()
}

/// Preview a wire-safe projection without constructing an inbox event or granting anything.
fn worker_preview(plan: &Value) -> Value {
    json!({
        "version": VERSION,
        "kind": "github-edit-preview",
        "repo": {"name":plan["repository"], "baseRef":plan["baseRef"],
            "baseSha":plan["baseSha"], "headRef":plan["headRef"]},
        "scope": {"title":plan["title"], "summary":plan["summary"], "paths":plan["paths"]},
        "capabilities": {"publish":false, "apply":false, "ci":false, "localTools":false},
        "resultFields": ["summary", "prUrl", "headSha", "currentChecks"],
        "instructions": "Use only the pinned published repository and allowed paths. Return a summary and the PR URL, head SHA and current checks only when independently verified; otherwise state what is unavailable. This preview grants no actions.",
    })
}

fn process(raw: &Value, api: &impl PublicMetadata, stage: bool) -> Result<Value, String> {
    let request: Request =
        serde_json::from_value(raw.clone()).map_err(|_| "Invalid GitHub plan input.")?;
    let paths = selected_paths(&request.paths)?;
    let todos = todo_ids(&request.todo_ids)?;
    let title = clean_text(&request.title, 120)?;
    let summary = clean_text(&request.summary, 1200)?;
    let destination = scope(&request)?;
    let published = published_main(api, &destination.slug)?;
    let identity = fingerprint(&json!([
        VERSION,
        request.project_id,
        request.contact_id,
        request.source_queue_id,
    ]));
    let id = &identity[..24];
    let repo_url = format!("https://github.com/{}", published.slug);
    let plan = json!({
        "version":VERSION, "id":id, "repositoryId":published.id, "repository":published.slug,
        "visibility":"public", "repositoryUrl":repo_url, "baseUrl":format!("{repo_url}/commit/{}", published.sha),
        "baseRef":BASE_REF, "baseSha":published.sha, "headRef":format!("refs/heads/dots/{id}"),
        "expectedInitialHead":published.sha, "title":title, "summary":summary,
        "paths":paths, "todos":todos.into_iter().map(|id| json!({"id":id,"status":"planned"})).collect::<Vec<_>>(),
        "issueIntent":"one", "pullRequestIntent":"one-draft", "publishingEnabled":false, "autoApply":false,
        "sendStatus":"pending-owner-verification", "sendEnabled":false,
        "ciStatus":"not-started", "evidence":[],"identityVerified":false,
    });
    let envelope = worker_preview(&plan);
    let confirmation = fingerprint(&json!([
        request.project_id,
        request.contact_id,
        destination.root,
        plan,
        envelope,
    ]));
    let lock = repo_lock(&destination.root);
    let _guard = lock
        .lock()
        .map_err(|_| "GitHub plan storage is unavailable.")?;
    if scope(&request)? != destination {
        return Err("Project or GitHub origin changed. Prepare it again.".into());
    }
    let people = request.session_dir.join("people");
    let events = read_events(&people, &request.contact_id);
    let warning = overlaps(&paths, &events, &request.project_id, published.id, id);
    if !stage {
        return Ok(
            json!({"status":"preview", "previewKey":confirmation, "plan":plan, "workerPreview":envelope, "overlaps":warning}),
        );
    }
    if request.expected_preview_key.as_deref() != Some(confirmation.as_str()) {
        return Err(
            "The published main, destination, or plan changed after preview. Nothing was staged."
                .into(),
        );
    }
    if let Some(prior) = events
        .iter()
        .find(|e| e["type"] == "github-plan" && e["id"] == id)
    {
        if prior["previewKey"] != confirmation {
            return Err("This queued item already has a GitHub plan. Review the existing plan in People; nothing was replaced.".into());
        }
        return Ok(
            json!({"status":"staged", "duplicate":true, "plan":prior["plan"], "overlaps":prior["overlaps"]}),
        );
    }
    let event = json!({
        "id": id, "ts": now_ms(), "type": "github-plan", "from":"me", "projectId":request.project_id,
        "previewKey":confirmation, "plan":plan, "overlaps":warning,
    });
    append_event(&people, &request.contact_id, &event)?;
    Ok(json!({"status":"staged", "duplicate":false, "plan":plan, "overlaps":warning}))
}

pub(crate) fn preview(params: &Value) -> Result<Value, String> {
    process(params, &GithubPublic, false)
}

pub(crate) fn stage(params: &Value) -> Result<Value, String> {
    process(params, &GithubPublic, true)
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ReviewRequest {
    session_dir: PathBuf,
    contact_id: String,
    project_id: String,
    plan_id: String,
}

fn path_values(value: &Value) -> Result<Vec<String>, String> {
    value
        .as_array()
        .ok_or("Missing path scope.")?
        .iter()
        .map(|path| {
            path.as_str()
                .map(ToOwned::to_owned)
                .ok_or_else(|| "Invalid path scope.".into())
        })
        .collect()
}

// The approval button and any future authenticated provider live in the extension host.
// This shared RPC is read-only and cannot accept a confirmation, capability, or provider result.
fn review_plan(raw: &Value, api: &impl PublicMetadata) -> Result<Value, String> {
    let request: ReviewRequest =
        serde_json::from_value(raw.clone()).map_err(|_| "Invalid GitHub review request.")?;
    if request.plan_id.len() != 24
        || !request
            .plan_id
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
    {
        return Err("Unknown staged GitHub plan.".into());
    }
    let destination = project_scope(
        &request.session_dir,
        &request.contact_id,
        &request.project_id,
    )?;
    let events = read_events(&request.session_dir.join("people"), &request.contact_id);
    let mut matching = events.iter().filter(|event| {
        event["type"] == "github-plan"
            && event["projectId"] == request.project_id
            && event["id"] == request.plan_id
    });
    let plan = &matching.next().ok_or("Unknown staged GitHub plan.")?["plan"];
    if matching.next().is_some() {
        return Err(
            "Conflicting local receipts. Review the existing plan before proceeding.".into(),
        );
    }
    let paths = path_values(&plan["paths"])?;
    if plan["version"] != VERSION
        || plan["id"] != request.plan_id
        || plan["baseRef"] != BASE_REF
        || plan["visibility"] != "public"
        || plan["issueIntent"] != "one"
        || plan["pullRequestIntent"] != "one-draft"
        || plan["headRef"] != format!("refs/heads/dots/{}", request.plan_id)
        || plan["baseSha"] != plan["expectedInitialHead"]
        || plan["publishingEnabled"] != false
        || plan["sendEnabled"] != false
        || plan["autoApply"] != false
        || plan["evidence"] != json!([])
        || clean_text(plan["title"].as_str().unwrap_or_default(), 120)? != plan["title"]
        || clean_text(plan["summary"].as_str().unwrap_or_default(), 1200)? != plan["summary"]
        || json!(selected_paths(&paths)?) != plan["paths"]
    {
        return Err("The staged GitHub plan could not be verified.".into());
    }
    let published = published_main(api, &destination.slug)?;
    if plan["repositoryId"] != published.id
        || plan["repository"] != published.slug
        || plan["baseSha"] != published.sha
        || project_scope(
            &request.session_dir,
            &request.contact_id,
            &request.project_id,
        )? != destination
    {
        return Err(
            "Published main, the repository, or project authorization changed. Nothing was sent."
                .into(),
        );
    }
    let envelope = worker_preview(plan);
    Ok(json!({
        "status":"review-only", "ownerApprovalRecorded":false, "sendEnabled":false, "publishingEnabled":false,
        "workerPreview":envelope,
        "reviewFingerprint":fingerprint(&json!([VERSION, published.id, envelope])),
        "reconciliation":json!({"status":"publisher-unavailable","currentChecks":"unknown"}),
    }))
}

pub(crate) fn review(params: &Value) -> Result<Value, String> {
    review_plan(params, &GithubPublic)
}

#[path = "dots_github_status.rs"]
mod status;

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    const DOT: &str = "dot-contact-demo";
    const SHA_A: &str = "0123456789abcdef0123456789abcdef01234567";
    const SHA_B: &str = "1123456789abcdef0123456789abcdef01234567";

    struct Fixture {
        base: PathBuf,
        session: PathBuf,
    }

    impl Fixture {
        fn new() -> Self {
            let base = std::env::temp_dir().join(format!(
                "clanker-github-plan-{}",
                crate::agent_bridge::new_id()
            ));
            let session = base.join("session");
            let root = base.join("repo");
            fs::create_dir_all(&root).unwrap();
            fs::create_dir_all(session.join("people")).unwrap();
            let git = |args: &[&str]| {
                assert!(Command::new("git")
                    .arg("-C")
                    .arg(&root)
                    .args(args)
                    .status()
                    .unwrap()
                    .success());
            };
            git(&["init", "-q"]);
            git(&[
                "config",
                "--local",
                "remote.origin.url",
                "https://github.com/TestOrg/OneRepo.git",
            ]);
            fs::write(root.join("private-work.txt"), "not part of GitHub scope").unwrap();
            fs::write(
                session.join("projects.json"),
                json!([{"id":"demo","root":root}]).to_string(),
            )
            .unwrap();
            fs::write(
                session.join("routing-config.json"),
                json!({"never_send":[]}).to_string(),
            )
            .unwrap();
            fs::write(session.join("people/bridge.json"),
                json!({"agents":[{"contactId":DOT,"projects":["demo"],"tokenSha256":"a".repeat(64)}]}).to_string()).unwrap();
            Self { base, session }
        }

        fn request(&self) -> Value {
            json!({
                "sessionDir":self.session,"contactId":DOT,"projectId":"demo","sourceQueueId":"turn:task-1",
                "title":"Update parser","summary":"Update examples; see @example #42 <brief>",
                "paths":["src/parser.rs"],"todoIds":["DOC-7"],
            })
        }

        fn events(&self) -> Vec<Value> {
            read_events(&self.session.join("people"), DOT)
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.base);
        }
    }

    struct Fake {
        sha: &'static str,
        ref_name: &'static str,
        repo_id: u64,
        private: bool,
        access: bool,
        calls: RefCell<Vec<String>>,
    }

    impl Default for Fake {
        fn default() -> Self {
            Self {
                sha: SHA_A,
                ref_name: BASE_REF,
                repo_id: 42,
                private: false,
                access: true,
                calls: RefCell::default(),
            }
        }
    }

    #[test]
    fn only_a_current_staged_plan_can_be_sent_and_no_local_state_is_included() {
        let f = Fixture::new();
        let api = Fake::default();
        let mut req = f.request();
        req["expectedPreviewKey"] = process(&req, &api, false).unwrap()["previewKey"].clone();
        assert!(host_send::send(&req, &api).is_err());
        process(&req, &api, true).unwrap();
        assert!(host_send::send(
            &req,
            &Fake {
                sha: SHA_B,
                ..Fake::default()
            }
        )
        .is_err());
        assert_eq!(host_send::send(&req, &api).unwrap()["duplicate"], false);
        assert_eq!(host_send::send(&req, &api).unwrap()["duplicate"], true);
        let events = f.events();
        assert_eq!(events.len(), 2);
        let task = &events[1];
        assert_eq!(task["type"], "task");
        assert_eq!(task["repo"]["baseSha"], SHA_A);
        assert_eq!(task["autoApply"], false);
        assert!(task.get("batchId").is_none());
        for local in [
            "sessionDir",
            "chatId",
            "private-work",
            "checkoutRoot",
            "baseDelta",
            "attachments",
            "contextAttachmentId",
            "DOC-7",
            "applyOnDone",
        ] {
            assert!(!task.to_string().contains(local));
        }
    }
    impl PublicMetadata for Fake {
        fn get(&self, path: &str) -> Result<Value, String> {
            self.calls.borrow_mut().push(path.into());
            if !self.access {
                return Err(UNAVAILABLE.into());
            }
            match path {
                "/repos/TestOrg/OneRepo" => Ok(json!({
                    "id":self.repo_id, "full_name":"TestOrg/OneRepo", "private":self.private,
                    "visibility":if self.private {"private"} else {"public"}, "default_branch":"main",
                    "archived":false,"disabled":false,
                })),
                "/repos/TestOrg/OneRepo/git/ref/heads/main" => Ok(json!({
                    "ref":self.ref_name,"object":{"type":"commit","sha":self.sha},
                })),
                _ => Err("Unexpected GitHub route".into()),
            }
        }
    }

    #[test]
    fn one_owner_planned_intent_is_immutable_and_does_not_dispatch() {
        let f = Fixture::new();
        let fake = Fake::default();
        // Full Access is irrelevant to the separate staging lane.
        fs::write(
            f.session.join("clanker-settings.json"),
            r#"{"aiChatPanel.permissionMode":"ask"}"#,
        )
        .unwrap();
        let mut input = f.request();
        let preview = process(&input, &fake, false).unwrap();
        assert!(f.events().is_empty());
        assert_eq!(preview["plan"]["baseSha"], SHA_A);
        assert_eq!(preview["plan"]["expectedInitialHead"], SHA_A);
        assert_eq!(preview["plan"]["repositoryId"], 42);
        assert_eq!(
            preview["plan"]["headRef"],
            format!(
                "refs/heads/dots/{}",
                preview["plan"]["id"].as_str().unwrap()
            )
        );
        assert_eq!(preview["plan"]["pullRequestIntent"], "one-draft");
        assert_eq!(
            preview["plan"]["summary"],
            "Update examples; see ＠example ＃42 ＜brief＞"
        );
        assert_eq!(
            preview["plan"]["todos"],
            json!([{"id":"DOC-7","status":"planned"}])
        );
        assert_eq!(preview["plan"]["evidence"], json!([]));
        assert_eq!(preview["plan"]["autoApply"], false);
        assert_eq!(preview["plan"]["publishingEnabled"], false);
        assert_eq!(preview["plan"]["sendEnabled"], false);
        let wire = &preview["workerPreview"];
        assert_eq!(wire["repo"]["baseSha"], SHA_A);
        assert_eq!(wire["scope"]["paths"], json!(["src/parser.rs"]));
        assert_eq!(
            wire["capabilities"],
            json!({"publish":false,"apply":false,"ci":false,"localTools":false})
        );
        for hidden in [
            "local checkout",
            "sessionDir",
            "contactId",
            "projectId",
            "DOC-7",
            "sourceQueueId",
            "previewKey",
            "evidence",
        ] {
            assert!(!wire.to_string().contains(hidden));
        }
        input["expectedPreviewKey"] = preview["previewKey"].clone();
        let first = process(&input, &fake, true).unwrap();
        let retry = process(&input, &fake, true).unwrap();
        assert_eq!(first["status"], "staged");
        assert_eq!(first["duplicate"], false);
        assert_eq!(retry["plan"], first["plan"]);
        assert_eq!(retry["duplicate"], true);
        let events = f.events();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0]["type"], "github-plan");
        assert!(crate::agent_bridge_work::outbox(&events, &["demo".into()]).is_empty());
        for hidden in [
            "private-work",
            "sessionDir",
            "worktree",
            "contextAttachmentId",
            "baseDeltaAttachmentId",
            "chatId",
            "prompt",
        ] {
            assert!(!events[0].to_string().contains(hidden));
        }
        let mut conflict = input.clone();
        conflict["summary"] = json!("An edited queued delivery");
        conflict["expectedPreviewKey"] =
            process(&conflict, &fake, false).unwrap()["previewKey"].clone();
        assert!(process(&conflict, &fake, true)
            .unwrap_err()
            .contains("already has"));
        assert_eq!(f.events().len(), 1);
        let mut sibling = f.request();
        sibling["sourceQueueId"] = json!("turn:task-2");
        sibling["paths"] = json!(["src"]);
        let next = process(&sibling, &fake, false).unwrap();
        assert_eq!(next["overlaps"].as_array().unwrap().len(), 1);
    }

    #[test]
    fn no_staging_with_missing_confirmation_revoked_grant_or_drift() {
        let f = Fixture::new();
        let fake = Fake::default();
        let mut input = f.request();
        assert!(process(&input, &fake, true).is_err());
        let preview = process(&input, &fake, false).unwrap();
        input["expectedPreviewKey"] = preview["previewKey"].clone();
        for changed in [
            Fake {
                sha: SHA_B,
                ..Default::default()
            },
            Fake {
                repo_id: 43,
                ..Default::default()
            },
            Fake {
                ref_name: "refs/heads/review",
                ..Default::default()
            },
            Fake {
                private: true,
                ..Default::default()
            },
            Fake {
                access: false,
                ..Default::default()
            },
        ] {
            assert!(process(&input, &changed, true).is_err());
        }
        assert!(f.events().is_empty());
        let blocked = Fake::default();
        fs::write(
            f.session.join("routing-config.json"),
            json!({"never_send":["demo"]}).to_string(),
        )
        .unwrap();
        assert!(process(&input, &blocked, true).is_err());
        assert!(
            blocked.calls.borrow().is_empty(),
            "revocation precludes external metadata request"
        );
    }

    fn staged(f: &Fixture, api: &Fake) -> Value {
        let mut input = f.request();
        input["expectedPreviewKey"] = process(&input, api, false).unwrap()["previewKey"].clone();
        process(&input, api, true).unwrap()["plan"].clone()
    }

    #[test]
    fn native_review_readback_is_exact_scoped_and_can_never_record_approval() {
        let f = Fixture::new();
        let fake = Fake::default();
        let plan = staged(&f, &fake);
        let mut input = json!({
            "sessionDir":f.session, "contactId":DOT, "projectId":"demo", "planId":plan["id"]
        });
        let result = review_plan(&input, &fake).unwrap();
        assert_eq!(result["workerPreview"], worker_preview(&plan));
        assert_eq!(result["ownerApprovalRecorded"], false);
        assert_eq!(result["publishingEnabled"], false);
        assert_eq!(result["sendEnabled"], false);
        assert_eq!(result["reconciliation"]["status"], "publisher-unavailable");
        assert_eq!(review_plan(&input, &fake).unwrap(), result);
        assert_eq!(f.events().len(), 1);
        assert!(crate::agent_bridge_work::outbox(&f.events(), &["demo".into()]).is_empty());
        assert!(review_plan(
            &input,
            &Fake {
                sha: SHA_B,
                ..Default::default()
            }
        )
        .is_err());

        input["ownerApproval"] = json!(true);
        let no_calls = Fake::default();
        assert!(review_plan(&input, &no_calls).is_err());
        assert!(no_calls.calls.borrow().is_empty());
        input.as_object_mut().unwrap().remove("ownerApproval");
        fs::write(
            f.session.join("routing-config.json"),
            json!({"never_send":["demo"]}).to_string(),
        )
        .unwrap();
        assert!(review_plan(&input, &no_calls).is_err());
        assert!(no_calls.calls.borrow().is_empty());
    }

    #[test]
    fn plan_does_not_accept_local_or_authorization_payloads() {
        let f = Fixture::new();
        for key in [
            "autoApply",
            "attachments",
            "context",
            "headRef",
            "ownerApproval",
            "ciLogs",
        ] {
            let mut input = f.request();
            input[key] = json!("not valid for a planning request");
            let fake = Fake::default();
            assert!(process(&input, &fake, false).is_err());
            assert!(fake.calls.borrow().is_empty());
        }
        let mut input = f.request();
        input["paths"] = json!([".github/workflows/ci.yml"]);
        assert!(process(&input, &Fake::default(), false).is_err());
        assert!(f.events().is_empty());
    }
}
