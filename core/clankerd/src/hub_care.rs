//! What a hub needs to run for months without anybody looking: how full it is, whether it is well, clearing away
//! what deleted chats left behind, and a copy that another computer can go on from.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, Weak};
use std::thread;
use std::time::{Duration, Instant, SystemTime};

use clanker_core::chat_store::{write_atomic, write_json_atomic};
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
/// `clankerd hub health` gives up after 10 seconds.
const COUNT_WAIT: Duration = Duration::from_secs(4);
const CARE_FIRST: Duration = Duration::from_secs(10 * 60);
const CARE_AGAIN: Duration = Duration::from_secs(6 * 3600);
const PACK_AGAIN: Duration = Duration::from_secs(7 * 24 * 3600);
/// Its age says when a project was last tidied up.
const PACKED: &str = "clanker-packed";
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
        if let Some(used) = self.known(home) {
            return used;
        }
        let used = folder_bytes(home.dir());
        *lock(&self.counted) = Some((Instant::now(), used));
        used
    }

    /// The last number. Without one it waits a moment, but never as long as a large folder may take.
    fn soon(&self, home: &HubHome) -> Option<u64> {
        let until = Instant::now() + COUNT_WAIT;
        loop {
            let known = self.known(home);
            if known.is_some() || Instant::now() >= until {
                return known;
            }
            thread::sleep(Duration::from_millis(10));
        }
    }

    /// The last number, without waiting for a new one.
    fn known(&self, home: &HubHome) -> Option<u64> {
        let known = *lock(&self.counted);
        if known.is_none_or(|(at, _)| at.elapsed() > COUNT_AGAIN) {
            self.count_in_background(home);
        }
        known.map(|(_, used)| used)
    }

    fn count_in_background(&self, home: &HubHome) {
        if self.counting.swap(true, Ordering::SeqCst) {
            return;
        }
        let (counted, counting) = (Arc::clone(&self.counted), Arc::clone(&self.counting));
        let dir = home.dir().to_path_buf();
        thread::spawn(move || {
            let used = folder_bytes(&dir);
            *lock(&counted) = Some((Instant::now(), used));
            counting.store(false, Ordering::SeqCst);
        });
    }

    /// Something large was taken away, so the old number is no longer true.
    pub fn forget(&self) {
        *lock(&self.counted) = None;
    }

    /// `count`: wait for the first number. Without it a hub whose size is not known yet counts as not full.
    pub fn check(&self, home: &HubHome, rules: &Rules, count: bool) -> Result<(), RpcError> {
        if let Some(free) = free_bytes(home.dir()).map(|b| b / MB) {
            if free < rules.min_free_mb {
                return Err(RpcError::new(ERR_FULL, format!(
                    "The disk of this computer is almost full ({free} MB left), so nothing new starts. Free some space or delete chats that are done.",
                )));
            }
        }
        if let Some(most) = rules.max_disk_mb {
            let used = if count {
                self.used(home)
            } else {
                self.known(home).unwrap_or_default()
            } / MB;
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
    let used = hub_code.space().soon(home);
    let space = rules
        .as_ref()
        .map_err(Clone::clone)
        .and_then(|rules| hub_code.check_known_space(rules));
    let damaged = damaged_files(home);
    let mut problems: Vec<String> = Vec::new();
    problems.extend(space.err().map(|e| e.message));
    if unsaved > 0 {
        problems.push(format!("{unsaved} chats could not be saved yet."));
    }
    let lost = hub_code.shelf.damaged().len();
    if lost > 0 {
        problems.push(format!(
            "{lost} shared chats had damaged lines. A computer that still has those messages sends them again.",
        ));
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
        "usedMb": used.map(|b| b / MB),
        "maxDiskMb": rules.ok().and_then(|r| r.max_disk_mb),
    })
}

