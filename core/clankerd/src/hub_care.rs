//! What a hub needs to run for months without anybody looking: how full it is, whether it is well, clearing away
//! what deleted chats left behind, and a copy that another computer can go on from.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, Weak};
use std::thread;
use std::time::{Duration, Instant, SystemTime};

use clanker_core::chat_store::write_json_atomic;
use clanker_core::code_transfer as code;
use clanker_protocol::RpcError;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::hub::lock;
use crate::hub_chats::HubChats;
use crate::hub_code::{code_err, HubCode, Place};
use crate::hub_home::HubHome;
use crate::hub_rules::Rules;
use crate::state::now_unix_ms;
use crate::turn_journal::now_iso_utc;

pub const ERR_FULL: &str = "HUB_FULL";
const MB: u64 = 1024 * 1024;
const DAY_MS: u64 = 24 * 3600 * 1000;
/// Counting a folder with many small files takes a while, so an older number is good enough.
const COUNT_AGAIN: Duration = Duration::from_secs(300);
const CARE_FIRST: Duration = Duration::from_secs(10 * 60);
const CARE_AGAIN: Duration = Duration::from_secs(6 * 3600);
const PACK_AGAIN: Duration = Duration::from_secs(7 * 24 * 3600);
/// The version of the folder that `backup` writes.
const BACKUP_FORMAT: u64 = 1;

// --- Space -----------------------------------------------------------------------------------------

/// What is left for this user on the disk that holds `path`.
#[cfg(unix)]
pub fn free_bytes(path: &Path) -> Option<u64> {
    use std::os::unix::ffi::OsStrExt;
    let path = std::ffi::CString::new(path.as_os_str().as_bytes()).ok()?;
    // SAFETY: a plain C struct for which all zeros is a valid value.
    let mut stat: libc::statvfs = unsafe { std::mem::zeroed() };
    // SAFETY: a valid C string and a valid place for the answer.
    if unsafe { libc::statvfs(path.as_ptr(), &mut stat) } != 0 {
        return None;
    }
    #[allow(clippy::unnecessary_cast)] // the types differ between systems
    Some(stat.f_bavail as u64 * stat.f_frsize as u64)
}

#[cfg(windows)]
pub fn free_bytes(path: &Path) -> Option<u64> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
    let wide: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
    let mut free = 0u64;
    // SAFETY: a path that ends with zero and a valid place for the answer; the others may be null.
    let ok = unsafe {
        GetDiskFreeSpaceExW(
            wide.as_ptr(),
            &mut free,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        )
    };
    (ok != 0).then_some(free)
}

fn folder_bytes(dir: &Path) -> u64 {
    let mut sum = 0;
    let mut open = vec![dir.to_path_buf()];
    while let Some(dir) = open.pop() {
        for entry in fs::read_dir(dir).into_iter().flatten().flatten() {
            // Links are not followed: what they lead to is not the hub's.
            let Ok(meta) = entry.path().symlink_metadata() else {
                continue;
            };
            if meta.is_dir() {
                open.push(entry.path());
            } else {
                sum += meta.len();
            }
        }
    }
    sum
}

#[derive(Default)]
pub struct Space {
    counted: Arc<Mutex<Option<(Instant, u64)>>>,
    counting: Arc<AtomicBool>,
}

impl Space {
    /// The size of the hub's folder. The first time it is counted now, later in the background.
    pub fn used(&self, home: &HubHome) -> u64 {
        let known = *lock(&self.counted);
        match known {
            None => {
                let used = folder_bytes(home.dir());
                *lock(&self.counted) = Some((Instant::now(), used));
                used
            }
            Some((at, used)) => {
                if at.elapsed() > COUNT_AGAIN && !self.counting.swap(true, Ordering::SeqCst) {
                    let (counted, counting) =
                        (Arc::clone(&self.counted), Arc::clone(&self.counting));
                    let dir = home.dir().to_path_buf();
                    thread::spawn(move || {
                        let used = folder_bytes(&dir);
                        *lock(&counted) = Some((Instant::now(), used));
                        counting.store(false, Ordering::SeqCst);
                    });
                }
                used
            }
        }
    }

