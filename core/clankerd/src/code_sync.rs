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

pub fn send(link: &mut NodeLink, params: &SyncParams) -> Result<Value, RpcError> {
    let dir = params.check()?;
    let root = code::repo_root(&dir).map_err(no_repo)?;
    let snap =
        code::snapshot_to_send(&root, "Clanker: sent from another computer").map_err(no_repo)?;
    let project = code::project_key_for_head(&root, snap.head.as_deref()).map_err(no_repo)?;
    let commits = code::recent_commits(&root, &snap.commit, 400).map_err(code_err)?;
    let known: KnownResult = from_value(link.call(
        METHOD_CODE_KNOWN,
        json!({ "project": project, "chatId": params.chat_id, "commits": commits }),
    )?)?;
    let bundle = if known.known.iter().any(|k| k == &snap.commit) {
        None
    } else {
        code::create_bundle(&root, &[&snap.commit], &known.known).map_err(code_err)?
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
    let who = code::read_identity(&root);
    let done: PrepareResult = from_value(link.call(
        METHOD_CODE_PREPARE,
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
    let before = code::resolve_ref(&root, &params.base_ref()).ok();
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
    let have = match code::head_commit(&root) {
        Some(head) => code::recent_commits(&root, &head, 400).map_err(code_err)?,
        None => Vec::new(),
    };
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
    Ok(json!({
        "base": info.place.base,
        "result": info.commit,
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

pub fn apply(params: &SyncParams) -> Result<Value, RpcError> {
    let root = code::repo_root(&params.check()?).map_err(code_err)?;
    let (base, result) = stored(&root, params)?;
    let undo = params.undo_ref();
    to_value(
        &code::apply_result_in_root(&root, &base, &result, &undo, params.marks)
            .map_err(code_err)?,
    )
}

pub fn undo(params: &SyncParams) -> Result<Value, RpcError> {
    let root = code::repo_root(&params.check()?).map_err(code_err)?;
    let applied = code::resolve_ref(&root, &params.undo_ref())
        .map_err(|_| RpcError::new(ERR_CODE, "There is nothing to undo."))?;
    let done = code::undo_apply_in_root(&root, &applied).map_err(code_err)?;
    if done.applied {
        let _ = code::delete_ref(&root, &params.undo_ref());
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