/// Memory in use and the most there is, in MB. In a container both are the container's own.
pub fn memory_mb() -> Option<(u64, u64)> {
    if cfg!(target_os = "macos") {
        let ask = |program: &str, args: &[&str]| {
            let out = std::process::Command::new(program)
                .args(args)
                .output()
                .ok()?;
            String::from_utf8(out.stdout).ok()
        };
        let total: u64 = ask("/usr/sbin/sysctl", &["-n", "hw.memsize"])?
            .trim()
            .parse()
            .ok()?;
        let free = mac_free_bytes(&ask("/usr/bin/vm_stat", &[])?)?;
        return Some((total.saturating_sub(free) / MB, total / MB));
    }
    let read = |path: &str| fs::read_to_string(path).ok();
    let limited = || {
        let max: u64 = read("/sys/fs/cgroup/memory.max")?.trim().parse().ok()?;
        let now: u64 = read("/sys/fs/cgroup/memory.current")?.trim().parse().ok()?;
        // Files kept in memory only because there is room do not count as used.
        let spare = field(&read("/sys/fs/cgroup/memory.stat")?, "inactive_file").unwrap_or(0);
        Some((now.saturating_sub(spare) / MB, max / MB))
    };
    let whole = || {
        let info = read("/proc/meminfo")?;
        let total = field(&info, "MemTotal:")?;
        let free = field(&info, "MemAvailable:")?;
        Some((total.saturating_sub(free) / 1024, total / 1024))
    };
    limited().or_else(whole)
}

/// What `vm_stat` calls free, or keeps only because there is room.
fn mac_free_bytes(text: &str) -> Option<u64> {
    let page: u64 = text
        .split("page size of ")
        .nth(1)?
        .split_whitespace()
        .next()?
        .parse()
        .ok()?;
    let pages = |name: &str| -> Option<u64> {
        let line = text.lines().find_map(|line| line.strip_prefix(name))?;
        line.trim().trim_end_matches('.').parse().ok()
    };
    Some(
        page * (pages("Pages free:")?
            + pages("Pages inactive:")?
            + pages("Pages speculative:").unwrap_or(0)),
    )
}