    /// Something large was taken away, so the old number is no longer true.
    pub fn forget(&self) {
        *lock(&self.counted) = None;
    }

    pub fn check(&self, home: &HubHome, rules: &Rules) -> Result<(), RpcError> {
        if let Some(free) = free_bytes(home.dir()).map(|b| b / MB) {
            if free < rules.min_free_mb {
                return Err(RpcError::new(ERR_FULL, format!(
                    "The disk of this computer is almost full ({free} MB left), so nothing new starts. Free some space or delete chats that are done.",
                )));
            }
        }
        if let Some(most) = rules.max_disk_mb {
            let used = self.used(home) / MB;
            if used >= most {
                return Err(RpcError::new(ERR_FULL, format!(
                    "The space for chats and projects on this computer is used up ({used} of {most} MB). Delete chats that are done.",
                )));
            }
        }
        Ok(())
    }
}

// --- Is it well? -----------------------------------------------------------------------------------

/// For a person, a monitor or a container's health check. Numbers only, nothing from the chats.
pub fn health(chats: &HubChats, hub_code: &HubCode, since: Instant) -> Value {
    let rules = hub_code.rules.now();
    let (running, waiting, unsaved) = chats.load_now();
    let home = hub_code.home();
    let space = rules
        .as_ref()
        .map_err(Clone::clone)
        .and_then(|rules| hub_code.check_space(rules));
    let damaged = damaged_files(home);
    let mut problems: Vec<String> = Vec::new();
    problems.extend(space.err().map(|e| e.message));
    if unsaved > 0 {
        problems.push(format!("{unsaved} chats could not be saved yet."));
    }
    if !damaged.is_empty() {
        problems.push(format!(
            "Damaged files were put aside: {}",
            damaged.join(", ")
        ));
    }
    json!({
        "ok": problems.is_empty(),
        "problems": problems,
        "version": env!("CARGO_PKG_VERSION"),
        "upSeconds": since.elapsed().as_secs(),
        "running": running,
        "waiting": waiting,
        "maxRunning": rules.as_ref().ok().map(|r| r.max_running),
        "freeMb": free_bytes(home.dir()).map(|b| b / MB),
        "usedMb": hub_code.space().used(home) / MB,
        "maxDiskMb": rules.ok().and_then(|r| r.max_disk_mb),
    })
}

// --- Damaged files ---------------------------------------------------------------------------------

/// Reads settings of the hub. A file that cannot be understood is put aside under another name, so that the next
/// save does not write over what somebody may still repair.
pub fn read_or_put_aside<T: serde::de::DeserializeOwned + Default>(file: &Path) -> io::Result<T> {
    let raw = match fs::read(file) {
        Ok(raw) => raw,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(T::default()),
        Err(e) => return Err(e),
    };
    match serde_json::from_slice(&raw) {
        Ok(value) => Ok(value),
        Err(e) => {
            let name = file.file_name().unwrap_or_default().to_string_lossy();
            let aside = file.with_file_name(format!("{name}.damaged-{}", now_unix_ms()));
            clanker_core::log_line!(
                "clankerd: {name} cannot be read ({e}); it is kept as {}",
                aside.display()
            );
            fs::rename(file, aside)?;
            Ok(T::default())
        }
    }
}

fn damaged_files(home: &HubHome) -> Vec<String> {
    fs::read_dir(home.dir())
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .filter(|name| name.contains(".damaged-"))
        .collect()
}

// --- What deleted chats leave ----------------------------------------------------------------------

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Gone {
    chat_id: String,
    project: String,
    at: u64,
}

impl HubCode {
    fn gone_file(&self, chat_id: &str) -> PathBuf {
        self.home().gone().join(format!("{chat_id}.json"))
    }

