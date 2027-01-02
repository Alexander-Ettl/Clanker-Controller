//! The hub's side of moving code: its bare repositories, one worktree per chat, uploads.
//!
//! `Places` remembers for each chat where its code is. Everything a caller names (project, chat,
//! upload) is checked against a narrow alphabet before it becomes part of a path.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use clanker_core::chat_store::{is_valid_chat_id, write_atomic};
use clanker_core::code_transfer::{self as code, ApplyOutcome, FileChange, SkippedFile};
use clanker_protocol::RpcError;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use crate::agent_bridge_events::{b64_decode, b64_encode};
use crate::auth::Token;
use crate::frames::ERR_INVALID_PARAMS;
use crate::hub::lock;
use crate::hub_care::Space;
use crate::hub_home::HubHome;
use crate::hub_record::Record;
use crate::hub_rules::{RuleBook, Rules};
use crate::hub_shelf::HubShelf;
use crate::state::now_unix_ms;

pub const ERR_CODE: &str = "CODE_TRANSFER";
/// Raw bytes per frame; base64 makes 5.6 MB of it, well under the 16 MiB frame limit.
pub const CHUNK: usize = 4 * 1024 * 1024;
/// Bundles up to this size can travel inline in `code.prepare` / `code.result` to avoid an extra RTT.
pub const INLINE_BUNDLE_MAX: u64 = 2 * 1024 * 1024;
pub const MAX_UPLOAD: u64 = 4 * 1024 * 1024 * 1024;
const MAX_ATTACHMENT: u64 = 100 * 1024 * 1024;

pub(crate) fn code_err(e: impl std::fmt::Display) -> RpcError {
    RpcError::new(ERR_CODE, e.to_string())
}

fn bad(message: &str) -> RpcError {
    RpcError::new(ERR_INVALID_PARAMS, message)
}

pub(crate) fn parse<T: serde::de::DeserializeOwned>(params: Value) -> Result<T, RpcError> {
    serde_json::from_value(params).map_err(|e| bad(&format!("invalid parameters: {e}")))
}

pub(crate) fn to_value<T: Serialize>(value: &T) -> Result<Value, RpcError> {
    serde_json::to_value(value).map_err(code_err)
}

fn check_chat(id: &str) -> Result<(), RpcError> {
    if is_valid_chat_id(id) && !id.ends_with(".lock") {
        Ok(())
    } else {
        Err(bad("invalid chatId"))
    }
}

fn check_key(key: &str) -> Result<(), RpcError> {
    if (8..=64).contains(&key.len()) && key.bytes().all(|b| b.is_ascii_hexdigit()) {
        Ok(())
    } else {
        Err(bad("invalid project"))
    }
}