/// The number behind a name in a list with one name per line.
fn field(text: &str, name: &str) -> Option<u64> {
    text.lines().find_map(|line| {
        let mut words = line.split_whitespace();
        (words.next()? == name).then(|| words.next()?.parse().ok())?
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
    pub(crate) fn gone_file(&self, chat_id: &str) -> PathBuf {
        self.home().gone().join(format!("{chat_id}.json"))
    }

    /// `project` is empty for a chat without one.
    pub(crate) fn note_gone(&self, chat_id: &str, project: &str) -> Result<(), RpcError> {
        let note = Gone {
            chat_id: chat_id.to_owned(),
            project: project.to_owned(),
            at: now_unix_ms(),
        };
        fs::create_dir_all(self.home().gone()).map_err(code_err)?;
        let note = serde_json::to_value(note).map_err(code_err)?;
        write_json_atomic(&self.gone_file(chat_id), &note).map_err(code_err)
    }

    /// A chat without a project that was deleted and is used again. What it has now must not go with the old note.
    /// (With a project, `prepare` sees to it.)
    pub(crate) fn is_back(&self, chat_id: &str) -> Result<(), RpcError> {
        let file = self.gone_file(chat_id);
        if !file.exists() {
            return Ok(()); // nearly always, and then nobody waits for the lock
        }
        let guard = self.project_lock("");
        let _guard = lock(&guard);
        let gone = fs::read(&file)
            .ok()
            .and_then(|raw| serde_json::from_slice::<Gone>(&raw).ok());
        if gone.is_some_and(|gone| gone.project.is_empty()) {
            fs::remove_file(&file).map_err(code_err)?;
        }
        Ok(())
    }

    fn is_chat(&self, chat_id: &str) -> bool {
        self.home().chats().join(format!("{chat_id}.json")).exists()
    }

    /// Takes away everything that is left of a deleted chat: its result, its files, and the project's copy when no
    /// other chat needs it.
    pub fn erase(&self, chat_id: &str) -> Result<(), RpcError> {
        let file = self.gone_file(chat_id);
        let gone: Option<Gone> = fs::read(&file)
            .ok()
            .and_then(|raw| serde_json::from_slice(&raw).ok());
        let project = gone.as_ref().map_or("", |g| g.project.as_str());
        let guard = self.project_lock(project);
        let _guard = lock(&guard);
        // Asked with the lock: `prepare` may just have given the chat a new folder. A file that is there and cannot
        // be read counts as well.
        if self.place_file(chat_id).exists() || self.is_chat(chat_id) {
            return Err(code_err("Delete the chat first."));
        }
        if gone.is_some() && !file.exists() {
            return Ok(()); // it came back a moment ago
        }
        let home = self.home();
        for dir in [home.kept(), home.attachments(), home.loose()] {
            remove_dir(&dir.join(chat_id)).map_err(code_err)?;
        }
        let repo = self.repo(project);
        if !project.is_empty() && repo.is_dir() {
            code::forget_chat(&repo, chat_id, &Self::branch(chat_id)).map_err(code_err)?;
            if self.is_needed(project, chat_id)? {
                code::pack(&repo).map_err(code_err)?;
                // What is newer than a day goes with the next clean-up.
                let _ = fs::remove_file(repo.join(PACKED));
            } else {
                remove_dir(&repo).map_err(code_err)?;
                remove_dir(&home.work().join(project)).map_err(code_err)?;
            }
        }
        if gone.is_some() {
            fs::remove_file(&file).map_err(code_err)?;
        }
        self.space().forget();
        Ok(())
    }

    /// Whether anything but this deleted chat uses the project's copy. In doubt nothing is taken away: a file that
    /// cannot be read may be the one that says so.
    fn is_needed(&self, project: &str, but: &str) -> Result<bool, RpcError> {
        // A folder of an agent is worth more than any note about it.
        let work = self.home().work().join(project);
        if fs::read_dir(work).is_ok_and(|mut dir| dir.next().is_some()) {
            return Ok(true);
        }
        for dir in [self.home().places(), self.home().gone()] {
            for entry in fs::read_dir(dir).into_iter().flatten() {
                let file = entry.map_err(code_err)?.path();
                let raw = match fs::read(&file) {
                    Ok(raw) => raw,
                    Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
                    Err(e) => return Err(code_err(e)),
                };
                let Ok(note) = serde_json::from_slice::<Value>(&raw) else {
                    return Err(code_err(format!(
                        "{} cannot be read, so the project stays.",
                        file.display()
                    )));
                };
                if note["project"] == project && note["chatId"] != but {
                    return Ok(true);
                }
            }
        }
        Ok(false)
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
            let mark = repo.join(PACKED);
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
            match code::pack(&repo) {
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
    let Ok(_one) = COPY_OR_CLEAR.try_lock() else {
        return; // again in a few hours
    };
    let Ok(rules) = hub_code.rules.now() else {
        return;
    };
    hub_code.record.forget(rules.keep_record_days);
    let limit = now_unix_ms().saturating_sub(rules.keep_deleted_days * DAY_MS);
    let due = |gone: &&Gone| gone.at < limit && !hub_code.is_chat(&gone.chat_id);
    for gone in hub_code.gone_chats().iter().filter(due) {
        if let Err(e) = hub_code.erase(&gone.chat_id) {
            clanker_core::log_line!("clankerd: clearing up a deleted chat: {}", e.message);
        }
    }
    hub_code.pack_projects();
    hub_code.shelf.clear_up();
}

// --- A copy to go on from --------------------------------------------------------------------------

/// Folders of a hub that a copy contains as they are. Chats and places are copied one by one.
const COPIED: [&str; 6] = [
    "attachments",
    "kept",
    "gone",
    "record",
    "work/loose",
    "shelf/chats",
];
/// What a restored hub consists of.
const RESTORED: [&str; 10] = [
    "chats",
    "running",
    "places",
    "repos",
    "work",
    "attachments",
    "kept",
    "gone",
    "uploads",
    "shelf",
];
/// Files of the agents' folders that no result contains, by chat.
const WORK_FILES: &str = "files";
/// What a copy has to consist of: every file with its size.
const FILES: &str = "files.json";
const LEFT_OUT: &str = "Files that Git ignores in a project, sign-ins of the agent tools, connected phones and guests, keys of Slack and Teams, and the rules of the computer are not in this copy. Sign in and connect them again after restoring.";

fn text(e: impl std::fmt::Display) -> String {
    e.to_string()
}

/// Copies a folder that may be in use. What disappears meanwhile was not meant to stay. What cannot be read is added
/// to `unread`, so that one file of somebody else does not stop all the others.
fn copy_dir(from: &Path, to: &Path, unread: &mut Vec<String>) -> io::Result<()> {
    let gone = |e: &io::Error| e.kind() == io::ErrorKind::NotFound;
    fs::create_dir_all(to)?;
    let mut skip = |path: &Path, e: &io::Error| {
        if !gone(e) {
            unread.push(format!("{}: {e}", path.display()));
        }
    };
    let entries = match fs::read_dir(from) {
        Ok(entries) => entries,
        Err(e) => {
            skip(from, &e);
            return Ok(());
        }
    };
    let mut dirs = Vec::new();
    for entry in entries {
        let entry = entry?;
        let path = entry.path();
        // Half written; it gets its real name when it is whole.
        if entry
            .file_name()
            .to_string_lossy()
            .starts_with(".clanker-tmp-")
        {
            continue;
        }
        let to = to.join(entry.file_name());
        let kind = match entry.file_type() {
            Ok(kind) => kind,
            Err(e) => {
                skip(&path, &e);
                continue;
            }
        };
        if kind.is_dir() {
            dirs.push((path, to));
        } else if kind.is_file() {
            // Opened first: then an error of the copy itself is about the place it goes to.
            match fs::File::open(&path) {
                Err(e) => skip(&path, &e),
                Ok(_) => match fs::copy(&path, &to) {
                    Err(e) if gone(&e) => {}
                    done => drop(done?),
                },
            }
        } else {
            copy_link(&path, &to)?;
        }
    }
    for (from, to) in dirs {
        copy_dir(&from, &to, unread)?;
    }
    Ok(())
}

/// As a link: what it leads to may be anywhere.
fn copy_link(from: &Path, to: &Path) -> io::Result<()> {
    #[cfg(unix)]
    if let Ok(target) = fs::read_link(from) {
        std::os::unix::fs::symlink(target, to)?;
    }
    #[cfg(not(unix))]
    let _ = (from, to);
    Ok(())
}

/// Every file in a folder with its size, by its path from there.
fn sizes(dir: &Path) -> io::Result<BTreeMap<String, u64>> {
    let mut found = BTreeMap::new();
    let mut open = vec![(dir.to_path_buf(), String::new())];
    while let Some((dir, name)) = open.pop() {
        for entry in fs::read_dir(dir)? {
            let entry = entry?;
            let name = format!("{name}{}", entry.file_name().to_string_lossy());
            let kind = entry.file_type()?;
            if kind.is_dir() {
                open.push((entry.path(), format!("{name}/")));
            } else if kind.is_file() {
                found.insert(name, entry.metadata()?.len());
            }
        }
    }
    Ok(found)
}

fn is_empty(dir: &Path) -> bool {
    fs::read_dir(dir).map_or(true, |mut d| d.next().is_none())
}

fn read_json<T: serde::de::DeserializeOwned>(file: &Path) -> Result<T, String> {
    let raw = fs::read(file).map_err(|e| format!("{}: {e}", file.display()))?;
    serde_json::from_slice(&raw).map_err(|e| format!("{}: {e}", file.display()))
}

/// The names of the JSON files in a folder, without the ending.
fn names_in(dir: &Path) -> BTreeSet<String> {
    fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            let name = name.strip_suffix(".json")?;
            (!name.starts_with('.')).then(|| name.to_owned())
        })
        .collect()
}

/// While a copy is made nothing is cleared up, and the other way round.
static COPY_OR_CLEAR: Mutex<()> = Mutex::new(());

/// Copies chats, projects and the agents' work into an empty folder. With `chats` the hub goes on meanwhile: every
/// chat is copied together with the files that belong to it. The list of contents is written last, so a copy that
/// broke off is not taken for a whole one.
pub fn backup(hub_code: &HubCode, chats: Option<&HubChats>, to: &Path) -> Result<Value, String> {
    let _one = COPY_OR_CLEAR
        .try_lock()
        .map_err(|_| "A copy is being made already, or old chats are being cleared up. Try again in a few minutes.".to_owned())?;
    let home = hub_code.home();
    if !to.is_absolute() {
        return Err("Name the folder for the copy with its whole path.".into());
    }
    if !is_empty(to) {
        return Err("The folder for the copy must be empty or not exist yet.".into());
    }
    for name in ["chats", "running", "places", "repos"] {
        fs::create_dir_all(to.join(name)).map_err(text)?;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(to, fs::Permissions::from_mode(0o700)).map_err(text)?;
    }
    let mut projects: BTreeSet<String> = BTreeSet::new();
    let mut results = serde_json::Map::new();
    let mut damaged: Vec<String> = Vec::new();
    let mut problems: Vec<String> = Vec::new();
    let mut named = Named {
        hub_code,
        chats: Vec::new(),
    };
    let all: BTreeSet<String> = &names_in(&home.chats()) | &names_in(&home.places());
    for chat_id in &all {
        let name = format!("{chat_id}.json");
        let file = home.chats().join(&name);
        let held = match chats {
            _ if !file.exists() => None,
            Some(chats) => match chats.copy_chat(chat_id, to) {
                Ok(held) => held,
                Err(_) if !file.exists() => None, // deleted meanwhile
                Err(e) => {
                    clanker_core::log_line!("clankerd: a chat is not in the copy: {}", e.message);
                    damaged.push(chat_id.clone());
                    None
                }
            },
            None if read_json::<Value>(&file).is_err() => {
                damaged.push(chat_id.clone());
                None
            }
            None => {
                fs::copy(&file, to.join("chats").join(&name)).map_err(text)?;
                let running = home.running().join(&name);
                if read_json::<Value>(&running).is_ok() {
                    fs::copy(running, to.join("running").join(&name)).map_err(text)?;
                }
                None
            }
        };
        let file = home.places().join(&name);
        let place: Place = match fs::read(&file) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => continue, // no project, or deleted meanwhile
            Err(e) => {
                problems.push(format!("{chat_id}: its project is not in the copy ({e})."));
                continue;
            }
            Ok(raw) => match serde_json::from_slice(&raw) {
                Ok(place) => place,
                Err(e) => {
                    problems.push(format!("{chat_id}: its project is not in the copy ({e})."));
                    continue;
                }
            },
        };
        if Path::new(&place.dir).join(".git").exists() {
            named.chats.push((place.project.clone(), chat_id.clone()));
            match copy_work(hub_code, &place, to, &mut problems) {
                Ok(work) => drop(results.insert(chat_id.clone(), work)),
                Err(_) if !file.exists() => continue, // deleted meanwhile
                Err(e) => problems.push(format!(
                    "{chat_id}: its newest work is not in the copy ({e})"
                )),
            }
        }
        drop(held);
        let copy = serde_json::to_value(&place).map_err(text)?;
        write_json_atomic(&to.join("places").join(&name), &copy).map_err(text)?;
        projects.insert(place.project);
    }
    for name in COPIED {
        let from = home.dir().join(name);
        if from.is_dir() {
            copy_dir(&from, &to.join(name), &mut problems).map_err(|e| format!("{name}: {e}"))?;
        }
    }
    // The result of a deleted chat stays for a while, also in the copy.
    for chat_id in names_in(&to.join("gone")) {
        let note = to.join("gone").join(format!("{chat_id}.json"));
        let gone: Gone = match read_json(&note) {
            Ok(gone) => gone,
            Err(e) => {
                let _ = fs::remove_file(&note); // `restore` takes only what it can read
                problems.push(format!("The note of the deleted chat {chat_id}: {e}"));
                continue;
            }
        };
        if !gone.project.is_empty() && code::has_refs(&hub_code.repo(&gone.project)) {
            projects.insert(gone.project);
        }
    }
    if home.web_file().is_file() {
        // A phone that was removed after the copy must not come back with it.
        let mut web: Value = read_json(&home.web_file())?;
        for keys in ["devices", "invites"] {
            web[keys] = json!([]);
        }
        write_json_atomic(&to.join("web.json"), &web).map_err(text)?;
    }
    for key in &projects {
        let guard = hub_code.project_lock(key);
        let _guard = lock(&guard);
        let repo = hub_code.repo(key);
        let bundle = to.join("repos").join(format!("{key}.bundle"));
        if let Err(e) = code::bundle_everything(&repo, &bundle) {
            let _ = fs::remove_file(&bundle);
            problems.push(format!("The project {key} is not in the copy ({e})"));
        }
    }
    let files = serde_json::to_value(sizes(to).map_err(text)?).map_err(text)?;
    write_json_atomic(&to.join(FILES), &files).map_err(text)?;
    let list = json!({
        "format": BACKUP_FORMAT, "version": env!("CARGO_PKG_VERSION"), "at": now_iso_utc(),
        "home": home.dir().to_string_lossy(), "chats": names_in(&to.join("chats")).len(),
        "projects": projects.len(), "results": results, "damaged": damaged, "problems": problems, "leftOut": LEFT_OUT,
    });
    write_json_atomic(&to.join("backup.json"), &list).map_err(text)?;
    Ok(list)
}

/// The names that keep the state of a copied chat until it is in the file: what the agent left, what that is compared
/// with, and the last commit of the agent.
const COPY_REFS: [&str; 3] = ["copy", "copy-base", "copy-tip"];

fn copy_ref(chat_id: &str, name: &str) -> String {
    format!("refs/clanker/{chat_id}/{name}")
}

/// Takes those names away again, however the copy ends.
struct Named<'a> {
    hub_code: &'a HubCode,
    chats: Vec<(String, String)>,
}

