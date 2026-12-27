//! The user's own skills and instructions on another of their computers.
//!
//! They go one way: from the computer in front of the user to the hub, where the agents look for them.
//! What was written or changed over there is never overwritten, and turning it off takes back only what
//! was placed. Settings, permissions, hooks and sign-ins stay where they are.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::thread;

use clanker_core::chat_store::write_atomic;
use clanker_core::code_transfer::{looks_secret, temp_file};
use clanker_core::process::locate;
use clanker_protocol::RpcError;
use flate2::read::GzDecoder;
use flate2::write::GzEncoder;
use flate2::Compression;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use crate::code_sync::upload;
use crate::frames::ERR_INVALID_PARAMS;
use crate::hub_code::{code_err, HubCode, ERR_CODE};
use crate::node_info::host_name;
use crate::nodes::NodeLink;
use crate::state::now_unix_ms;

pub const METHOD_HUB_PERSONAL: &str = "clanker/hub.personal";
/// The things over there come from another computer now.
pub const ERR_OTHER_SOURCE: &str = "PERSONAL_OTHER";

/// Below the home folder. A name with an ending is a file, the others are folders.
const ROOTS: [&str; 14] = [
    ".agents/skills",
    ".claude/CLAUDE.md",
    ".claude/agents",
    ".claude/commands",
    ".claude/skills",
    ".codex/AGENTS.md",
    ".codex/prompts",
    ".codex/skills",
    ".copilot/skills",
    ".gemini/GEMINI.md",
    ".gemini/config/rules",
    ".gemini/config/skills",
    ".gemini/skills",
    ".grok/skills",
];
/// Built by a tool on each computer for itself, or not the user's own words.
const LEFT_OUT: [&str; 6] = [
    ".git",
    "node_modules",
    ".venv",
    "__pycache__",
    ".system",
    "target",
];
const MAX_FILE: u64 = 4 * 1024 * 1024;
const MAX_TOTAL: u64 = 100 * 1024 * 1024;
const MAX_FILES: usize = 10_000;
const MAX_DEPTH: usize = 12;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    /// Below the home folder, with `/`.
    pub path: String,
    pub sha256: String,
    pub size: u64,
    #[serde(default)]
    pub run: bool,
}

/// Which computer placed what over there, and with which content.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Placed {
    source: String,
    label: String,
    at: u64,
    files: BTreeMap<String, String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", tag = "action")]