/// Where a chat's code is on this hub.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Place {
    pub chat_id: String,
    pub project: String,
    #[serde(default)]
    pub name: String,
    pub dir: String,
    pub branch: String,
    /// The sender's state that the hub's work is compared with.
    pub base: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub head: Option<String>,
    #[serde(default)]
    pub updated_at: u64,
    /// Whose commits they are and where the code comes from, for a further chat about the same project.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub user_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub user_email: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub origin: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KnownParams {
    pub project: String,
    pub chat_id: String,
    #[serde(default)]
    pub commits: Vec<String>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KnownResult {
    pub known: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub place: Option<Place>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PutParams {
    /// Empty for the first chunk; the answer names the upload.
    #[serde(default)]
    pub upload: String,
    pub offset: u64,
    pub data: String,
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrepareParams {
    pub project: String,
    #[serde(default)]
    pub name: String,
    pub chat_id: String,
    #[serde(default)]
    pub upload: Option<String>,
    /// Inline base64-encoded bundle for small incremental transfers (saves a `code.put` RTT).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bundle: Option<String>,
    pub commit: String,
    #[serde(default)]
    pub head: Option<String>,
    #[serde(default)]
    pub user_name: Option<String>,
    #[serde(default)]
    pub user_email: Option<String>,
    #[serde(default)]
    pub origin: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrepareResult {
    pub place: Place,
    pub created: bool,
    /// Files that changed on both computers. The hub's copy was left as it is.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub conflicts: Vec<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatParams {
    pub chat_id: String,
    #[serde(default)]
    pub have: Vec<String>,
    /// Caller accepts small bundles inline in `ResultInfo.bundle` to save a `code.get` RTT.
    #[serde(default)]
    pub inline: bool,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResultInfo {
    pub place: Place,
    pub commit: String,
    pub changes: Vec<FileChange>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub skipped: Vec<SkippedFile>,
    /// `None` when the caller already has every object or the bundle is returned inline.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub download: Option<String>,
    /// Base64-encoded bundle when `size <= INLINE_BUNDLE_MAX` and caller requested `inline: true`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bundle: Option<String>,
    #[serde(default)]
    pub size: u64,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GetParams {
    pub download: String,
    pub offset: u64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachParams {
    pub chat_id: String,
    pub name: String,
    pub upload: String,
}

pub struct HubCode {
    home: HubHome,
    pub rules: RuleBook,
    pub record: Record,
    pub shelf: HubShelf,
    space: Space,
    locks: Mutex<HashMap<String, Arc<Mutex<()>>>>,
    bare_ready: Mutex<HashSet<PathBuf>>,
}

impl Place {
    /// What a person chooses in a list: the project, and which copy of it on the internet.
    pub fn choice(&self) -> String {
        match &self.origin {
            None => self.project.clone(),
            Some(origin) => {
                let digest = Sha256::digest(code::origin_key(origin).as_bytes());
                let short: String = digest.iter().take(4).map(|b| format!("{b:02x}")).collect();
                format!("{}.{short}", self.project)
            }
        }
    }

    pub fn is_choice(&self, choice: &str) -> bool {
        self.project == choice || self.choice() == choice
    }
}

impl HubCode {
    pub fn new(home: HubHome) -> Self {
        Self {
            rules: RuleBook::new(&home),
            record: Record::new(&home),
            shelf: HubShelf::new(&home),
            space: Space::default(),
            home,
            locks: Mutex::new(HashMap::new()),
            bare_ready: Mutex::new(HashSet::new()),
        }
    }

    fn ensure_bare(&self, repo: &Path) -> Result<(), RpcError> {
        if lock(&self.bare_ready).contains(repo) && repo.join("HEAD").is_file() {
            return Ok(());
        }
        code::ensure_bare_repo(repo).map_err(code_err)?;
        lock(&self.bare_ready).insert(repo.to_path_buf());
        Ok(())
    }

    pub fn home(&self) -> &HubHome {
        &self.home
    }

    /// Whether there is room for more. Asked before something comes in and before an agent starts.
    pub fn check_space(&self, rules: &Rules) -> Result<(), RpcError> {
        self.space.check(&self.home, rules, true)
    }

    /// The same without counting now, for whoever others wait for.
    pub fn check_known_space(&self, rules: &Rules) -> Result<(), RpcError> {
        self.space.check(&self.home, rules, false)
    }

    pub fn space(&self) -> &Space {
        &self.space
    }

    /// Git allows one writer per repository; a second request waits instead of failing on a lock file.
    pub(crate) fn project_lock(&self, key: &str) -> Arc<Mutex<()>> {
        Arc::clone(lock(&self.locks).entry(key.to_owned()).or_default())
    }

    pub(crate) fn repo(&self, key: &str) -> PathBuf {
        self.home.repos().join(format!("{key}.git"))
    }

    /// The beginning of an id can be the same for several chats, and Git has one worktree for a branch.
    pub(crate) fn branch(chat_id: &str) -> String {
        let digest = Sha256::digest(chat_id.as_bytes());
        let short: String = digest.iter().take(6).map(|b| format!("{b:02x}")).collect();
        format!("clanker/{short}")
    }

    /// The folder of a chat without a project.
    pub fn loose_dir(&self, chat_id: &str) -> Result<PathBuf, RpcError> {
        self.is_back(chat_id)?;
        let dir = self.home.loose().join(chat_id);
        fs::create_dir_all(&dir).map_err(code_err)?;
        Ok(dir)
    }

    pub(crate) fn place_file(&self, chat_id: &str) -> PathBuf {
        self.home.places().join(format!("{chat_id}.json"))
    }

    pub fn place(&self, chat_id: &str) -> Option<Place> {
        check_chat(chat_id).ok()?;
        serde_json::from_slice(&fs::read(self.place_file(chat_id)).ok()?).ok()
    }

    /// The newest known state of every project that was ever sent here.
    pub fn projects(&self) -> Vec<Place> {
        let mut newest: HashMap<String, Place> = HashMap::new();
        // A fork has the same history as its original and shares its storage here, but it is another project.
        for entry in fs::read_dir(self.home.places())
            .into_iter()
            .flatten()
            .flatten()
        {
            let Some(place) = fs::read(entry.path())
                .ok()
                .and_then(|raw| serde_json::from_slice::<Place>(&raw).ok())
            else {
                continue;
            };
            let choice = place.choice();
            let known = newest.get(&choice);
            if known.is_none_or(|k| k.updated_at < place.updated_at) {
                newest.insert(choice, place);
            }
        }
        let mut all: Vec<Place> = newest.into_values().collect();
        all.sort_by_key(|p| std::cmp::Reverse(p.updated_at));
        all
    }

    /// Keeps a file that came in one piece; its id goes to `attach`.
    pub fn store(&self, bytes: &[u8]) -> Result<String, RpcError> {
        self.check_space(&self.rules.now()?)?;
        let (id, path) = self.new_upload()?;
        fs::write(path, bytes).map_err(code_err)?;
        Ok(id)
    }

    fn save_place(&self, place: &Place) -> Result<(), RpcError> {
        let bytes = serde_json::to_vec_pretty(place).map_err(code_err)?;
        write_atomic(&self.place_file(&place.chat_id), &bytes).map_err(code_err)
    }

    pub fn known(&self, params: KnownParams) -> Result<KnownResult, RpcError> {
        check_key(&params.project)?;
        check_chat(&params.chat_id)?;
        let repo = self.repo(&params.project);
        Ok(KnownResult {
            known: if repo.is_dir() {
                code::known_commits(&repo, &params.commits)
            } else {
                Vec::new()
            },
            place: self
                .place(&params.chat_id)
                .filter(|p| Path::new(&p.dir).is_dir()),
        })
    }

    fn upload_path(&self, id: &str) -> Result<PathBuf, RpcError> {
        if id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit()) {
            Ok(self.home.uploads().join(format!("{id}.part")))
        } else {
            Err(bad("unknown upload"))
        }
    }

    /// The content of a finished upload, which is gone afterwards.
    pub fn take_upload(&self, id: &str, limit: u64) -> Result<Vec<u8>, RpcError> {
        let path = self.upload_path(id)?;
        let size = fs::metadata(&path)
            .map_err(|_| bad("unknown upload"))?
            .len();
        let bytes = if size > limit {
            Err(bad("the upload is too large"))
        } else {
            fs::read(&path).map_err(code_err)
        };
        let _ = fs::remove_file(&path);
        bytes
    }

    fn new_upload(&self) -> Result<(String, PathBuf), RpcError> {
        self.sweep_uploads();
        let id = Token::generate().map_err(code_err)?.expose()[..32].to_owned();
        let path = self.upload_path(&id)?;
        fs::create_dir_all(self.home.uploads()).map_err(code_err)?;
        Ok((id, path))
    }

    /// Leftovers of transfers that broke off.
    fn sweep_uploads(&self) {
        for entry in fs::read_dir(self.home.uploads())
            .into_iter()
            .flatten()
            .flatten()
        {
            let old = entry
                .metadata()
                .and_then(|m| m.modified())
                .ok()
                .and_then(|t| t.elapsed().ok())
                .is_some_and(|age| age.as_secs() > 24 * 3600);
            if old {
                let _ = fs::remove_file(entry.path());
            }
        }
    }

    pub fn put(&self, params: PutParams) -> Result<Value, RpcError> {
        self.check_space(&self.rules.now()?)?;
        let bytes = b64_decode(&params.data).ok_or_else(|| bad("invalid data"))?;
        let (id, path) = if params.upload.is_empty() {
            if params.offset != 0 {
                return Err(bad("a new upload starts at 0"));
            }
            self.new_upload()?
        } else {
            (params.upload.clone(), self.upload_path(&params.upload)?)
        };
        let mut open = fs::OpenOptions::new();
        open.append(true);
        if params.upload.is_empty() {
            open.create_new(true);
        }
        let mut file = open.open(&path).map_err(|_| bad("unknown upload"))?;
        let size = file.metadata().map_err(code_err)?.len();
        if size != params.offset {
            return Err(RpcError::new(
                ERR_CODE,
                format!("the upload continues at {size}, not {}", params.offset),
            ));
        }
        if size + bytes.len() as u64 > MAX_UPLOAD {
            let _ = fs::remove_file(&path);
            return Err(RpcError::new(ERR_CODE, "The project is too large to send."));
        }
        file.write_all(&bytes).map_err(code_err)?;
        Ok(json!({ "upload": id, "size": size + bytes.len() as u64 }))
    }

    /// Puts a chat's code in place, or brings the sender's newer edits into the existing worktree.
    /// The project as the hub knows it, for a chat that was not started from a folder on another computer.
    pub fn prepare_known(&self, chat_id: &str, key: &str) -> Result<Place, RpcError> {
        let known = self
            .projects()
            .into_iter()
            .find(|p| p.is_choice(key))
            .ok_or_else(|| RpcError::new("NO_PROJECT", "This project is no longer on the hub."))?;
        let prepared = self.prepare(PrepareParams {
            project: known.project,
            name: known.name,
            chat_id: chat_id.to_owned(),
            commit: known.base,
            head: known.head,
            user_name: known.user_name,
            user_email: known.user_email,
            origin: known.origin,
            ..PrepareParams::default()
        })?;
        Ok(prepared.place)
    }

    pub fn prepare(&self, params: PrepareParams) -> Result<PrepareResult, RpcError> {
        self.receive(params, false)
    }

    /// Keep a single speculative snapshot outside the agent's worktree. Only an
    /// explicit prepare, under the chat hold, may change files or the merge base.
    pub fn stage(&self, params: PrepareParams) -> Result<PrepareResult, RpcError> {
        self.receive(params, true)
    }

    fn receive(&self, params: PrepareParams, stage_only: bool) -> Result<PrepareResult, RpcError> {
        check_key(&params.project)?;
        check_chat(&params.chat_id)?;
        self.check_space(&self.rules.now()?)?;
        let guard = self.project_lock(&params.project);
        let _guard = lock(&guard);
        let repo = self.repo(&params.project);
        let existing = self
            .place(&params.chat_id)
            .filter(|p| p.project == params.project && Path::new(&p.dir).join(".git").exists());
        if stage_only && existing.is_none() {
            return Err(bad("No shared project to stage files for."));
        }
        self.ensure_bare(&repo)?;
        let mut inline_file = None;
        let bundle = if let Some(encoded) = params.bundle.as_deref().filter(|s| !s.is_empty()) {
            if encoded.len() > (INLINE_BUNDLE_MAX as usize * 4 / 3) + 16 {
                return Err(bad("inline bundle is too large"));
            }
            let bytes = b64_decode(encoded).ok_or_else(|| bad("invalid bundle"))?;
            if bytes.len() as u64 > INLINE_BUNDLE_MAX {
                return Err(bad("inline bundle is too large"));
            }
            let path = code::temp_file("inline-bundle");
            fs::write(&path, &bytes).map_err(code_err)?;
            inline_file = Some(path.clone());
            Some(path)
        } else {
            params
                .upload
                .as_deref()
                .filter(|s| !s.is_empty())
                .map(|id| self.upload_path(id))
                .transpose()?
        };

        let base = format!("refs/clanker/{}/base", params.chat_id);
        let next = format!("refs/clanker/{}/next", params.chat_id);
        let same_base =
            bundle.is_none() && existing.as_ref().is_some_and(|p| p.base == params.commit);
        if !same_base {
            // The worktree still stands on the old state. Its name must not move before the new one fits.
            let name = if existing.is_some() { &next } else { &base };
            let imported = code::import_bundle(&repo, bundle.as_deref(), &params.commit, name);
            if let Some(file) = &bundle {
                let _ = fs::remove_file(file);
            }
            imported.map_err(code_err)?;
        } else if let Some(file) = &inline_file {
            let _ = fs::remove_file(file);
        }

        let clean_opt = |s: Option<&str>| {
            s.map(str::trim)
                .filter(|s| !s.is_empty() && !s.starts_with('-') && !s.contains(['\n', '\r', '\0']))
                .map(str::to_owned)
        };
        let wanted_name = clean_opt(params.user_name.as_deref());
        let wanted_email = clean_opt(params.user_email.as_deref());
        let wanted_origin =
            clean_opt(params.origin.as_deref()).and_then(|v| code::public_remote(&v));

        let configure = |dir: &str| {
            code::configure_worktree(
                Path::new(dir),
                params.user_name.as_deref(),
                params.user_email.as_deref(),
                params.origin.as_deref(),
            );
        };

        if let Some(mut place) = existing {
            if stage_only {
                return Ok(PrepareResult {
                    place,
                    created: false,
                    conflicts: Vec::new(),
                });
            }
            let identity_changed = place.user_name != wanted_name
                || place.user_email != wanted_email
                || place.origin != wanted_origin;
            if identity_changed {
                configure(&place.dir);
                place.user_name = wanted_name;
                place.user_email = wanted_email;
                place.origin = wanted_origin;
                if place.base == params.commit {
                    place.updated_at = now_unix_ms();
                    self.save_place(&place)?;
                }
            }
            if place.base == params.commit {
                return Ok(PrepareResult {
                    place,
                    created: false,
                    conflicts: Vec::new(),
                });
            }
            let undo = format!("refs/clanker/{}/undo", params.chat_id);
            let done: ApplyOutcome = code::apply_result(
                Path::new(&place.dir),
                &place.base,
                &params.commit,
                &undo,
                false,
            )
            .map_err(code_err)?;
            if done.applied {
                code::import_bundle(&repo, None, &params.commit, &base).map_err(code_err)?;
                place.base.clone_from(&params.commit);
                place.head.clone_from(&params.head);
                place.updated_at = now_unix_ms();
                self.save_place(&place)?;
            }
            // A rejected merge is still a successful transfer. Retain the
            // received objects for the next delta without advancing the base.
            if done.applied {
                let _ = code::delete_ref(&repo, &next);
            }
            return Ok(PrepareResult {
                place,
                created: false,
                conflicts: done.conflicts,
            });
        }

        let dir = self.home.work().join(&params.project).join(&params.chat_id);
        // A chat with this id that was deleted before is not cleared away any more: this one uses its places.
        match fs::remove_file(self.gone_file(&params.chat_id)) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(code_err(e)),
            _ => {}
        }
        let place = Place {
            chat_id: params.chat_id.clone(),
            project: params.project.clone(),
            name: params
                .name
                .chars()
                .filter(|c| !c.is_control())
                .take(80)
                .collect(),
            dir: dir.to_string_lossy().into_owned(),
            branch: Self::branch(&params.chat_id),
            base: params.commit.clone(),
            head: params.head.clone(),
            updated_at: now_unix_ms(),
            user_name: wanted_name,
            user_email: wanted_email,
            origin: wanted_origin,
        };
        code::prepare_worktree(
            &repo,
            &dir,
            &place.branch,
            &place.base,
            place.head.as_deref(),
        )
        .map_err(code_err)?;
        configure(&place.dir);
        self.save_place(&place)?;
        Ok(PrepareResult {
            place,
            created: true,
            conflicts: Vec::new(),
        })
    }

    /// Records what the agent left in the chat's worktree.
    pub(crate) fn keep_result(&self, place: &Place) -> Result<code::Snapshot, RpcError> {
        let guard = self.project_lock(&place.project);
        let _guard = lock(&guard);
        let name = format!("refs/clanker/{}/result", place.chat_id);
        let repo = self.repo(&place.project);
        let previous = code::resolve_ref(&repo, &name).ok();
        let snap = code::snapshot_again(
            Path::new(&place.dir),
            "Clanker: result",
            previous.as_deref(),
        )
        .map_err(code_err)?;
        if previous.as_deref() != Some(snap.commit.as_str()) {
            code::import_bundle(&repo, None, &snap.commit, &name).map_err(code_err)?;
        }
        Ok(snap)
    }

    /// Records what the agent left in the chat's worktree and gets it ready for download.
    pub fn result(&self, params: ChatParams) -> Result<ResultInfo, RpcError> {
        let place = self
            .place(&params.chat_id)
            .ok_or_else(|| RpcError::new(ERR_CODE, "This chat has no code on this computer."))?;
        let previous_result = code::resolve_ref(
            &self.repo(&place.project),
            &format!("refs/clanker/{}/result", place.chat_id),
        )
        .ok();
        let snap = self.keep_result(&place)?;
        let guard = self.project_lock(&place.project);
        let _guard = lock(&guard);
        let repo = self.repo(&place.project);
        let changes = code::changes(&repo, &place.base, &snap.commit).map_err(code_err)?;
        let mut info = ResultInfo {
            place,
            commit: snap.commit.clone(),
            changes,
            skipped: snap.skipped,
            download: None,
            bundle: None,
            size: 0,
        };
        // Another computer than the one that sent the code may not have the state it is compared with.
        let wanted = [snap.commit.as_str(), info.place.base.as_str()];
        let prior = previous_result
            .as_deref()
            .filter(|id| params.have.iter().any(|h| h == id))
            .or_else(|| {
                params
                    .have
                    .iter()
                    .any(|h| h == &info.place.base)
                    .then_some(info.place.base.as_str())
            });
        if let Some(file) =
            code::incremental_bundle(&repo, &wanted, &params.have, prior).map_err(code_err)?
        {
            let size = fs::metadata(&file).map_err(code_err)?.len();
            if params.inline && size <= INLINE_BUNDLE_MAX {
                let bytes = fs::read(&file).map_err(code_err)?;
                let _ = fs::remove_file(&file);
                info.size = size;
                info.bundle = Some(b64_encode(&bytes));
            } else {
                let (id, path) = self.new_upload()?;
                let moved = fs::rename(&file, &path)
                    .or_else(|_| fs::copy(&file, &path).map(|_| ()))
                    .map_err(code_err);
                let _ = fs::remove_file(&file);
                moved?;
                info.size = size;
                info.download = Some(id);
            }
        }
        Ok(info)
    }

    /// Merges what a provider's cloud did between `from` and `to` into the chat's worktree. Files that were also
    /// changed here get both versions with conflict marks: the work must not get lost. Returns their names.
    pub fn take_in(&self, chat_id: &str, from: &str, to: &str) -> Result<Vec<String>, RpcError> {
        let place = self
            .place(chat_id)
            .ok_or_else(|| RpcError::new(ERR_CODE, "This chat has no code on this computer."))?;
        let guard = self.project_lock(&place.project);
        let _guard = lock(&guard);
        let undo = format!("refs/clanker/{chat_id}/undo");
        let done =
            code::apply_result(Path::new(&place.dir), from, to, &undo, true).map_err(code_err)?;
        if done.applied {
            Ok(done.conflicts)
        } else {
            Err(code_err(format!(
                "These files are in the way: {}",
                done.conflicts.join(", ")
            )))
        }
    }

    pub fn get(&self, params: GetParams) -> Result<Value, RpcError> {
        let path = self.upload_path(&params.download)?;
        let mut file = fs::File::open(&path).map_err(|_| bad("unknown download"))?;
        let size = file.metadata().map_err(code_err)?.len();
        file.seek(SeekFrom::Start(params.offset))
            .map_err(code_err)?;
        let mut buf = Vec::new();
        file.take(CHUNK as u64)
            .read_to_end(&mut buf)
            .map_err(code_err)?;
        let next = params.offset + buf.len() as u64;
        if next >= size {
            let _ = fs::remove_file(&path);
        }
        Ok(json!({ "data": b64_encode(&buf), "next": next, "size": size }))
    }

    /// Changes against the sender's state, for showing without downloading anything.
    pub fn diff(&self, params: ChatParams) -> Result<Value, RpcError> {
        let place = self
            .place(&params.chat_id)
            .ok_or_else(|| RpcError::new(ERR_CODE, "This chat has no code on this computer."))?;
        let dir = Path::new(&place.dir);
        let guard = self.project_lock(&place.project);
        let _guard = lock(&guard);
        let snap = code::snapshot(dir, "Clanker: view").map_err(code_err)?;
        let changes = code::changes(dir, &place.base, &snap.commit).map_err(code_err)?;
        let (text, truncated) =
            code::diff_text(dir, &place.base, &snap.commit, 2 * 1024 * 1024).map_err(code_err)?;
        Ok(json!({ "changes": changes, "diff": text, "truncated": truncated }))
    }

    /// Deletes a chat's worktree. The result stays reachable in the hub's repository until `hub_care` clears it away,
    /// or `erase` does so at once.
    pub fn remove(&self, params: &ChatParams) -> Result<Value, RpcError> {
        check_chat(&params.chat_id)?;
        let Some(place) = self.place(&params.chat_id) else {
            if self.home.loose().join(&params.chat_id).is_dir() {
                self.note_gone(&params.chat_id, "")?;
            }
            return Ok(json!({ "removed": false }));
        };
        // Without that copy the agent's work would be gone, so the worktree stays when it cannot be made.
        let mut kept = Vec::new();
        if Path::new(&place.dir).join(".git").exists() {
            let snap = self.keep_result(&place)?;
            kept = self.put_aside(&place, &snap.skipped)?;
        }
        let guard = self.project_lock(&place.project);
        let _guard = lock(&guard);
        code::remove_worktree(&self.repo(&place.project), Path::new(&place.dir))
            .map_err(code_err)?;
        self.note_gone(&place.chat_id, &place.project)?;
        let _ = fs::remove_file(self.place_file(&params.chat_id));
        let dir = self.home.kept().join(&params.chat_id);
        Ok(json!({ "removed": true, "kept": kept, "keptIn": (!kept.is_empty()).then_some(dir) }))
    }

    /// Moves files that no result contains (large, secret, their own repository) out of a worktree that goes.
    fn put_aside(&self, place: &Place, files: &[SkippedFile]) -> Result<Vec<String>, RpcError> {
        let to = self.home.kept().join(&place.chat_id);
        let mut kept = Vec::new();
        for file in files {
            let path = file.path.trim_end_matches('/');
            let from = Path::new(&place.dir).join(path);
            if fs::symlink_metadata(&from).is_err() {
                continue;
            }
            let at = to.join(path);
            if let Some(parent) = at.parent() {
                fs::create_dir_all(parent).map_err(code_err)?;
            }
            fs::rename(&from, &at).map_err(|e| {
                code_err(format!(
                    "{path} cannot be kept, so nothing was deleted: {e}"
                ))
            })?;
            kept.push(path.to_owned());
        }
        Ok(kept)
    }

    /// Turns an upload into an attachment the agent can open.
    pub fn attach(&self, params: AttachParams) -> Result<Value, RpcError> {
        check_chat(&params.chat_id)?;
        self.is_back(&params.chat_id)?;
        let from = self.upload_path(&params.upload)?;
        let size = fs::metadata(&from)
            .map_err(|_| bad("unknown upload"))?
            .len();
        if size > MAX_ATTACHMENT {
            let _ = fs::remove_file(&from);
            return Err(RpcError::new(ERR_CODE, "Attachments can be up to 100 MB."));
        }
        let clean: String = params
            .name
            .chars()
            .map(|c| {
                if c.is_alphanumeric() || matches!(c, '.' | '-' | '_' | ' ') {
                    c
                } else {
                    '_'
                }
            })
            .collect();
        let clean = clean.trim_matches([' ', '.']);
        let clean: String = clean
            .chars()
            .rev()
            .take(120)
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .collect();
        let dir = self.home.attachments().join(&params.chat_id);
        fs::create_dir_all(&dir).map_err(code_err)?;
        let to = dir.join(format!(
            "{}-{}",
            &params.upload[..8],
            if clean.is_empty() { "file" } else { &clean }
        ));
        fs::rename(&from, &to).map_err(code_err)?;
        Ok(json!({ "path": to.to_string_lossy(), "size": size }))
    }
}
