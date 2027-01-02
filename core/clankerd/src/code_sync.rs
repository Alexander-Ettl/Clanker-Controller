//! This computer's side of moving code to another machine and back.
//!
//! Sending never changes the folder. Fetching only writes `refs/clanker/<chat>/…`. The folder changes
//! when the user asks for it, through [`apply`], and [`undo`] takes it back.

use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::thread;

use clanker_core::chat_store::is_valid_chat_id;
use clanker_core::code_transfer as code;
use clanker_protocol::RpcError;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::agent_bridge_events::{b64_decode, b64_encode};
use crate::frames::ERR_INVALID_PARAMS;
use crate::hub_code::{
    code_err, to_value, GetParams, KnownResult, PrepareParams, PrepareResult, PutParams,
    ResultInfo, CHUNK, ERR_CODE, INLINE_BUNDLE_MAX, MAX_UPLOAD,
};
use crate::nodes::NodeLink;

pub const ERR_NO_REPO: &str = "NO_REPO";
pub const METHOD_CODE_KNOWN: &str = "clanker/code.known";
pub const METHOD_CODE_PUT: &str = "clanker/code.put";
pub const METHOD_CODE_PREPARE: &str = "clanker/code.prepare";
pub const METHOD_CODE_STAGE: &str = "clanker/code.stage";
pub const METHOD_CODE_RESULT: &str = "clanker/code.result";
pub const METHOD_CODE_GET: &str = "clanker/code.get";
pub const METHOD_CODE_ATTACH: &str = "clanker/code.attach";

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncParams {
    #[serde(default)]
    pub node_id: String,
    pub dir: String,
    pub chat_id: String,
    #[serde(default)]
    pub name: String,
    /// Applying: write files that conflict too, with conflict marks.
    #[serde(default)]
    pub marks: bool,
}

impl SyncParams {
    pub fn check(&self) -> Result<PathBuf, RpcError> {
        if !is_valid_chat_id(&self.chat_id) || self.chat_id.ends_with(".lock") {
            return Err(RpcError::new(ERR_INVALID_PARAMS, "invalid chatId"));
        }
        let dir = PathBuf::from(&self.dir);
        if !dir.is_absolute() {
            return Err(RpcError::new(ERR_INVALID_PARAMS, "dir must be absolute"));
        }
        Ok(dir)
    }
    fn base_ref(&self) -> String {
        format!("refs/clanker/{}/base", self.chat_id)
    }
    fn result_ref(&self) -> String {
        format!("refs/clanker/{}/result", self.chat_id)
    }
    fn undo_ref(&self) -> String {
        format!("refs/clanker/{}/undo", self.chat_id)
    }
    fn brought_ref(&self) -> String {
        format!("refs/clanker/{}/brought", self.chat_id)
    }
}

#[derive(Debug, Deserialize)]
pub struct FoldersParams {
    pub dirs: Vec<PathBuf>,
}

/// Which of these folders is the project a hub calls by its key. Folders without history are left out.
pub fn project_keys(params: &FoldersParams) -> Value {
    let key = |dir: &PathBuf| {
        let root = code::repo_root(dir).ok()?;
        let origin = code::read_identity(&root).origin;
        Some(json!({
            "dir": dir, "project": code::project_key(&root).ok()?,
            "origin": origin.as_deref().map(code::origin_key),
        }))
    };
    let found: Vec<Value> = params
        .dirs
        .chunks(8)
        .flat_map(|some| {
            thread::scope(|scope| {
                let asked: Vec<_> = some
                    .iter()
                    .map(|dir| scope.spawn(move || key(dir)))
                    .collect();
                asked
                    .into_iter()
                    .filter_map(|one| one.join().ok().flatten())
                    .collect::<Vec<_>>()
            })
        })
        .collect();
    json!({ "projects": found })
}

fn from_value<T: serde::de::DeserializeOwned>(value: Value) -> Result<T, RpcError> {
    serde_json::from_value(value).map_err(code_err)
}

/// The client may still talk to the agent there, only without this folder's code.
fn no_repo(e: code::CodeError) -> RpcError {
    let expected = e.0.starts_with("This folder is not a Git repository")
        || e.0.starts_with("This repository has no commits yet");
    if expected {
        RpcError::new(ERR_NO_REPO, e.0)
    } else {
        code_err(e)
    }
}