enum Request {
    Status,
    /// Which of these files are wanted. `take`: also when the things here come from another computer.
    #[serde(rename_all = "camelCase")]
    Offer {
        source: String,
        #[serde(default)]
        take: bool,
        files: Vec<Item>,
    },
    /// Puts the wanted files in place; the upload is their content, one after the other.
    #[serde(rename_all = "camelCase")]
    Place {
        source: String,
        label: String,
        files: Vec<Item>,
        #[serde(default)]
        upload: Option<String>,
        #[serde(default)]
        wanted: Vec<String>,
        #[serde(default)]
        encoding: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    Clear {
        source: String,
    },
}

fn hex(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

fn hash_of(path: &Path) -> Option<String> {
    fs::read(path).ok().map(|bytes| hex(&bytes))
}

/// Everything on this computer that may go along, and where each file is read from.
pub fn collect(home: &Path) -> (Vec<Item>, Vec<PathBuf>) {
    let canon_home = fs::canonicalize(home).unwrap_or_else(|_| home.to_path_buf());
    let allowed_roots: Vec<PathBuf> = ROOTS
        .iter()
        .map(|root| {
            let p = home.join(root);
            fs::canonicalize(&p).unwrap_or(p)
        })
        .collect();
    let mut found = Collected {
        home: canon_home,
        allowed_roots,
        ..Collected::default()
    };
    for root in ROOTS {
        found.add(&home.join(root), root.to_owned(), 0, None);
    }
    let candidates = found.candidates;
    if candidates.is_empty() {
        return (Vec::new(), Vec::new());
    }
    // Hash collected files in parallel while preserving exact deterministic order.
    let threads = thread::available_parallelism()
        .map(|n| n.get().clamp(1, 8))
        .unwrap_or(4);
    let chunk_size = candidates.len().div_ceil(threads).max(1);
    let hashed: Vec<Option<(Item, PathBuf)>> = thread::scope(|scope| {
        let handles: Vec<_> = candidates
            .chunks(chunk_size)
            .map(|slice| {
                scope.spawn(move || {
                    slice
                        .iter()
                        .map(|(path, source, run)| {
                            let bytes = fs::read(source).ok()?;
                            let size = bytes.len() as u64;
                            if size > MAX_FILE {
                                return None;
                            }
                            let run_flag = *run || is_program_bytes(&bytes);
                            Some((
                                Item {
                                    path: path.clone(),
                                    sha256: hex(&bytes),
                                    size,
                                    run: run_flag,
                                },
                                source.clone(),
                            ))
                        })
                        .collect::<Vec<_>>()
                })
            })
            .collect();
        handles
            .into_iter()
            .flat_map(|h| h.join().unwrap_or_default())
            .collect()
    });
    let mut items = Vec::with_capacity(hashed.len());
    let mut sources = Vec::with_capacity(hashed.len());
    let mut total = 0u64;
    for entry in hashed.into_iter().flatten() {
        if total + entry.0.size > MAX_TOTAL {
            continue;
        }
        total += entry.0.size;
        items.push(entry.0);
        sources.push(entry.1);
    }
    (items, sources)
}

#[derive(Default)]
struct Collected {
    home: PathBuf,
    allowed_roots: Vec<PathBuf>,
    candidates: Vec<(String, PathBuf, bool)>,
    total: u64,
}

impl Collected {
    /// `skill`: the real folder of the skill this belongs to.
    fn add(&mut self, at: &Path, path: String, depth: usize, skill: Option<&Path>) {
        // Follows links: a skill is often one, and over there it has to be complete. Links inside a skill
        // lead only to its own files, because whoever wrote the skill made them.
        let Ok(real) = fs::canonicalize(at) else {
            return;
        };
        if skill.is_some_and(|skill| !real.starts_with(skill))
            || is_private_with_roots(&self.home, &real, &self.allowed_roots)
        {
            return;
        }
        let Ok(meta) = fs::metadata(at) else { return };
        let Some(name) = at.file_name().and_then(|n| n.to_str()) else {
            return;
        };
        if LEFT_OUT.contains(&name) || depth > MAX_DEPTH || self.candidates.len() >= MAX_FILES {
            return;
        }
        if meta.is_dir() {
            let Ok(entries) = fs::read_dir(at) else {
                return;
            };
            let mut names: Vec<_> = entries
                .flatten()
                .filter_map(|e| e.file_name().into_string().ok())
                .collect();
            names.sort();
            let skill = skill.or_else(|| (depth > 0).then_some(real.as_path()));
            for name in names {
                self.add(&at.join(&name), format!("{path}/{name}"), depth + 1, skill);
            }
            return;
        }
        if !meta.is_file()
            || meta.len() > MAX_FILE
            || self.total + meta.len() > MAX_TOTAL
            || looks_secret(&path)
            || looks_secret(&real.to_string_lossy())
            || !is_allowed(&path)
        {
            return;
        }
        self.total += meta.len();
        self.candidates
            .push((path, at.to_path_buf(), is_program_meta(&meta)));
    }
}

#[cfg(unix)]
fn is_program_meta(meta: &fs::Metadata) -> bool {
    use std::os::unix::fs::PermissionsExt;
    meta.permissions().mode() & 0o100 != 0
}

#[cfg(not(unix))]
fn is_program_meta(_meta: &fs::Metadata) -> bool {
    false
}

#[cfg(unix)]
fn is_program_bytes(_bytes: &[u8]) -> bool {
    false
}

/// Windows has no such mark, so a script is known by its first line.
#[cfg(not(unix))]
fn is_program_bytes(bytes: &[u8]) -> bool {
    bytes.starts_with(b"#!")
}

/// Folders that hold keys and sign-ins, whatever their files are called. A link can lead there.
#[cfg(test)]
fn is_private(home: &Path, real: &Path) -> bool {
    let roots: Vec<PathBuf> = ROOTS
        .iter()
        .map(|root| {
            let p = home.join(root);
            fs::canonicalize(&p).unwrap_or(p)
        })
        .collect();
    is_private_with_roots(home, real, &roots)
}

fn is_private_with_roots(home: &Path, real: &Path, allowed_roots: &[PathBuf]) -> bool {
    if home.starts_with(real) {
        return true; // the home folder itself, or one above it
    }
    let parts: Vec<&str> = real
        .components()
        .filter_map(|part| part.as_os_str().to_str())
        .collect();
    let has = |names: &[&str]| parts.iter().any(|part| names.contains(part));
    let next = |a: &str| parts.iter().skip_while(|part| **part != a).nth(1);
    if has(&[
        ".ssh",
        ".gnupg",
        ".aws",
        ".azure",
        ".kube",
        ".docker",
        ".password-store",
        "gcloud",
    ]) || next(".config").is_some_and(|name| *name == "gh")
        || next("AppData").is_some_and(|_| has(&["GitHub CLI"]))
        // Its modules bring skills. The rest is chats, addresses of channels and keys of devices.
        || (has(&[".clanker"]) && next(".clanker") != Some(&"modules"))
    {
        return true;
    }
    // Next to their skills, the agents keep sign-ins and conversations.
    has(&[".claude", ".codex", ".copilot", ".gemini", ".grok"])
        && !allowed_roots.iter().any(|root| real.starts_with(root))
}

/// Only names below the known folders, written so that they mean the same on every system.
fn is_allowed(path: &str) -> bool {
    let known = ROOTS.iter().any(|root| {
        path == *root
            || (Path::new(root).extension().is_none()
                && path
                    .strip_prefix(root)
                    .is_some_and(|rest| rest.starts_with('/')))
    });
    known
        && path.len() < 400
        && !path.contains(['\\', ':', '\0'])
        && path
            .split('/')
            .all(|part| !part.is_empty() && !part.ends_with(['.', ' ']))
        && Path::new(path)
            .components()
            .all(|part| matches!(part, Component::Normal(_)))
}

/// Whether the file would end up where its name says. A link on the way belongs to somebody else.
fn is_plain(home: &Path, path: &str) -> bool {
    let mut at = home.to_path_buf();
    for part in path.split('/') {
        at.push(part);
        match fs::symlink_metadata(&at) {
            Ok(meta) if meta.file_type().is_symlink() => return false,
            Ok(_) => {}
            Err(_) => return true,
        }
    }
    true
}

pub fn handle(code: &HubCode, params: Value) -> Result<Value, RpcError> {
    let request: Request = serde_json::from_value(params)
        .map_err(|e| RpcError::new(ERR_INVALID_PARAMS, e.to_string()))?;
    let hub = Store {
        home: locate::home(),
        file: code.home().dir().join("personal.json"),
    };
    match request {
        Request::Status => Ok(hub.status(&hub.read())),
        Request::Offer {
            source,
            take,
            files,
        } => hub.offer(&source, take, &files),
        Request::Place {
            source,
            label,
            files,
            upload,
            wanted,
            encoding,
        } => {
            let raw = match upload {
                Some(id) => code.take_upload(&id, MAX_TOTAL)?,
                None => Vec::new(),
            };
            let content = if encoding.as_deref() == Some("gzip") && !raw.is_empty() {
                let mut decoder = GzDecoder::new(&raw[..]).take(MAX_TOTAL + 1);
                let mut out = Vec::new();
                decoder.read_to_end(&mut out).map_err(code_err)?;
                if out.len() as u64 > MAX_TOTAL {
                    return Err(RpcError::new(ERR_INVALID_PARAMS, "the upload is too large"));
                }
                out
            } else {
                raw
            };
            hub.place(&source, &label, &files, &wanted, &content)
        }
        Request::Clear { source } => hub.clear(&source),
    }
}

struct Store {
    home: PathBuf,
    file: PathBuf,
}

#[derive(Debug, PartialEq, Eq)]
enum State {
    Missing,
    Same,
    /// Placed by us and untouched since.
    Older,
    Foreign,
}

impl Store {
    fn read(&self) -> Placed {
        fs::read(&self.file)
            .ok()
            .and_then(|raw| serde_json::from_slice(&raw).ok())
            .unwrap_or_default()
    }

    fn write(&self, placed: &Placed) -> Result<(), RpcError> {
        let bytes = serde_json::to_vec_pretty(placed).map_err(code_err)?;
        write_atomic(&self.file, &bytes).map_err(code_err)
    }

    fn status(&self, placed: &Placed) -> Value {
        json!({ "source": placed.source, "label": placed.label, "at": placed.at, "files": placed.files.len() })
    }

    fn state(&self, placed: &Placed, item: &Item) -> State {
        let at = self.home.join(&item.path);
        if !is_plain(&self.home, &item.path) {
            // A link to the very same thing is as good as the file.
            return match hash_of(&at) {
                Some(hash) if hash == item.sha256 => State::Same,
                _ => State::Foreign,
            };
        }
        match fs::symlink_metadata(&at) {
            Err(_) => State::Missing,
            Ok(meta) if !meta.is_file() => State::Foreign,
            Ok(_) => match hash_of(&at) {
                Some(hash) if hash == item.sha256 => State::Same,
                Some(hash) if placed.files.get(&item.path) == Some(&hash) => State::Older,
                _ => State::Foreign,
            },
        }
    }

    fn check(&self, files: &[Item]) -> Result<(), RpcError> {
        let total: u64 = files.iter().map(|f| f.size).sum();
        if files.len() > MAX_FILES || total > MAX_TOTAL {
            return Err(RpcError::new(ERR_INVALID_PARAMS, "too much at once"));
        }
        match files
            .iter()
            .find(|f| !is_allowed(&f.path) || looks_secret(&f.path) || f.size > MAX_FILE)
        {
            Some(file) => Err(RpcError::new(
                ERR_INVALID_PARAMS,
                format!("{} cannot be placed here", file.path),
            )),
            None => Ok(()),
        }
    }

    fn owner(&self, placed: &Placed, source: &str) -> Result<(), RpcError> {
        if placed.source.is_empty() || placed.source == source {
            return Ok(());
        }
        Err(RpcError::new(
            ERR_OTHER_SOURCE,
            format!("They come from {} now.", placed.label),
        ))
    }

    fn states(&self, placed: &Placed, files: &[Item]) -> Vec<State> {
        if files.is_empty() {
            return Vec::new();
        }
        let threads = thread::available_parallelism()
            .map(|n| n.get().clamp(1, 8))
            .unwrap_or(4);
        let chunk_size = files.len().div_ceil(threads).max(1);
        thread::scope(|scope| {
            let handles: Vec<_> = files
                .chunks(chunk_size)
                .map(|slice| {
                    scope.spawn(move || {
                        slice
                            .iter()
                            .map(|item| self.state(placed, item))
                            .collect::<Vec<_>>()
                    })
                })
                .collect();
            handles
                .into_iter()
                .flat_map(|h| h.join().unwrap_or_default())
                .collect()
        })
    }

    fn offer(&self, source: &str, take: bool, files: &[Item]) -> Result<Value, RpcError> {
        self.check(files)?;
        let placed = self.read();
        if !take {
            self.owner(&placed, source)?;
        }
        let states = self.states(&placed, files);
        let mut wanted = Vec::new();
        let mut kept = Vec::new();
        for (item, state) in files.iter().zip(states) {
            match state {
                State::Missing | State::Older => wanted.push(item.path.as_str()),
                State::Foreign => kept.push(item.path.as_str()),
                State::Same => {}
            }
        }
        let by_path: BTreeSet<&str> = files.iter().map(|f| f.path.as_str()).collect();
        let has_gone = placed
            .files
            .keys()
            .any(|path| !by_path.contains(path.as_str()));
        if wanted.is_empty() && !has_gone && placed.source == source {
            let mut done = self.status(&placed);
            done["wanted"] = json!([]);
            done["upToDate"] = json!(true);
            done["gzip"] = json!(true);
            done["written"] = json!(0);
            done["there"] = json!(files.len() - kept.len());
            done["kept"] = json!(kept);
            return Ok(done);
        }
        Ok(json!({ "wanted": wanted, "gzip": true }))
    }

    fn place(
        &self,
        source: &str,
        label: &str,
        files: &[Item],
        wanted: &[String],
        content: &[u8],
    ) -> Result<Value, RpcError> {
        self.check(files)?;
        let mut placed = self.read();
        let by_path: BTreeMap<&str, &Item> = files.iter().map(|f| (f.path.as_str(), f)).collect();
        let mut rest = content;
        let mut parts = Vec::with_capacity(wanted.len());
        // Everything is checked before the first file is written.
        for path in wanted {
            let item = by_path
                .get(path.as_str())
                .ok_or_else(|| RpcError::new(ERR_INVALID_PARAMS, "unknown file"))?;
            let size = item.size as usize;
            if rest.len() < size || hex(&rest[..size]) != item.sha256 {
                return Err(RpcError::new(
                    ERR_CODE,
                    "A file changed on the way. Try again.",
                ));
            }
            parts.push((*item, &rest[..size]));
            rest = &rest[size..];
        }
        // What this computer no longer has goes, unless somebody changed it here.
        let gone: Vec<String> = placed
            .files
            .keys()
            .filter(|path| !by_path.contains_key(path.as_str()))
            .cloned()
            .collect();
        self.take_back(&mut placed, &gone);
        source.clone_into(&mut placed.source);
        placed.label = label.chars().filter(|c| !c.is_control()).take(60).collect();
        placed.at = now_unix_ms();
        let mut written = 0;
        let mut written_paths: BTreeSet<&str> = BTreeSet::new();
        for (item, bytes) in parts {
            if !matches!(self.state(&placed, item), State::Missing | State::Older) {
                continue;
            }
            let at = self.home.join(&item.path);
            if let Some(dir) = at.parent() {
                fs::create_dir_all(dir).map_err(code_err)?;
            }
            write_atomic(&at, bytes).map_err(code_err)?;
            set_mode(&at, item.run);
            placed.files.insert(item.path.clone(), item.sha256.clone());
            written_paths.insert(item.path.as_str());
            written += 1;
            // Remembered as we go: after a lost line nothing of ours is taken for somebody else's.
            if written % 200 == 0 {
                self.write(&placed)?;
            }
        }
        self.write(&placed)?;
        let remaining: Vec<&Item> = files
            .iter()
            .filter(|item| !written_paths.contains(item.path.as_str()))
            .collect();
        let kept: Vec<&str> = if remaining.is_empty() {
            Vec::new()
        } else {
            let threads = thread::available_parallelism()
                .map(|n| n.get().clamp(1, 8))
                .unwrap_or(4);
            let chunk_size = remaining.len().div_ceil(threads).max(1);
            thread::scope(|scope| {
                let handles: Vec<_> = remaining
                    .chunks(chunk_size)
                    .map(|slice| {
                        scope.spawn(|| {
                            slice
                                .iter()
                                .filter(|item| self.state(&placed, item) == State::Foreign)
                                .map(|item| item.path.as_str())
                                .collect::<Vec<_>>()
                        })
                    })
                    .collect();
                handles
                    .into_iter()
                    .flat_map(|h| h.join().unwrap_or_default())
                    .collect()
            })
        };
        let mut done = self.status(&placed);
        done["written"] = json!(written);
        done["there"] = json!(files.len() - kept.len());
        done["kept"] = json!(kept);
        Ok(done)
    }

    fn clear(&self, source: &str) -> Result<Value, RpcError> {
        let mut placed = self.read();
        self.owner(&placed, source)?;
        let all: Vec<String> = placed.files.keys().cloned().collect();
        let removed = self.take_back(&mut placed, &all);
        self.write(&Placed::default())?;
        Ok(json!({ "removed": removed }))
    }

    /// Removes files that are still as they were placed, and folders that are empty afterwards.
    fn take_back(&self, placed: &mut Placed, paths: &[String]) -> usize {
        let mut removed = 0;
        for path in paths {
            let Some(hash) = placed.files.remove(path) else {
                continue;
            };
            let at = self.home.join(path);
            if !is_allowed(path)
                || !is_plain(&self.home, path)
                || hash_of(&at).as_ref() != Some(&hash)
                || fs::remove_file(&at).is_err()
            {
                continue;
            }
            removed += 1;
            let Some(root) = ROOTS
                .iter()
                .find(|root| path.starts_with(&format!("{root}/")))
            else {
                continue;
            };
            let root = self.home.join(root);
            let mut dir = at.parent();
            while let Some(at) = dir.filter(|d| d.starts_with(&root)) {
                if fs::remove_dir(at).is_err() {
                    break;
                }
                dir = at.parent();
            }
        }
        removed
    }
}

#[cfg(unix)]
fn set_mode(path: &Path, run: bool) {
    use std::os::unix::fs::PermissionsExt;
    let mode = if run { 0o700 } else { 0o600 };
    let _ = fs::set_permissions(path, fs::Permissions::from_mode(mode));
}

#[cfg(not(unix))]
fn set_mode(_path: &Path, _run: bool) {}

/// This computer, for the hub: a name to show, and an id that says nothing else about it.
fn this_computer(home: &Path) -> (String, String) {
    let label = host_name();
    let id = hex(format!("{label}\n{}", home.display()).as_bytes());
    (id[..16].to_owned(), label)
}

/// Brings the hub up to date. `take`: the user asked for it here, so this computer is the source from now on.
pub fn send(link: &mut NodeLink, take: bool) -> Result<Value, RpcError> {
    let home = locate::home();
    let (source, label) = this_computer(&home);
    let (files, sources) = collect(&home);
    let offer = link.call(
        METHOD_HUB_PERSONAL,
        json!({ "action": "offer", "source": source, "take": take, "files": files }),
    )?;
    if offer.get("upToDate").and_then(Value::as_bool) == Some(true) {
        return Ok(offer);
    }
    let use_gzip = offer.get("gzip").and_then(Value::as_bool) == Some(true);
    let wanted: BTreeSet<String> =
        serde_json::from_value(offer["wanted"].clone()).map_err(code_err)?;
    let wanted: Vec<String> = wanted.into_iter().collect();
    let mut upload_id = None;
    if !wanted.is_empty() {
        let pack = temp_file("personal");
        let packed = pack_files(&pack, &files, &sources, &wanted, use_gzip);
        let sent = packed.and_then(|()| upload(link, &pack));
        let _ = fs::remove_file(&pack);
        upload_id = Some(sent?);
    }
    link.call(
        METHOD_HUB_PERSONAL,
        json!({
            "action": "place",
            "source": source,
            "label": label,
            "files": files,
            "wanted": wanted,
            "upload": upload_id,
            "encoding": use_gzip.then_some("gzip"),
        }),
    )
}

pub fn take_away(link: &mut NodeLink) -> Result<Value, RpcError> {
    let (source, _) = this_computer(&locate::home());
    link.call(
        METHOD_HUB_PERSONAL,
        json!({ "action": "clear", "source": source }),
    )
}

fn pack_files(
    pack: &Path,
    files: &[Item],
    sources: &[PathBuf],
    wanted: &[String],
    gzip: bool,
) -> Result<(), RpcError> {
    let from: BTreeMap<&str, &PathBuf> =
        files.iter().map(|f| f.path.as_str()).zip(sources).collect();
    let mut open = fs::OpenOptions::new();
    open.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut open, 0o600);
    let out = open.open(pack).map_err(code_err)?;
    if gzip {
        let mut gz = GzEncoder::new(out, Compression::fast());
        for path in wanted {
            let source = from
                .get(path.as_str())
                .ok_or_else(|| RpcError::new(ERR_CODE, "unknown file"))?;
            let mut file = fs::File::open(source).map_err(code_err)?.take(MAX_FILE);
            std::io::copy(&mut file, &mut gz).map_err(code_err)?;
        }
        gz.finish().map_err(code_err)?.flush().map_err(code_err)?;
    } else {
        let mut out = out;
        for path in wanted {
            let source = from
                .get(path.as_str())
                .ok_or_else(|| RpcError::new(ERR_CODE, "unknown file"))?;
            let mut file = fs::File::open(source).map_err(code_err)?.take(MAX_FILE);
            std::io::copy(&mut file, &mut out).map_err(code_err)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_link_does_not_lead_to_keys_and_conversations() {
        let home = temp_file("personal");
        let real = |path: &str| home.join(path);
        for private in [
            "",
            ".ssh/x",
            ".config/gh/hosts.yml",
            ".clanker/hub/channels.json",
            ".clanker",
            ".claude/settings.json",
            ".claude/projects/chat",
            ".codex",
            ".gemini/google_accounts.json",
        ] {
            assert!(is_private(&home, &real(private)), "{private}");
        }
        assert!(is_private(&home, home.parent().unwrap()));
        for own in [
            ".claude/skills/plot",
            ".claude/CLAUDE.md",
            ".clanker/modules/drawings/1.0.0/skills/drawings",
            "dev/skills/plot",
            ".config/clanker/plot",
        ] {
            assert!(!is_private(&home, &real(own)), "{own}");
        }
    }
}
