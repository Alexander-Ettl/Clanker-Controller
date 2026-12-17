//! Host-only status snapshots. Never use text returned by a worker as a URL, check or file path.
use super::{
    full_sha, path_values, project_scope, published_main, selected_paths, todo_ids, GithubPublic,
    ReviewRequest,
};
use crate::agent_bridge::{append_event, new_id, now_ms, read_events};
use serde_json::{json, Value};
use std::path::Path;
use std::process::Command;

const INVALID: &str = "GitHub returned an ambiguous or out-of-scope pull request.";
fn reconcile(plan: &Value, rows: &Value) -> Result<Value, String> {
    let list = rows.as_array().ok_or(INVALID)?;
    if list.is_empty() {
        return Ok(json!({"status":"awaiting PR"}));
    }
    let [pr] = list.as_slice() else {
        return Err(INVALID.into());
    };
    let repo = plan["repository"].as_str().ok_or(INVALID)?;
    let head = pr["headRefOid"].as_str().ok_or(INVALID)?;
    let files = pr["files"].as_array().ok_or(INVALID)?;
    let paths = selected_paths(&path_values(&plan["paths"])?)?;
    if pr["isCrossRepository"] != false
        || pr["baseRefName"] != "main"
        || pr["headRefName"] != format!("dots/{}", plan["id"].as_str().ok_or(INVALID)?)
        || !full_sha(head)
        || plan["baseSha"] == head
        || files.is_empty()
        || pr["changedFiles"] != files.len()
    {
        return Err(INVALID.into());
    }
    for file in files {
        let path = file["path"].as_str().ok_or(INVALID)?;
        if file["changeType"] == "RENAMED"
            || selected_paths(&[path.into()]).is_err()
            || !paths
                .iter()
                .any(|entry| path == entry || path.starts_with(&format!("{entry}/")))
        {
            return Err(INVALID.into());
        }
    }
    let number = pr["number"].as_u64().filter(|n| *n > 0).ok_or(INVALID)?;
    let status = match pr["state"].as_str() {
        Some("MERGED") => "merged",
        Some("CLOSED") => "closed",
        Some("OPEN") if pr["isDraft"] == true => "draft",
        Some("OPEN") => "open",
        _ => return Err(INVALID.into()),
    };
    let checks = pr["statusCheckRollup"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default();
    let mut result = "unknown";
    for check in checks {
        match check["conclusion"].as_str().or(check["state"].as_str()) {
            Some("SUCCESS") if result == "unknown" => result = "passed",
            Some("SUCCESS" | "SKIPPED" | "NEUTRAL") => {}
            Some(
                "FAILURE" | "ERROR" | "CANCELLED" | "ACTION_REQUIRED" | "TIMED_OUT"
                | "STARTUP_FAILURE",
            ) => {
                result = "failed";
                break;
            }
            _ => result = "pending",
        }
    }
    let mut out = json!({"status":status,"prNumber":number,"headSha":head,"currentChecks":result});
    if let Some([issue]) = pr["closingIssuesReferences"].as_array().map(Vec::as_slice) {
        if let Some(n) = issue["number"].as_u64().filter(|n| *n > 0) {
            if issue["url"] == format!("https://github.com/{repo}/issues/{n}") {
                out["issueNumber"] = json!(n);
            }
        }
    }
    Ok(out)
}

// Replace only the generated suffix of an explicitly selected backlog item. Never
// check it off, reformat the file, follow a symlink, or copy PR text into Markdown.
fn update_todos(root: &Path, plan: &Value, status: &Value) -> Result<bool, String> {
    let ids = todo_ids(
        &plan["todos"]
            .as_array()
            .ok_or(INVALID)?
            .iter()
            .map(|t| t["id"].as_str().unwrap_or_default().into())
            .collect::<Vec<_>>(),
    )?;
    let path = root.join("TODO.md");
    if ids.is_empty()
        || !path
            .symlink_metadata()
            .is_ok_and(|m| m.is_file() && m.len() < 4_000_000)
    {
        return Ok(false);
    }
    let err = "Could not sync TODO.md. Check for concurrent edits.";
    let original = std::fs::read_to_string(&path).map_err(|_| err)?;
    let repo = plan["repository"].as_str().ok_or(INVALID)?;
    let marker = format!(" <!-- dots:{} --> ", plan["id"].as_str().ok_or(INVALID)?);
    let Some(n) = status["prNumber"].as_u64() else {
        return Ok(false);
    };
    let text = format!(
        "{marker}[PR #{n}](https://github.com/{repo}/pull/{n}) · {} · CI {}",
        status["status"].as_str().ok_or(INVALID)?,
        status["currentChecks"].as_str().ok_or(INVALID)?
    );
    let mut updated = String::new();
    for line in original.split_inclusive('\n') {
        let body = line.trim_end_matches(['\n', '\r']);
        let item = body.strip_prefix("- **").unwrap_or("");
        if ids.iter().any(|id| {
            item.strip_prefix(id)
                .is_some_and(|s| s.starts_with(' ') || s.starts_with("**"))
        }) {
            let prefix = match body.split_once(&marker) {
                Some((p, tail)) if tail.ends_with("<!-- /dots -->") => p,
                Some(_) => {
                    updated.push_str(line);
                    continue;
                }
                None => body,
            };
            if !prefix.contains("<!-- dots:") {
                updated.push_str(prefix);
                updated.push_str(&text);
                updated.push_str(" <!-- /dots -->");
                updated.push_str(&line[body.len()..]);
                continue;
            }
        }
        updated.push_str(line);
    }
    if original == updated {
        return Ok(false);
    }
    if std::fs::read_to_string(&path).map_err(|_| err)? != original {
        return Err(err.into());
    }
    clanker_core::chat_store::write_atomic(&path, updated.as_bytes()).map_err(|_| err)?;
    Ok(true)
}

pub(super) fn refresh(raw: Value) -> Result<Value, String> {
    let req: ReviewRequest = serde_json::from_value(raw).map_err(|_| INVALID)?;
    let dir = req.session_dir.join("people");
    let dest = project_scope(&req.session_dir, &req.contact_id, &req.project_id)?;
    let id = &req.plan_id;
    if id.len() != 24 || !id.bytes().all(|c| c.is_ascii_hexdigit()) {
        return Err(INVALID.into());
    }
    let events = read_events(&dir, &req.contact_id);
    let plan = &events
        .iter()
        .find(|e| e["type"] == "github-plan" && e["id"] == *id && e["projectId"] == req.project_id)
        .ok_or(INVALID)?["plan"];
    let repo = published_main(&GithubPublic, &dest.slug)?;
    if plan["repository"] != repo.slug
        || plan["repositoryId"] != repo.id
        || plan["id"] != *id
        || !events.iter().any(|e| {
            e["type"] == "task"
                && e["taskId"] == format!("gh-{id}")
                && e["githubPlanId"] == *id
                && e["repo"]["baseSha"] == plan["baseSha"]
                && e["repo"]["syncMode"] == "github"
                && e["projectId"] == req.project_id
        })
    {
        return Err(INVALID.into());
    }
    let err = "Cannot refresh GitHub status. Check gh authentication and retry.";
    let response=Command::new("gh").args(["pr","list","--repo",&format!("github.com/{}",repo.slug),"--state","all","--head",&format!("dots/{id}"),"--limit","2","--json","number,baseRefName,headRefName,headRefOid,isCrossRepository,isDraft,closingIssuesReferences,changedFiles,files,state,statusCheckRollup"])
        .env("GH_PROMPT_DISABLED","1").env("GH_NO_UPDATE_NOTIFIER","1").output().map_err(|_|err)?;
    if !response.status.success() || response.stdout.len() > 2_000_000 {
        return Err(err.into());
    }
    let snapshot = reconcile(
        plan,
        &serde_json::from_slice(&response.stdout).map_err(|_| err)?,
    )?;
    let prior = events
        .iter()
        .rev()
        .find(|e| e["type"] == "github-status" && e["planId"] == *id);
    if prior.is_some_and(|e| {
        e["snapshot"]["prNumber"].is_number() && e["snapshot"]["prNumber"] != snapshot["prNumber"]
    }) {
        return Err(INVALID.into());
    }
    if project_scope(&req.session_dir, &req.contact_id, &req.project_id)? != dest {
        return Err(INVALID.into());
    }
    update_todos(&dest.root, plan, &snapshot)?;
    if !prior.is_some_and(|e| e["snapshot"] == snapshot) {
        append_event(
            &dir,
            &req.contact_id,
            &json!({"id":new_id(),"ts":now_ms(),"type":"github-status","planId":id,"snapshot":snapshot}),
        )?;
    }
    Ok(snapshot)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn plan() -> Value {
        json!({"id":"abc","repository":"Org/Repo","paths":["src"],"todos":[{"id":"WEB-1"}]})
    }
    #[test]
    fn checks_and_scope_are_for_the_assigned_branch_only() {
        let p = plan();
        let mut pr = json!({"number":3,"baseRefName":"main","headRefName":"dots/abc","headRefOid":"a".repeat(40),
            "isCrossRepository":false,"state":"OPEN","isDraft":true,"changedFiles":1,"files":[{"path":"src/view.ts"}],
            "closingIssuesReferences":[{"number":2,"url":"https://github.com/Org/Repo/issues/2"}],
            "statusCheckRollup":[{"conclusion":"SUCCESS"}]});
        let s = reconcile(&p, &json!([pr])).unwrap();
        assert_eq!(s["currentChecks"], "passed");
        assert_eq!(s["issueNumber"], 2);
        pr["headRefOid"] = json!("c".repeat(40));
        pr["statusCheckRollup"] = json!([{"status":"IN_PROGRESS"}]);
        assert_eq!(
            reconcile(&p, &json!([pr])).unwrap()["currentChecks"],
            "pending"
        );
        for (field, v) in [
            ("changedFiles", json!(2)),
            ("isCrossRepository", json!(true)),
            ("headRefName", json!("dots/other")),
            ("files", json!([{"path":"src2/view.ts"}])),
        ] {
            let mut bad = pr.clone();
            bad[field] = v;
            assert!(reconcile(&p, &json!([bad])).is_err());
        }
        assert!(reconcile(&p, &json!([pr, pr])).is_err());
    }
    #[test]
    fn backlog_update_is_exact_idempotent_and_preserves_user_edits() {
        let root = std::env::temp_dir().join(new_id());
        std::fs::create_dir(&root).unwrap();
        let path = root.join("TODO.md");
        std::fs::write(&path, "- **WEB-10 · other**\r\n- **WEB-1 · original**\r\n").unwrap();
        let mut status = json!({"prNumber":5,"status":"draft","currentChecks":"pending"});
        assert!(update_todos(&root, &plan(), &status).unwrap());
        assert!(!update_todos(&root, &plan(), &status).unwrap());
        status["currentChecks"] = json!("passed");
        assert!(update_todos(&root, &plan(), &status).unwrap());
        let updated = std::fs::read_to_string(&path).unwrap();
        assert!(updated.starts_with("- **WEB-10 · other**\r\n- **WEB-1 · original** "));
        assert_eq!(updated.matches("PR #5").count(), 1);
        assert!(updated.ends_with("passed <!-- /dots -->\r\n"));
        std::fs::write(&path, format!("{} notes", updated.trim_end())).unwrap();
        assert!(!update_todos(&root, &plan(), &status).unwrap());
        std::fs::remove_dir_all(&root).unwrap();
    }
}