/// Uploads a file in chunks and returns its id on the hub.
pub fn upload(link: &mut NodeLink, file: &Path) -> Result<String, RpcError> {
    let mut source = fs::File::open(file).map_err(code_err)?;
    let (mut id, mut offset) = (String::new(), 0u64);
    let mut buf = Vec::with_capacity(CHUNK);
    loop {
        buf.clear();
        Read::by_ref(&mut source)
            .take(CHUNK as u64)
            .read_to_end(&mut buf)
            .map_err(code_err)?;
        if buf.is_empty() && !id.is_empty() {
            return Ok(id);
        }
        let done = link.call(
            METHOD_CODE_PUT,
            to_value(&PutParams {
                upload: id,
                offset,
                data: b64_encode(&buf),
            })?,
        )?;
        id = done["upload"].as_str().unwrap_or_default().to_owned();
        offset += buf.len() as u64;
        if buf.is_empty() {
            return Ok(id);
        }
    }
}

pub fn send(link: &mut NodeLink, params: &SyncParams, stage: bool) -> Result<Value, RpcError> {
    if stage
        && link
            .welcome
            .pointer("/hub/codeStage")
            .and_then(Value::as_bool)
            != Some(true)
    {
        return Ok(json!({"staged":false}));
    }
    let dir = params.check()?;
    let root = code::repo_root(&dir).map_err(no_repo)?;
    // Keep transfer acknowledgement separate from the base used by Bring here.
    // Even a conflicting merge can reuse every object that reached this hub.
    let sent_ref = format!("refs/clanker/{}/sent", params.chat_id);
    let before = code::resolve_ref(&root, &params.base_ref()).ok();
    let last = code::resolve_ref(&root, &sent_ref).ok();
    let previous = last.as_deref().or(before.as_deref());
    if stage && previous.is_none() {
        return Ok(json!({"staged":false}));
    }
    let snap = code::remote_snapshot(&root, "Clanker: sent from another computer", previous)
        .map_err(no_repo)?;
    let project = code::project_key_for_head(&root, snap.head.as_deref()).map_err(no_repo)?;
    let mut ask = |commits: &[String]| -> Result<KnownResult, RpcError> {
        from_value(link.call(
            METHOD_CODE_KNOWN,
            json!({ "project": project, "chatId": params.chat_id, "commits": commits }),
        )?)
    };
    let quick = (previous == Some(snap.commit.as_str()))
        .then(|| ask(std::slice::from_ref(&snap.commit)))
        .transpose()?;
    let known = if let Some(hit) = quick.filter(|k| k.known.contains(&snap.commit)) {
        hit
    } else {
        // A replaced hub can have the same address but no previous objects.
        let mut commits = code::recent_commits(&root, &snap.commit, 400).map_err(code_err)?;
        for id in last.iter().chain(before.iter()) {
            if !commits.contains(id) {
                commits.push(id.clone());
            }
        }
        ask(&commits)?
    };
    if stage && known.known.contains(&snap.commit) {
        return Ok(json!({"staged":true, "bytes":0}));
    }
    let who = code::read_identity(&root);
    if stage {
        // Never introduce new branch history to a hub on a keystroke. A chat
        // awaiting conflict resolution may still be on a different base.
        let shared = known.place.as_ref().is_some_and(|p| {
            p.project == project
                && p.origin.as_deref().map(code::origin_key)
                    == who.origin.as_deref().map(code::origin_key)
        });
        if !shared
            || !snap
                .head
                .as_ref()
                .is_some_and(|id| known.known.contains(id))
        {
            return Ok(json!({"staged":false}));
        }
    }
    let bundle = if known.known.contains(&snap.commit) {
        None
    } else {
        let prior = last
            .iter()
            .chain(before.iter())
            .find(|id| known.known.contains(id));
        code::incremental_bundle(
            &root,
            &[&snap.commit],
            &known.known,
            prior.map(String::as_str),
        )
        .map_err(code_err)?
    };
    let supports_inline = link
        .welcome
        .pointer("/hub/codeInline")
        .and_then(Value::as_bool)
        == Some(true);
    let mut sent = 0;
    let mut upload_id = None;
    let mut inline_bundle = None;
    if let Some(file) = &bundle {
        sent = fs::metadata(file).map_or(0, |m| m.len());
        if supports_inline && sent <= INLINE_BUNDLE_MAX {
            let bytes = fs::read(file);
            let _ = fs::remove_file(file);
            inline_bundle = Some(b64_encode(&bytes.map_err(code_err)?));
        } else {
            let id = upload(link, file);
            let _ = fs::remove_file(file);
            upload_id = Some(id?);
        }
    }
    let done: PrepareResult = from_value(link.call(
        if stage {
            METHOD_CODE_STAGE
        } else {
            METHOD_CODE_PREPARE
        },
        to_value(&PrepareParams {
            project,
            name: params.name.clone(),
            chat_id: params.chat_id.clone(),
            upload: upload_id,
            bundle: inline_bundle,
            commit: snap.commit.clone(),
            head: snap.head.clone(),
            user_name: who.name,
            user_email: who.email,
            origin: who.origin,
        })?,
    )?)?;
    if last.as_deref() != Some(&snap.commit) {
        code::import_bundle(&root, None, &snap.commit, &sent_ref).map_err(code_err)?;
    }
    if stage {
        return Ok(json!({"staged":true, "bytes":sent}));
    }
    // Keep the sent state here too: the result is compared with it, even after a clean-up.
    if done.conflicts.is_empty() && before.as_deref() != Some(snap.commit.as_str()) {
        code::import_bundle(&root, None, &snap.commit, &params.base_ref()).map_err(code_err)?;
    }
    // The chat may have been opened in a subfolder of the repository.
    let sub = fs::canonicalize(&dir)
        .ok()
        .zip(fs::canonicalize(&root).ok())
        .and_then(|(d, r)| d.strip_prefix(r).ok().map(Path::to_path_buf))
        .unwrap_or_default();
    let sub: Vec<String> = sub
        .components()
        .map(|c| c.as_os_str().to_string_lossy().into_owned())
        .collect();
    let separator = if done.place.dir.contains('\\') {
        "\\"
    } else {
        "/"
    };
    let cwd = std::iter::once(done.place.dir.clone())
        .chain(sub)
        .collect::<Vec<_>>()
        .join(separator);
    let committed = if done.created {
        code::committed_secrets(&root, &snap.commit)
    } else if let Some(before) = &before {
        if before == &snap.commit {
            Vec::new()
        } else {
            code::committed_secrets_added(&root, before, &snap.commit)
        }
    } else {
        code::committed_secrets(&root, &snap.commit)
    };
    let (pushed, on_default) = snap
        .head
        .as_deref()
        .map_or((false, false), |h| code::push_status(&root, h));
    Ok(json!({
        "place": done.place,
        "cwd": cwd,
        "committedSecrets": committed,
        "created": done.created,
        "conflicts": done.conflicts,
        "skipped": snap.skipped,
        "branch": snap.branch,
        "uncommitted": snap.head.as_deref() != Some(snap.commit.as_str()),
        "pushed": pushed,
        "onDefaultBranch": on_default,
        "bytes": sent,
    }))
}

