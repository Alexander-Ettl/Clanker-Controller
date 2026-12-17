//! Local host entry point only. No RPC, GitHub token or ambient GitHub writes.
//! The caller confirms the exact public preview in native UI before invoking this.
use super::{process, scope, GithubPublic, PublicMetadata, Request};
use crate::agent_bridge::{append_event, new_id, now_ms, read_events};
use serde_json::{json, Value};
use std::io::Read;

pub(crate) fn run(status: bool) -> Result<Value, String> {
    let mut bytes = vec![];
    std::io::stdin()
        .take(32769)
        .read_to_end(&mut bytes)
        .map_err(|_| "Cannot read GitHub plan.")?;
    if bytes.len() > 32768 {
        return Err("GitHub plan is too large.".into());
    }
    let req: Value = serde_json::from_slice(&bytes).map_err(|_| "Invalid GitHub plan.")?;
    if status {
        super::status::refresh(req)
    } else {
        send(&req, &GithubPublic)
    }
}

pub(super) fn send(raw: &Value, api: &impl PublicMetadata) -> Result<Value, String> {
    let request: Request =
        serde_json::from_value(raw.clone()).map_err(|_| "Invalid GitHub plan.")?;
    let key = request
        .expected_preview_key
        .as_deref()
        .ok_or("Confirm the public preview first.")?;
    // Use only regenerated public fields, even if a stored event is edited.
    let verified = process(raw, api, false)?;
    if verified["previewKey"] != key {
        return Err("The destination or plan changed. Preview again.".into());
    }
    let plan = &verified["plan"];
    let id = plan["id"].as_str().ok_or("Missing plan ID.")?;
    let task = format!("gh-{id}");
    let people = request.session_dir.join("people");
    let lock = people.join(format!(".sending-{id}"));
    let _claim =
        std::fs::File::create_new(&lock).map_err(|_| "This GitHub task is already being sent.")?;
    let result = (|| {
        let events = read_events(&people, &request.contact_id);
        if !events.iter().any(|e| {
            e["type"] == "github-plan"
                && e["id"] == id
                && e["previewKey"] == key
                && e["plan"] == *plan
        }) {
            return Err("Stage the confirmed plan first.".into());
        }
        let receipt = |duplicate| json!({"taskId":task,"duplicate":duplicate,"planId":id});
        if events
            .iter()
            .any(|e| e["type"] == "task" && e["taskId"] == task)
        {
            return Ok(receipt(true));
        }
        let dest = scope(&request)?;
        if dest.slug != plan["repository"].as_str().unwrap_or_default() {
            return Err("GitHub repository changed.".into());
        }
        let instructions = format!(
            "Use Astra. Work now in a clean clone of the specified public repository at baseSha, only within the listed paths. No local project files, chat, history or credentials. With your own authorized GitHub connection, create or reuse one issue and one draft PR to main on workBranch. Link the issue with Closes #NUMBER. Identify both with <!-- clanker-{id} -->. Include exact AI disclosure on behalf of the owner, run repository checks, repair CI and refine the same PR on follow-ups. For UI include inspected hosted tight screenshots, plus GIF for motion. Never merge, tag, change workflows or use force push. Return the issue and PR URLs, branch, tested commit SHA and checks. If publishing is unavailable, submit only the task diff against baseSha via clanker_submit_patch for local review. Split large uploads into roughly 16 KB parts. Mark done once the patch is stored. Never paste patches into messages."
        );
        let event = json!({
            "type":"task","via":"local","id":new_id(),"taskId":task,"ts":now_ms(),
            "projectId":request.project_id,"title":plan["title"],"intent":"edit","autoApply":false,
            "githubPlanId":id,"sourceQueueId":request.source_queue_id,
            "prompt":format!("{}\n{}\nAllowed paths: {}\n{}",plan["title"].as_str().unwrap_or_default(),plan["summary"].as_str().unwrap_or_default(),plan["paths"],instructions),
            "repo":{"baseSha":plan["baseSha"],"remote":plan["repositoryUrl"],"baseBranch":"main",
                "workBranch":format!("dots/{id}"),"syncMode":"github","returnMode":"branch",
                "paths":plan["paths"],"instructions":instructions}
        });
        append_event(&people, &request.contact_id, &event)?;
        Ok(receipt(false))
    })();
    drop(_claim);
    let _ = std::fs::remove_file(lock);
    result
}