impl Drop for Named<'_> {
    fn drop(&mut self) {
        for (project, chat_id) in &self.chats {
            let guard = self.hub_code.project_lock(project);
            let _guard = lock(&guard);
            for name in COPY_REFS {
                let _ = code::delete_ref(&self.hub_code.repo(project), &copy_ref(chat_id, name));
            }
        }
    }
}

/// Puts what the agent left in its folder into the copy, also when the chat goes on meanwhile.
fn copy_work(
    hub_code: &HubCode,
    place: &Place,
    to: &Path,
    problems: &mut Vec<String>,
) -> Result<Value, String> {
    let dir = Path::new(&place.dir);
    let mut tries = 0;
    let snap = loop {
        match hub_code.keep_result(place) {
            Ok(snap) => break snap,
            // A working agent may take a file away while it is read.
            Err(_) if tries < 3 && dir.join(".git").exists() => {
                tries += 1;
                thread::sleep(Duration::from_millis(200));
            }
            Err(e) => return Err(e.message),
        }
    };
    let guard = hub_code.project_lock(&place.project);
    let _guard = lock(&guard);
    // The one that was the last when the files were read, not one the agent has made since.
    let tip = snap.head.clone().unwrap_or_else(|| place.base.clone());
    for (name, commit) in COPY_REFS.iter().zip([&snap.commit, &place.base, &tip]) {
        let name = copy_ref(&place.chat_id, name);
        code::import_bundle(&hub_code.repo(&place.project), None, commit, &name).map_err(text)?;
    }
    // Large and secret files and repositories of their own are in no result.
    for file in &snap.skipped {
        let path = file.path.trim_end_matches('/');
        let at = to.join(WORK_FILES).join(&place.chat_id).join(path);
        fs::create_dir_all(at.parent().unwrap_or(to)).map_err(text)?;
        let from = dir.join(path);
        match fs::symlink_metadata(&from) {
            Ok(meta) if meta.is_dir() => copy_dir(&from, &at, problems).map_err(text)?,
            Ok(meta) if meta.is_file() => match fs::File::open(&from) {
                Ok(_) => drop(fs::copy(&from, &at).map_err(text)?),
                Err(e) => problems.push(format!("{}: {e}", from.display())),
            },
            Ok(_) => copy_link(&from, &at).map_err(text)?,
            Err(_) => {}
        }
    }
    Ok(json!({ "commit": snap.commit, "tip": tip }))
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

/// Sets a hub up from a copy. Only where no hub has chats yet: nothing is ever written over. When something goes
/// wrong, the hub is empty again afterwards and the next try begins anew.
pub fn restore(home: &HubHome, from: &Path) -> Result<Value, String> {
    if !from.join("backup.json").is_file() {
        return Err("This folder holds no complete copy of a hub.".into());
    }
    let list: Value = read_json(&from.join("backup.json"))?;
    if list["format"] != BACKUP_FORMAT {
        return Err("This copy was made by a newer version. Update Clanker first.".into());
    }
    // Everything is looked at before anything is written.
    let there = sizes(from).map_err(text)?;
    for (name, size) in read_json::<BTreeMap<String, u64>>(&from.join(FILES))? {
        if there.get(&name) != Some(&size) {
            return Err(format!(
                "This copy is not whole: {name} is missing or was changed."
            ));
        }
    }
    for name in ["chats", "places", "running", "gone"] {
        for id in names_in(&from.join(name)) {
            let file = from.join(name).join(format!("{id}.json"));
            if name == "places" {
                read_json::<Place>(&file)?;
            } else {
                read_json::<Value>(&file)?;
            }
        }
    }
    let clear = || {
        for name in RESTORED {
            remove_dir(&home.dir().join(name)).map_err(text)?;
        }
        Ok::<(), String>(())
    };
    if home.restoring().exists() {
        clear()?; // the last try was cut off, and all of this is from it
    } else if RESTORED
        .iter()
        .any(|name| *name != "uploads" && !is_empty(&home.dir().join(name)))
    {
        return Err("This computer has chats already. A copy goes only into an empty hub.".into());
    }
    home.create().map_err(text)?;
    fs::write(home.restoring(), b"").map_err(text)?;
    let done = fill(home, from, &list);
    if done.is_err() {
        clear()?;
    }
    fs::remove_file(home.restoring()).map_err(text)?;
    done.map(|problems| {
        let mut list = list;
        if let Some(all) = list["problems"].as_array_mut() {
            all.extend(problems.into_iter().map(Value::from));
        }
        list
    })
}

/// Returns what is missing of single chats. One of them must not keep all the others from coming back.
fn fill(home: &HubHome, from: &Path, list: &Value) -> Result<Vec<String>, String> {
    let mut problems = Vec::new();
    for name in ["chats", "running", "places"]
        .into_iter()
        .chain(COPIED.into_iter().filter(|name| *name != "record"))
    {
        let there = from.join(name);
        if !there.is_dir() {
            continue;
        }
        copy_dir(&there, &home.dir().join(name), &mut problems)
            .map_err(|e| format!("{name}: {e}"))?;
    }
    let old = list["home"].as_str().unwrap_or("");
    let new = home.dir().to_string_lossy();
    for (name, dir) in [("chats", home.chats()), ("places", home.places())] {
        for id in names_in(&dir) {
            let file = dir.join(format!("{id}.json"));
            let mut doc: Value = read_json(&file)?;
            if name == "chats" {
                // The agents' own sessions stayed on the other computer.
                if let Some(doc) = doc.as_object_mut() {
                    doc.remove("sessions");
                }
            }
            move_paths(&mut doc, old, &new);
            write_json_atomic(&file, &doc).map_err(text)?;
        }
    }
    let hub_code = HubCode::new(home.clone());
    for entry in fs::read_dir(from.join("repos"))
        .into_iter()
        .flatten()
        .flatten()
    {
        let name = entry.file_name().to_string_lossy().into_owned();
        if let Some(key) = name.strip_suffix(".bundle") {
            let repo = hub_code.repo(key);
            code::ensure_bare_repo(&repo).map_err(text)?;
            code::take_everything(&repo, &entry.path()).map_err(text)?;
        }
    }
    for id in names_in(&home.places()) {
        let place: Place = read_json(&home.places().join(format!("{id}.json")))?;
        let work = &list["results"][&id];
        if let Err(e) = put_work(&hub_code, &place, work, &from.join(WORK_FILES).join(&id)) {
            problems.push(format!("{id}: its work is not in its folder ({e})"));
        }
    }
    // The record of this computer has begun already. What happened before goes in front of it.
    fs::create_dir_all(home.record()).map_err(text)?;
    for entry in fs::read_dir(from.join("record"))
        .into_iter()
        .flatten()
        .flatten()
    {
        let file = home.record().join(entry.file_name());
        let mut all = fs::read(entry.path()).map_err(text)?;
        let here = fs::read(&file).unwrap_or_default();
        if !here.starts_with(&all) {
            all.extend(here);
            write_atomic(&file, &all).map_err(text)?;
        }
    }
    // Last: a try that breaks off leaves nothing of it.
    if from.join("web.json").is_file() && !home.web_file().exists() {
        fs::copy(from.join("web.json"), home.web_file()).map_err(text)?;
    }
    Ok(problems)
}

/// Sets the folder of a chat up as the agent left it.
fn put_work(hub_code: &HubCode, place: &Place, work: &Value, files: &Path) -> Result<(), String> {
    let id = &place.chat_id;
    let repo = hub_code.repo(&place.project);
    let dir = Path::new(&place.dir);
    // The state that belongs to the copied chat. It may have gone on while the copy was made. The names are set
    // first, so the work stays in the project even when the folder cannot be made.
    let result = copy_ref(id, "result");
    if let Some(commit) = work["commit"].as_str() {
        code::import_bundle(&repo, None, commit, &result).map_err(text)?;
        code::import_bundle(&repo, None, &place.base, &copy_ref(id, "base")).map_err(text)?;
        for name in COPY_REFS {
            let _ = code::delete_ref(&repo, &copy_ref(id, name));
        }
    }
    let head = work["tip"].as_str().or(place.head.as_deref());
    code::prepare_worktree(&repo, dir, &place.branch, &place.base, head).map_err(text)?;
    code::configure_worktree(
        dir,
        place.user_name.as_deref(),
        place.user_email.as_deref(),
        place.origin.as_deref(),
    );
    if let Ok(commit) = code::resolve_ref(&repo, &result) {
        let undo = copy_ref(id, "undo");
        let done = code::apply_result(dir, &place.base, &commit, &undo, false).map_err(text)?;
        if !done.applied {
            return Err(format!("in the way: {}", done.conflicts.join(", ")));
        }
    }
    let mut unread = Vec::new();
    if files.is_dir() {
        copy_dir(files, dir, &mut unread).map_err(text)?;
    }
    if unread.is_empty() {
        Ok(())
    } else {
        Err(unread.join(", "))
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn free_memory_of_a_mac_is_read_from_vm_stat() {
        let text = "Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free:                               10.\nPages active:                             99.\nPages inactive:                           20.\nPages speculative:                         2.\n";
        assert_eq!(super::mac_free_bytes(text), Some(32 * 16384));
        assert_eq!(super::mac_free_bytes("vm_stat: nothing"), None);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn this_mac_says_how_much_memory_it_uses() {
        let (used, total) = super::memory_mb().unwrap();
        assert!(used > 0 && used < total, "{used} of {total}");
    }
}