pub fn fetch(link: &mut NodeLink, params: &SyncParams) -> Result<Value, RpcError> {
    let root = code::repo_root(&params.check()?).map_err(code_err)?;
    // Not the state of the folder with its uncommitted work: a computer that named it as the common start
    // could replace that work without a conflict.
    let mut have = match code::head_commit(&root) {
        Some(head) => code::recent_commits(&root, &head, 400).map_err(code_err)?,
        None => Vec::new(),
    };
    for ref_name in [params.result_ref(), params.base_ref()] {
        if let Ok(id) = code::resolve_ref(&root, &ref_name) {
            if !have.contains(&id) {
                have.push(id);
            }
        }
    }
    let info: ResultInfo = from_value(link.call(
        METHOD_CODE_RESULT,
        json!({ "chatId": params.chat_id, "have": have, "inline": true }),
    )?)?;
    let mut bundle = None;
    if info.size > MAX_UPLOAD {
        return Err(RpcError::new(ERR_CODE, "The result is too large to fetch."));
    }
    if let Some(encoded) = &info.bundle {
        if encoded.len() > (INLINE_BUNDLE_MAX as usize * 4 / 3) + 16 {
            return Err(RpcError::new(
                ERR_CODE,
                "The download is longer than announced.",
            ));
        }
        let bytes = b64_decode(encoded)
            .ok_or_else(|| RpcError::new(ERR_CODE, "The download stopped early."))?;
        if bytes.len() as u64 > INLINE_BUNDLE_MAX || bytes.len() as u64 != info.size {
            return Err(RpcError::new(
                ERR_CODE,
                "The download is longer than announced.",
            ));
        }
        let path = code::temp_file("download");
        if let Err(e) = fs::write(&path, &bytes) {
            let _ = fs::remove_file(&path);
            return Err(code_err(e));
        }
        bundle = Some(path);
    } else if let Some(id) = &info.download {
        let path = code::temp_file("download");
        let received = download(link, id, info.size, &path);
        if let Err(e) = received {
            let _ = fs::remove_file(&path);
            return Err(e);
        }
        bundle = Some(path);
    }
    let needs_result_ref = bundle.is_some()
        || code::resolve_ref(&root, &params.result_ref())
            .ok()
            .as_deref()
            != Some(info.commit.as_str());
    let imported = if needs_result_ref {
        code::import_bundle(&root, bundle.as_deref(), &info.commit, &params.result_ref())
    } else {
        Ok(())
    };
    if let Some(path) = &bundle {
        let _ = fs::remove_file(path);
    }
    imported.map_err(code_err)?;
    if code::resolve_ref(&root, &params.base_ref()).ok().as_deref()
        != Some(info.place.base.as_str())
    {
        code::import_bundle(&root, None, &info.place.base, &params.base_ref()).map_err(code_err)?;
    }
    let head = code::stands_on(&root, &info.commit);
    Ok(json!({
        "base": info.place.base,
        "result": info.commit,
        "apart": head.as_deref().is_some_and(|head| code::is_apart(&root, head)),
        "head": head,
        "branch": info.place.branch,
        "changes": info.changes,
        "skipped": info.skipped,
        "bytes": info.size,
    }))
}