    pub(crate) fn note_gone(&self, place: &Place) -> Result<(), RpcError> {
        let note = Gone {
            chat_id: place.chat_id.clone(),
            project: place.project.clone(),
            at: now_unix_ms(),
        };
        fs::create_dir_all(self.home().gone()).map_err(code_err)?;
        let note = serde_json::to_value(note).map_err(code_err)?;
        write_json_atomic(&self.gone_file(&place.chat_id), &note).map_err(code_err)
    }

    /// Takes away everything that is left of a deleted chat: its result, the files that were put aside, and the
    /// project's copy when no other chat needs it.
    pub fn erase(&self, chat_id: &str) -> Result<(), RpcError> {
        if self.place(chat_id).is_some() {
            return Err(code_err("Delete the chat first."));
        }
        let file = self.gone_file(chat_id);
        let gone: Option<Gone> = fs::read(&file)
            .ok()
            .and_then(|raw| serde_json::from_slice(&raw).ok());
        for dir in [self.home().kept(), self.home().attachments()] {
            remove_dir(&dir.join(chat_id)).map_err(code_err)?;
        }
        if let Some(gone) = gone {
            let guard = self.project_lock(&gone.project);
            let _guard = lock(&guard);
            let repo = self.repo(&gone.project);
            if repo.is_dir() {
                code::forget_chat(&repo, chat_id).map_err(code_err)?;
                let others = self.projects().iter().any(|p| p.project == gone.project)
                    || self
                        .gone_chats()
                        .iter()
                        .any(|g| g.project == gone.project && g.chat_id != chat_id);
                if others {
                    code::pack(&repo, true).map_err(code_err)?;
                } else {
                    remove_dir(&repo).map_err(code_err)?;
                    remove_dir(&self.home().work().join(&gone.project)).map_err(code_err)?;
                }
            }
            fs::remove_file(&file).map_err(code_err)?;
        }
        self.space().forget();
        Ok(())
    }

    fn gone_chats(&self) -> Vec<Gone> {
        fs::read_dir(self.home().gone())
            .into_iter()
            .flatten()
            .flatten()
            .filter_map(|e| serde_json::from_slice(&fs::read(e.path()).ok()?).ok())
            .collect()
    }

    fn pack_projects(&self) {
        for entry in fs::read_dir(self.home().repos())
            .into_iter()
            .flatten()
            .flatten()
        {
            let repo = entry.path();
            let key = entry.file_name().to_string_lossy().replace(".git", "");
            let mark = repo.join("clanker-packed");
            let recently = fs::metadata(&mark)
                .and_then(|m| m.modified())
                .is_ok_and(|at| {
                    SystemTime::now().duration_since(at).unwrap_or_default() < PACK_AGAIN
                });
            if recently {
                continue;
            }
            let guard = self.project_lock(&key);
            let _guard = lock(&guard);
            match code::pack(&repo, false) {
                Ok(()) => {
                    let _ = fs::write(&mark, b"");
                }
                Err(e) => clanker_core::log_line!("clankerd: tidying up a project: {e}"),
            }
        }
    }
}