fn download(link: &mut NodeLink, id: &str, size: u64, path: &Path) -> Result<(), RpcError> {
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
        .map_err(code_err)?;
    let mut offset = 0;
    while offset < size {
        let part = link.call(
            METHOD_CODE_GET,
            to_value(&GetParams {
                download: id.to_owned(),
                offset,
            })?,
        )?;
        let bytes = part["data"]
            .as_str()
            .and_then(b64_decode)
            .filter(|b| !b.is_empty())
            .ok_or_else(|| RpcError::new(ERR_CODE, "The download stopped early."))?;
        offset += bytes.len() as u64;
        if offset > size {
            return Err(RpcError::new(
                ERR_CODE,
                "The download is longer than announced.",
            ));
        }
        file.write_all(&bytes).map_err(code_err)?;
    }
    Ok(())
}

fn stored(root: &Path, params: &SyncParams) -> Result<(String, String), RpcError> {
    let read = |name: &str| {
        code::resolve_ref(root, name)
            .map_err(|_| RpcError::new(ERR_CODE, "Fetch the result from the other computer first."))
    };
    Ok((read(&params.base_ref())?, read(&params.result_ref())?))
}

/// The files are in the folder by now, so a note that cannot be written is no error. Without it the next
/// result is compared with the state the chat was sent from.
fn note(
    root: &Path,
    params: &SyncParams,
    [base, start, result]: [&str; 3],
    done: &code::ApplyOutcome,
) {
    let name = params.brought_ref();
    if done.applied && code::note_brought(root, base, start, result, done, &name).is_err() {
        let _ = code::delete_ref(root, &name);
    }
}

pub fn apply(params: &SyncParams) -> Result<Value, RpcError> {
    let root = code::repo_root(&params.check()?).map_err(code_err)?;
    let (base, result) = stored(&root, params)?;
    let undo = params.undo_ref();
    let start =
        match code::start_of(&root, &base, &result, &params.brought_ref()).map_err(code_err)? {
            code::Start::Here => {
                return to_value(&code::ApplyOutcome {
                    applied: true,
                    changed: Vec::new(),
                    conflicts: Vec::new(),
                    undo: code::resolve_ref(&root, &undo).ok(),
                })
            }
            code::Start::From(start) => start,
        };
    let bring =
        |marks| code::apply_result_in_root(&root, &start, &result, &undo, marks).map_err(code_err);
    let mut done = bring(false)?;
    if params.marks && !done.applied {
        if let Some(path) = code::still_marked(&root, &done.conflicts) {
            return Err(code_err(format!(
                "{path} still has conflict marks from an earlier Bring here. Resolve them or undo that first."
            )));
        }
        done = bring(true)?;
    }
    note(&root, params, [&base, &start, &result], &done);
    to_value(&done)
}

pub fn undo(params: &SyncParams) -> Result<Value, RpcError> {
    let root = code::repo_root(&params.check()?).map_err(code_err)?;
    let applied = code::resolve_ref(&root, &params.undo_ref())
        .map_err(|_| RpcError::new(ERR_CODE, "There is nothing to undo."))?;
    let done = code::undo_apply_in_root(&root, &applied).map_err(code_err)?;
    if done.applied {
        let _ = code::delete_ref(&root, &params.undo_ref());
        let _ = code::delete_ref(&root, &params.brought_ref());
    }
    to_value(&done)
}

pub fn diff(params: &SyncParams) -> Result<Value, RpcError> {
    let root = code::repo_root(&params.check()?).map_err(code_err)?;
    let (base, result) = stored(&root, params)?;
    let changes = code::changes(&root, &base, &result).map_err(code_err)?;
    let (text, truncated) =
        code::diff_text(&root, &base, &result, 2 * 1024 * 1024).map_err(code_err)?;
    Ok(
        json!({ "root": root, "base": base, "result": result, "changes": changes, "diff": text, "truncated": truncated }),
    )
}

#[derive(Deserialize)]
pub struct MergeRequest {
    #[serde(flatten)]
    sync: SyncParams,
    op: String,
    result: String,
    #[serde(default)]
    ticket: String,
    #[serde(default)]
    replacements: Vec<String>,
}

struct Pending {
    preview: code::MergePreview,
    root: PathBuf,
    chat: String,
    base: String,
    start: String,
    result: String,
    started: std::time::Instant,
}

/// The editor runs verification between seal and apply. A ticket belongs to
/// one local checkout and one fetched result. No client-supplied tree or
/// temporary path can be promoted or removed.
pub fn merge(request: MergeRequest) -> Result<Value, RpcError> {
    use std::collections::HashMap;
    use std::sync::{LazyLock, Mutex};
    static PLANS: LazyLock<Mutex<HashMap<String, Pending>>> = LazyLock::new(Mutex::default);
    let params = &request.sync;
    let root = code::repo_root(&params.check()?).map_err(code_err)?;
    let mut plans = crate::hub::lock(&PLANS);
    plans.retain(|_, p| p.started.elapsed().as_secs() < 3600);
    if request.op == "start" {
        if plans.len() >= 8 {
            return Err(code_err("Too many pending project checks."));
        }
        drop(plans);
        let (base, result) = stored(&root, params)?;
        if result != request.result {
            return Err(code_err("The remote result changed. Try Bring here again."));
        }
        let ticket = crate::auth::Token::generate()
            .map_err(code_err)?
            .expose()
            .to_owned();
        let start = match code::start_of(&root, &base, &result, &params.brought_ref())
            .map_err(code_err)?
        {
            code::Start::Here => return Err(code_err("These changes are in your folder already.")),
            code::Start::From(start) => start,
        };
        let preview = code::MergePreview::new(&root, &start, &result).map_err(code_err)?;
        let mut info = preview.describe().map_err(code_err)?;
        info["ticket"] = json!(ticket);
        crate::hub::lock(&PLANS).insert(
            ticket,
            Pending {
                preview,
                root,
                chat: params.chat_id.clone(),
                base,
                start,
                result,
                started: std::time::Instant::now(),
            },
        );
        return Ok(info);
    }
    let Some(p) = plans.get(&request.ticket) else {
        return Err(code_err("Merge preview expired. Try Bring here again."));
    };
    if p.chat != params.chat_id || p.root != root || p.result != request.result {
        return Err(code_err(
            "Merge preview belongs to a different project or result.",
        ));
    }
    let mut pending = plans.remove(&request.ticket).unwrap();
    drop(plans);
    match request.op.as_str() {
        "cancel" => Ok(json!({})),
        "seal" => {
            let outcome = pending.preview.resolve(&request.replacements);
            crate::hub::lock(&PLANS).insert(request.ticket, pending);
            outcome.map_err(code_err)?;
            Ok(json!({}))
        }
        "apply" => {
            let Pending {
                preview,
                base,
                start,
                result,
                ..
            } = pending;
            if stored(&root, params)? != (base.clone(), result.clone()) {
                return Err(code_err(
                    "The remote result changed during verification. Try Bring here again.",
                ));
            }
            let done = preview.apply(&params.undo_ref()).map_err(code_err)?;
            note(&root, params, [&base, &start, &result], &done);
            to_value(&done)
        }
        _ => Err(code_err("Unknown merge operation.")),
    }
}