fn remove_dir(dir: &Path) -> io::Result<()> {
    match fs::remove_dir_all(dir) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

/// Clears up a few times a day.
pub fn start(chats: &Arc<HubChats>, hub_code: &Arc<HubCode>) {
    let (chats, hub_code): (Weak<HubChats>, Weak<HubCode>) =
        (Arc::downgrade(chats), Arc::downgrade(hub_code));
    let _ = thread::Builder::new()
        .name("clankerd-care".into())
        .spawn(move || {
            let mut next = Instant::now() + CARE_FIRST;
            loop {
                thread::sleep(Duration::from_secs(20));
                let (Some(chats), Some(hub_code)) = (chats.upgrade(), hub_code.upgrade()) else {
                    return;
                };
                if Instant::now() < next {
                    continue;
                }
                // Packing a large project keeps it busy, so it waits until no agent works.
                if chats.load_now().0 > 0 {
                    continue;
                }
                next = Instant::now() + CARE_AGAIN;
                clear_up(&hub_code);
            }
        });
}

fn clear_up(hub_code: &HubCode) {
    let Ok(rules) = hub_code.rules.now() else {
        return;
    };
    hub_code.record.forget(rules.keep_record_days);
    let limit = now_unix_ms().saturating_sub(rules.keep_deleted_days * DAY_MS);
    for gone in hub_code.gone_chats().iter().filter(|g| g.at < limit) {
        if let Err(e) = hub_code.erase(&gone.chat_id) {
            clanker_core::log_line!("clankerd: clearing up a deleted chat: {}", e.message);
        }
    }
    hub_code.pack_projects();
    hub_code.space().forget();
}

// --- A copy to go on from --------------------------------------------------------------------------

/// Folders and files of a hub that a copy contains as they are.
const COPIED: [&str; 7] = [
    "chats",
    "running",
    "places",
    "attachments",
    "kept",
    "gone",
    "record",
];
const LEFT_OUT: &str = "Sign-ins of the agent tools, keys of Slack and Teams, and the rules of the computer are not in this copy. Sign in and connect them again after restoring.";

fn copy_dir(from: &Path, to: &Path) -> io::Result<()> {
    fs::create_dir_all(to)?;
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        let kind = entry.file_type()?;
        let to = to.join(entry.file_name());
        if kind.is_dir() {
            copy_dir(&entry.path(), &to)?;
        } else if kind.is_file() {
            fs::copy(entry.path(), &to)?;
        }
    }
    Ok(())
}

fn is_empty(dir: &Path) -> bool {
    fs::read_dir(dir).map_or(true, |mut d| d.next().is_none())
}

/// Copies chats, projects and the agents' work into an empty folder. The hub may go on meanwhile. The list of
/// contents is written last, so a copy that broke off is not taken for a whole one.
pub fn backup(home: &HubHome, to: &Path) -> Result<Value, String> {
    let text = |e: &dyn std::fmt::Display| e.to_string();
    if !is_empty(to) {
        return Err("The folder for the copy must be empty or not exist yet.".into());
    }
    fs::create_dir_all(to).map_err(|e| text(&e))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(to, fs::Permissions::from_mode(0o700)).map_err(|e| text(&e))?;
    }
    let hub_code = HubCode::new(home.clone());
    // What the agents left in their folders is part of it.
    let mut projects: Vec<String> = Vec::new();
    for entry in fs::read_dir(home.places()).into_iter().flatten().flatten() {
        let place: Place = fs::read(entry.path())
            .map_err(|e| text(&e))
            .and_then(|raw| serde_json::from_slice(&raw).map_err(|e| text(&e)))?;
        if Path::new(&place.dir).join(".git").exists() {
            hub_code.keep_result(&place).map_err(|e| e.message)?;
        }
        if !projects.contains(&place.project) {
            projects.push(place.project);
        }
    }
    for name in COPIED {
        let from = home.dir().join(name);
        if from.is_dir() {
            copy_dir(&from, &to.join(name)).map_err(|e| format!("{name}: {e}"))?;
        }
    }
    let web = home.web_file();
    if web.is_file() {
        fs::copy(&web, to.join("web.json")).map_err(|e| text(&e))?;
    }
    fs::create_dir_all(to.join("repos")).map_err(|e| text(&e))?;
    for key in &projects {
        let bundle = to.join("repos").join(format!("{key}.bundle"));
        code::bundle_everything(&hub_code.repo(key), &bundle).map_err(|e| text(&e))?;
    }
    let chats = fs::read_dir(to.join("chats")).map_or(0, Iterator::count);
    let list = json!({
        "format": BACKUP_FORMAT, "version": env!("CARGO_PKG_VERSION"), "at": now_iso_utc(),
        "home": home.dir().to_string_lossy(), "chats": chats, "projects": projects.len(), "leftOut": LEFT_OUT,
    });
    write_json_atomic(&to.join("backup.json"), &list).map_err(|e| text(&e))?;
    Ok(list)
}

/// Replaces the beginning of every path that leads into the old hub.
fn move_paths(value: &mut Value, from: &str, to: &str) {
    match value {
        Value::String(text) => {
            if let Some(rest) = text.strip_prefix(from) {
                if rest.starts_with(['/', '\\']) {
                    *text = format!("{to}{rest}");
                }
            }
        }
        Value::Array(all) => all.iter_mut().for_each(|v| move_paths(v, from, to)),
        Value::Object(map) => map.values_mut().for_each(|v| move_paths(v, from, to)),
        _ => {}
    }
}

/// Sets a hub up from a copy. Only where no hub has chats yet: nothing is ever written over.
pub fn restore(home: &HubHome, from: &Path) -> Result<Value, String> {
    let text = |e: &dyn std::fmt::Display| e.to_string();
    let list: Value = fs::read(from.join("backup.json"))
        .map_err(|_| "This folder holds no complete copy of a hub.".to_owned())
        .and_then(|raw| serde_json::from_slice(&raw).map_err(|e| text(&e)))?;
    if list["format"] != BACKUP_FORMAT {
        return Err("This copy was made by a newer version. Update Clanker first.".into());
    }
    if !is_empty(&home.chats()) || !is_empty(&home.places()) {
        return Err("This computer has chats already. A copy goes only into an empty hub.".into());
    }
    home.create().map_err(|e| text(&e))?;
    for name in COPIED {
        let there = from.join(name);
        if there.is_dir() {
            copy_dir(&there, &home.dir().join(name)).map_err(|e| format!("{name}: {e}"))?;
        }
    }
    if from.join("web.json").is_file() && !home.web_file().exists() {
        fs::copy(from.join("web.json"), home.web_file()).map_err(|e| text(&e))?;
    }
    let old = list["home"].as_str().unwrap_or("").to_owned();
    let new = home.dir().to_string_lossy().into_owned();
    for name in ["chats", "places"] {
        for entry in fs::read_dir(home.dir().join(name)).map_err(|e| text(&e))? {
            let file = entry.map_err(|e| text(&e))?.path();
            let mut doc: Value = fs::read(&file)
                .map_err(|e| text(&e))
                .and_then(|raw| serde_json::from_slice(&raw).map_err(|e| text(&e)))?;
            if name == "chats" {
                // The agents' own sessions stayed on the other computer.
                if let Some(doc) = doc.as_object_mut() {
                    doc.remove("sessions");
                }
            }
            move_paths(&mut doc, &old, &new);
            write_json_atomic(&file, &doc).map_err(|e| text(&e))?;
        }
    }
    let hub_code = HubCode::new(home.clone());
    for entry in fs::read_dir(home.places()).map_err(|e| text(&e))?.flatten() {
        let place: Place = fs::read(entry.path())
            .map_err(|e| text(&e))
            .and_then(|raw| serde_json::from_slice(&raw).map_err(|e| text(&e)))?;
        let repo = hub_code.repo(&place.project);
        if !repo.is_dir() {
            code::ensure_bare_repo(&repo).map_err(|e| text(&e))?;
            let bundle = from.join("repos").join(format!("{}.bundle", place.project));
            code::take_everything(&repo, &bundle).map_err(|e| text(&e))?;
        }
        let dir = Path::new(&place.dir);
        code::prepare_worktree(
            &repo,
            dir,
            &place.branch,
            &place.base,
            place.head.as_deref(),
        )
        .map_err(|e| text(&e))?;
        code::configure_worktree(
            dir,
            place.user_name.as_deref(),
            place.user_email.as_deref(),
            place.origin.as_deref(),
        );
        let result = code::resolve_ref(&repo, &format!("refs/clanker/{}/result", place.chat_id));
        if let Ok(result) = result {
            let undo = format!("refs/clanker/{}/undo", place.chat_id);
            let done = code::apply_result(dir, &place.base, &result, &undo, false)
                .map_err(|e| text(&e))?;
            if !done.applied {
                return Err(format!(
                    "The work of the chat {} did not fit.",
                    place.chat_id
                ));
            }
        }
    }
    Ok(list)
}
