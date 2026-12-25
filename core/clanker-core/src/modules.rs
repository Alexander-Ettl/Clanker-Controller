//! Optional modules: which exist, which are on, and safe installation of a downloaded archive.
//!
//! The editor extension and the desktop app both use this. A module comes from the catalog that ships with the app,
//! so an archive is only accepted when its SHA-256 is the one in that catalog. The caller downloads the archive, because
//! it knows the proxy settings; everything that decides or writes happens here.
//!
//! `extensions/chat/lib/modules.ts` does the same for platforms without a Rust binary. Both are held to the same cases
//! by `extensions/chat/test/modules.test.ts`.

use std::fs;
use std::io::{self, Read, Write};
use std::path::{Component, Path, PathBuf};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};

const MAX_ARCHIVE: u64 = 64 * 1024 * 1024;
const MAX_UNPACKED: u64 = 256 * 1024 * 1024;
const LOCK_WAIT: Duration = Duration::from_secs(10);
const LOCK_STALE: Duration = Duration::from_secs(120);

/// A refusal the caller can act on: `code` for programs, `message` for people.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ModuleError {
    pub code: &'static str,
    pub message: String,
}

fn fail<T>(code: &'static str, message: impl Into<String>) -> Result<T, ModuleError> {
    Err(ModuleError {
        code,
        message: message.into(),
    })
}

fn io_fail(what: &str, err: &io::Error) -> ModuleError {
    ModuleError {
        code: "io",
        message: format!("{what}: {err}"),
    }
}

/// What the organisation that runs this computer allows.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Policy {
    pub block_all: bool,
    pub blocked: Vec<String>,
    pub no_downloads: bool,
    pub always_ask: bool,
    /// The file exists but could not be read. Then nothing may be installed or run.
    pub error: Option<String>,
}

impl Policy {
    pub fn blocks(&self, id: &str) -> bool {
        self.block_all || self.error.is_some() || self.blocked.iter().any(|b| b == id)
    }

    pub fn parse(text: &str) -> Self {
        let broken = |why: &str| Self {
            error: Some(why.to_owned()),
            ..Self::default()
        };
        let Ok(Value::Object(root)) = serde_json::from_str::<Value>(text) else {
            return broken("The policy file is not a JSON object.");
        };
        let rules = match root.get("modules") {
            None => return Self::default(),
            Some(Value::Object(rules)) => rules,
            Some(_) => return broken("\"modules\" in the policy file must be an object."),
        };
        let mut policy = Self::default();
        for (key, value) in rules {
            match (key.as_str(), value) {
                ("blocked", Value::String(all)) if all == "*" => policy.block_all = true,
                ("blocked", Value::Array(ids)) if ids.iter().all(Value::is_string) => {
                    policy.blocked = ids
                        .iter()
                        .filter_map(|id| id.as_str().map(str::to_owned))
                        .collect();
                }
                ("downloads", Value::Bool(on)) => policy.no_downloads = !on,
                ("alwaysAsk", Value::Bool(on)) => policy.always_ask = *on,
                _ => {
                    return broken(&format!(
                        "\"modules.{key}\" in the policy file is not understood."
                    ))
                }
            }
        }
        policy
    }
}

/// The machine-wide policy file. Only an administrator can write there.
pub fn machine_policy_file() -> PathBuf {
    if cfg!(windows) {
        let base = std::env::var_os("ProgramData").unwrap_or_else(|| "C:\\ProgramData".into());
        PathBuf::from(base).join("Clanker").join("policy.json")
    } else if cfg!(target_os = "macos") {
        PathBuf::from("/Library/Application Support/Clanker/policy.json")
    } else {
        PathBuf::from("/etc/clanker/policy.json")
    }
}

/// Reads the machine policy. `CLANKER_POLICY_FILE` only counts where there is no machine policy, so it cannot loosen one.
pub fn read_policy() -> Policy {
    let mut file = machine_policy_file();
    if fs::symlink_metadata(&file).is_err() {
        match std::env::var_os("CLANKER_POLICY_FILE") {
            Some(own) if !own.is_empty() => file = PathBuf::from(own),
            _ => return Policy::default(),
        }
    }
    match fs::read_to_string(&file) {
        Ok(text) => Policy::parse(&text),
        Err(err) => Policy {
            error: Some(format!("The policy file could not be read: {err}")),
            ..Policy::default()
        },
    }
}

/// `~/.clanker/modules`, or below `CLANKER_HOME`.
pub fn default_root() -> PathBuf {
    let home = std::env::var_os("CLANKER_HOME")
        .filter(|h| !h.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            let user = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
            PathBuf::from(std::env::var_os(user).unwrap_or_default()).join(".clanker")
        });
    home.join("modules")
}

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 40
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        && !id.starts_with('-')
}

fn text<'a>(value: &'a Value, key: &str) -> &'a str {
    value.get(key).and_then(Value::as_str).unwrap_or("")
}

/// The modules folder, the catalog of this app version and the policy, read once.
#[derive(Debug)]
pub struct Modules {
    root: PathBuf,
    catalog: Vec<Value>,
    policy: Policy,
}

impl Modules {
    pub fn open(root: PathBuf, catalog_file: &Path, policy: Policy) -> Result<Self, ModuleError> {
        let raw = fs::read_to_string(catalog_file)
            .map_err(|err| io_fail("The module catalog could not be read", &err))?;
        let parsed: Value = serde_json::from_str(&raw).unwrap_or(Value::Null);
        let Some(entries) = parsed.get("modules").and_then(Value::as_array) else {
            return fail("catalog", "The module catalog is damaged.");
        };
        let catalog = entries
            .iter()
            .filter(|e| valid_id(text(e, "id")))
            .cloned()
            .collect();
        Ok(Self {
            root,
            catalog,
            policy,
        })
    }

    fn state_file(&self) -> PathBuf {
        self.root.join("state.json")
    }

    /// Installed modules by id. A missing or damaged file means nothing is installed.
    fn state(&self) -> Map<String, Value> {
        fs::read_to_string(self.state_file())
            .ok()
            .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
            .and_then(|v| v.get("modules").and_then(Value::as_object).cloned())
            .unwrap_or_default()
    }

    fn save(&self, modules: Map<String, Value>) -> Result<(), ModuleError> {
        let body = format!("{}\n", json!({ "schema": 1, "modules": modules }));
        let tmp = self.root.join(format!("state.{}.tmp", unique()));
        fs::write(&tmp, body)
            .and_then(|()| fs::rename(&tmp, self.state_file()))
            .map_err(|err| {
                let _ = fs::remove_file(&tmp);
                io_fail("The module list could not be saved", &err)
            })
    }

    fn entry(&self, id: &str) -> Result<&Value, ModuleError> {
        match self.catalog.iter().find(|e| text(e, "id") == id) {
            Some(entry) => Ok(entry),
            None => fail("unknown", format!("There is no module \"{id}\".")),
        }
    }

    /// Folder of an installed module, if the recorded path stays inside the modules folder and still exists.
    fn installed_dir(&self, record: Option<&Value>) -> Option<PathBuf> {
        let rel = Path::new(record?.get("dir")?.as_str()?);
        let inside = rel.components().count() == 2
            && rel.components().all(|c| matches!(c, Component::Normal(_)));
        let dir = self.root.join(rel);
        (inside && dir.join("plugin.json").is_file()).then_some(dir)
    }

    fn describe(&self, entry: &Value, state: &Map<String, Value>) -> Value {
        let id = text(entry, "id");
        let record = state.get(id);
        let dir = self.installed_dir(record);
        let on = record.and_then(|r| r.get("enabled")) == Some(&Value::Bool(true));
        let status = if self.policy.blocks(id) {
            "blocked"
        } else if dir.is_none() {
            "available"
        } else if on {
            "on"
        } else {
            "off"
        };
        let mut out = entry.clone();
        out["status"] = json!(status);
        if let (Some(dir), Some(record)) = (dir, record) {
            out["dir"] = json!(dir.to_string_lossy());
            out["installedVersion"] = json!(text(record, "version"));
            out["update"] = json!(text(record, "sha256") != text(entry, "sha256"));
        }
        out
    }

    pub fn list(&self) -> Vec<Value> {
        let state = self.state();
        self.catalog
            .iter()
            .map(|entry| self.describe(entry, &state))
            .collect()
    }

    fn allowed(&self, id: &str) -> Result<&Value, ModuleError> {
        let entry = self.entry(id)?;
        if self.policy.blocks(id) {
            return fail(
                "blocked",
                format!("Your organisation has blocked \"{id}\" on this computer."),
            );
        }
        Ok(entry)
    }

    /// Checks the archive against the catalog, unpacks it beside the others and switches it on.
    pub fn install(&self, id: &str, archive: &Path) -> Result<Value, ModuleError> {
        let entry = self.allowed(id)?;
        let packed = read_limited(archive)?;
        let hash = hex(&Sha256::digest(&packed));
        if hash != text(entry, "sha256") {
            return fail(
                "hash",
                "This file is not the module this version of Clanker expects. Nothing was installed.",
            );
        }
        let version = text(entry, "version");
        if version.is_empty()
            || !version
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b".-+".contains(&b))
        {
            return fail("catalog", "The module catalog is damaged.");
        }
        let files = unpack(&packed)?;

        fs::create_dir_all(&self.root)
            .map_err(|err| io_fail("The modules folder could not be created", &err))?;
        let _lock = Lock::take(&self.root)?;
        let staging = self.root.join(format!(".staging-{}", unique()));
        let placed = write_files(&staging, &files)
            .and_then(|()| check_manifest(&staging, id, version))
            .and_then(|()| {
                let rel = format!("{id}/{version}-{}", &hash[..8]);
                let dir = self.root.join(&rel);
                // The same version may lie there half-deleted or changed by hand: replace it.
                let old = self.root.join(format!(".old-{}", unique()));
                let had_old = dir.exists();
                if had_old {
                    fs::rename(&dir, &old)
                        .map_err(|err| io_fail("The module is in use. Try again", &err))?;
                }
                let moved = fs::create_dir_all(self.root.join(id))
                    .and_then(|()| fs::rename(&staging, &dir))
                    .map_err(|err| io_fail("The module could not be put in place", &err));
                if had_old {
                    if moved.is_err() {
                        let _ = fs::rename(&old, &dir);
                    } else {
                        let _ = fs::remove_dir_all(&old);
                    }
                }
                moved.map(|()| rel)
            });
        let rel = match placed {
            Ok(rel) => rel,
            Err(err) => {
                let _ = fs::remove_dir_all(&staging);
                return Err(err);
            }
        };
        let mut state = self.state();
        state.insert(
            id.to_owned(),
            json!({ "enabled": true, "version": version, "sha256": hash, "dir": rel }),
        );
        self.save(state.clone())?;
        self.prune(id, Some(&rel));
        Ok(self.describe(entry, &state))
    }

    pub fn set_enabled(&self, id: &str, enabled: bool) -> Result<Value, ModuleError> {
        let entry = if enabled {
            self.allowed(id)?
        } else {
            self.entry(id)?
        };
        let missing = || fail("missing", format!("\"{id}\" is not installed."));
        if !self.root.is_dir() {
            return missing();
        }
        let _lock = Lock::take(&self.root)?;
        let mut state = self.state();
        if self.installed_dir(state.get(id)).is_none() {
            return missing();
        }
        if let Some(record) = state.get_mut(id) {
            record["enabled"] = json!(enabled);
        }
        self.save(state.clone())?;
        Ok(self.describe(entry, &state))
    }

    /// Removing is always allowed, also for a blocked module, and does nothing when it is not installed.
    pub fn remove(&self, id: &str) -> Result<Value, ModuleError> {
        let entry = self.entry(id)?;
        if self.root.is_dir() {
            let _lock = Lock::take(&self.root)?;
            let mut state = self.state();
            if state.remove(id).is_some() {
                self.save(state)?;
            }
            self.prune(id, None);
        }
        Ok(self.describe(entry, &self.state()))
    }

    /// Deletes other versions of a module. One that is still running may stay until next time.
    fn prune(&self, id: &str, keep: Option<&str>) {
        let home = self.root.join(id);
        for item in fs::read_dir(&home).into_iter().flatten().flatten() {
            let rel = format!("{id}/{}", item.file_name().to_string_lossy());
            if keep != Some(rel.as_str()) {
                let _ = fs::remove_dir_all(item.path());
            }
        }
        if keep.is_none() {
            let _ = fs::remove_dir(&home);
        }
    }
}

fn unique() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_nanos());
    format!("{}-{nanos:x}", std::process::id())
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn read_limited(archive: &Path) -> Result<Vec<u8>, ModuleError> {
    let mut packed = Vec::new();
    fs::File::open(archive)
        .and_then(|f| f.take(MAX_ARCHIVE + 1).read_to_end(&mut packed))
        .map_err(|err| io_fail("The module file could not be read", &err))?;
    if packed.len() as u64 > MAX_ARCHIVE {
        return fail("archive", "The module file is too large.");
    }
    Ok(packed)
}

/// Reads a `.tgz` that holds plain files and folders only. Links, long-name records and paths that lead out are refused.
fn unpack(packed: &[u8]) -> Result<Vec<(PathBuf, Vec<u8>)>, ModuleError> {
    const DAMAGED: &str = "The module file is damaged.";
    let mut tar = Vec::new();
    if flate2::read::GzDecoder::new(packed)
        .take(MAX_UNPACKED + 1)
        .read_to_end(&mut tar)
        .is_err()
        || tar.len() as u64 > MAX_UNPACKED
    {
        return fail("archive", DAMAGED);
    }
    let field = |header: &[u8], from: usize, len: usize| {
        let raw = &header[from..from + len];
        let end = raw.iter().position(|b| *b == 0).unwrap_or(len);
        String::from_utf8_lossy(&raw[..end]).trim().to_owned()
    };
    let mut files = Vec::new();
    let mut at = 0;
    while let Some(header) = tar.get(at..at + 512) {
        if header.iter().all(|b| *b == 0) {
            break;
        }
        let Ok(size) = usize::from_str_radix(&field(header, 124, 12), 8) else {
            return fail("archive", DAMAGED);
        };
        let (name, prefix) = (field(header, 0, 100), field(header, 345, 155));
        let name = if prefix.is_empty() {
            name
        } else {
            format!("{prefix}/{name}")
        };
        let path = PathBuf::from(name.trim_end_matches('/'));
        let safe = !name.is_empty()
            && !name.contains(['\\', ':'])
            && path.components().all(|c| matches!(c, Component::Normal(_)));
        let body = at + 512;
        match header[156] {
            b'0' | 0 if safe => match tar.get(body..body.saturating_add(size)) {
                Some(data) => files.push((path, data.to_vec())),
                None => return fail("archive", DAMAGED),
            },
            b'5' if safe => {}
            _ => {
                return fail(
                    "archive",
                    format!("The module file holds an entry that is not allowed: {name}"),
                )
            }
        }
        at = body + size.div_ceil(512) * 512;
    }
    Ok(files)
}

fn write_files(dir: &Path, files: &[(PathBuf, Vec<u8>)]) -> Result<(), ModuleError> {
    let write = || -> io::Result<()> {
        for (rel, data) in files {
            let file = dir.join(rel);
            if let Some(parent) = file.parent() {
                fs::create_dir_all(parent)?;
            }
            fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&file)?
                .write_all(data)?;
        }
        Ok(())
    };
    write().map_err(|err| io_fail("The module could not be unpacked", &err))
}

/// The archive must be what the catalog says it is, with the program it promises.
fn check_manifest(dir: &Path, id: &str, version: &str) -> Result<(), ModuleError> {
    let manifest: Value = fs::read_to_string(dir.join("plugin.json"))
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or(Value::Null);
    let own = manifest.get("clanker").unwrap_or(&Value::Null);
    if text(own, "id") != id || text(&manifest, "version") != version {
        return fail("archive", "The module file does not match the catalog.");
    }
    if !dir.join("main.js").is_file() {
        return fail("archive", "The module file has no program in it.");
    }
    Ok(())
}

/// One change at a time, across windows and apps. A lock left by a crash is taken over.
struct Lock(PathBuf);

impl Lock {
    fn take(root: &Path) -> Result<Self, ModuleError> {
        let file = root.join(".lock");
        let start = Instant::now();
        loop {
            match fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&file)
            {
                Ok(_) => return Ok(Self(file)),
                Err(err) if err.kind() == io::ErrorKind::AlreadyExists => {}
                // Windows answers like this while the last holder's file is being deleted.
                Err(err)
                    if cfg!(windows)
                        && err.kind() == io::ErrorKind::PermissionDenied
                        && start.elapsed() < LOCK_WAIT => {}
                Err(err) => return Err(io_fail("The modules folder is not writable", &err)),
            }
            let stale = fs::metadata(&file)
                .and_then(|m| m.modified())
                .ok()
                .and_then(|t| t.elapsed().ok())
                .is_some_and(|age| age > LOCK_STALE);
            if stale {
                let _ = fs::remove_file(&file);
            } else if start.elapsed() > LOCK_WAIT {
                return fail(
                    "busy",
                    "Another window is changing modules. Try again in a moment.",
                );
            } else {
                std::thread::sleep(Duration::from_millis(50));
            }
        }
    }
}

impl Drop for Lock {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

pub const USAGE: &str = "usage: modules list|install|enable|disable|remove [<id>] --catalog <file> [--archive <file>] [--root <dir>]";

/// `clanker-core modules ...` (also `clankerd core modules ...`): one JSON line, exit code 0 or 1.
pub fn run_cli(args: &[String]) -> i32 {
    let mut positional = Vec::new();
    let (mut catalog, mut archive, mut root) = (None, None, None);
    let mut rest = args.iter();
    while let Some(arg) = rest.next() {
        let slot = match arg.as_str() {
            "--catalog" => &mut catalog,
            "--archive" => &mut archive,
            "--root" => &mut root,
            _ => {
                positional.push(arg.as_str());
                continue;
            }
        };
        *slot = rest.next().map(PathBuf::from);
    }
    let result = (|| {
        let (Some(command), Some(catalog)) = (positional.first(), catalog) else {
            return fail("usage", USAGE);
        };
        let modules = Modules::open(root.unwrap_or_else(default_root), &catalog, read_policy())?;
        if *command == "list" {
            let policy = &modules.policy;
            return Ok(json!({
                "ok": true,
                "modules": modules.list(),
                "policy": { "downloads": !policy.no_downloads, "alwaysAsk": policy.always_ask, "error": policy.error },
            }));
        }
        let Some(id) = positional.get(1) else {
            return fail("usage", USAGE);
        };
        let module = match (*command, archive) {
            ("install", Some(archive)) => modules.install(id, &archive),
            ("enable", _) => modules.set_enabled(id, true),
            ("disable", _) => modules.set_enabled(id, false),
            ("remove", _) => modules.remove(id),
            _ => fail("usage", USAGE),
        }?;
        Ok(json!({ "ok": true, "module": module }))
    })();
    match result {
        Ok(answer) => {
            println!("{answer}");
            0
        }
        Err(err) => {
            println!(
                "{}",
                json!({ "ok": false, "code": err.code, "error": err.message })
            );
            1
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Dir(PathBuf);
    impl Dir {
        fn new() -> Self {
            let dir = std::env::temp_dir().join(format!("clanker-modules-{}", unique()));
            fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }
    }
    impl Drop for Dir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn tgz(entries: &[(&str, u8, &str)]) -> Vec<u8> {
        let mut tar = Vec::new();
        for (name, kind, body) in entries {
            let mut header = [0u8; 512];
            header[..name.len()].copy_from_slice(name.as_bytes());
            header[124..135].copy_from_slice(format!("{:011o}", body.len()).as_bytes());
            header[156] = *kind;
            tar.extend_from_slice(&header);
            tar.extend_from_slice(body.as_bytes());
            tar.resize(tar.len().div_ceil(512) * 512, 0);
        }
        tar.resize(tar.len() + 1024, 0);
        let mut gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
        gz.write_all(&tar).unwrap();
        gz.finish().unwrap()
    }

    fn manifest(version: &str) -> String {
        json!({ "name": "x", "version": version, "clanker": { "id": "simulation" } }).to_string()
    }

    fn setup(dir: &Path, version: &str, packed: &[u8], policy: Policy) -> (Modules, PathBuf) {
        let (archive, catalog) = (dir.join("m.tgz"), dir.join("catalog.json"));
        fs::write(&archive, packed).unwrap();
        let sha = hex(&Sha256::digest(packed));
        fs::write(
            &catalog,
            json!({ "modules": [{ "id": "simulation", "version": version, "sha256": sha }] })
                .to_string(),
        )
        .unwrap();
        (
            Modules::open(dir.join("modules"), &catalog, policy).unwrap(),
            archive,
        )
    }

    fn status(m: &Modules) -> String {
        text(&m.list()[0], "status").to_owned()
    }

    #[test]
    fn a_module_is_installed_switched_off_updated_and_removed() {
        let dir = Dir::new();
        let v1 = tgz(&[
            ("plugin.json", b'0', &manifest("1.0.0")),
            ("main.js", b'0', "1"),
        ]);
        let (m, archive) = setup(&dir.0, "1.0.0", &v1, Policy::default());
        assert_eq!(status(&m), "available");
        assert_eq!(
            m.set_enabled("simulation", true).unwrap_err().code,
            "missing"
        );
        let got = m.install("simulation", &archive).unwrap();
        assert_eq!(text(&got, "status"), "on");
        let first = PathBuf::from(text(&got, "dir"));
        assert_eq!(fs::read_to_string(first.join("main.js")).unwrap(), "1");
        m.set_enabled("simulation", false).unwrap();
        assert_eq!(status(&m), "off");

        let v2 = tgz(&[
            ("plugin.json", b'0', &manifest("1.1.0")),
            ("main.js", b'0', "2"),
        ]);
        let (m, archive) = setup(&dir.0, "1.1.0", &v2, Policy::default());
        assert_eq!(m.list()[0]["update"], json!(true));
        m.install("simulation", &archive).unwrap();
        assert_eq!(m.list()[0]["update"], json!(false));
        assert!(!first.exists(), "the old version is gone");

        m.remove("simulation").unwrap();
        assert_eq!(status(&m), "available");
        assert!(!dir.0.join("modules/simulation").exists());
        assert!(!dir.0.join("modules/.lock").exists());
    }

    #[test]
    fn a_wrong_or_dangerous_archive_changes_nothing() {
        let dir = Dir::new();
        let good = manifest("1.0.0");
        let (m, archive) = setup(&dir.0, "1.0.0", b"expected", Policy::default());
        fs::write(&archive, b"something else").unwrap();
        assert_eq!(m.install("simulation", &archive).unwrap_err().code, "hash");

        let cases: &[&[(&str, u8, &str)]] = &[
            &[
                ("plugin.json", b'0', &good),
                ("main.js", b'0', ""),
                ("../evil", b'0', "x"),
            ],
            &[
                ("plugin.json", b'0', &good),
                ("main.js", b'0', ""),
                ("/etc/evil", b'0', "x"),
            ],
            &[
                ("plugin.json", b'0', &good),
                ("main.js", b'0', ""),
                ("a\\..\\evil", b'0', "x"),
            ],
            &[
                ("plugin.json", b'0', &good),
                ("main.js", b'0', ""),
                ("link", b'2', ""),
            ],
            &[("plugin.json", b'0', &good)],
            &[
                ("plugin.json", b'0', &manifest("9.9.9")),
                ("main.js", b'0', ""),
            ],
        ];
        for case in cases {
            let (m, archive) = setup(&dir.0, "1.0.0", &tgz(case), Policy::default());
            assert_eq!(
                m.install("simulation", &archive).unwrap_err().code,
                "archive"
            );
            assert_eq!(status(&m), "available");
        }
        let left: Vec<_> = fs::read_dir(dir.0.join("modules"))
            .into_iter()
            .flatten()
            .flatten()
            .collect();
        assert!(left.is_empty(), "no staging folder stays behind: {left:?}");
    }

    #[test]
    fn a_blocked_module_cannot_be_installed_or_switched_on_but_can_be_removed() {
        let dir = Dir::new();
        let packed = tgz(&[
            ("plugin.json", b'0', &manifest("1.0.0")),
            ("main.js", b'0', ""),
        ]);
        let (m, archive) = setup(&dir.0, "1.0.0", &packed, Policy::default());
        m.install("simulation", &archive).unwrap();
        let policy = Policy::parse(r#"{"modules":{"blocked":["simulation"]}}"#);
        let (m, archive) = setup(&dir.0, "1.0.0", &packed, policy);
        assert_eq!(status(&m), "blocked");
        assert_eq!(
            m.install("simulation", &archive).unwrap_err().code,
            "blocked"
        );
        assert_eq!(
            m.set_enabled("simulation", true).unwrap_err().code,
            "blocked"
        );
        m.remove("simulation").unwrap();
        assert!(!dir.0.join("modules/simulation").exists());
    }

    #[test]
    fn a_policy_that_cannot_be_understood_blocks_everything() {
        for text in [
            "",
            "[]",
            r#"{"modules":[]}"#,
            r#"{"modules":{"blocked":"simulation"}}"#,
            r#"{"modules":{"blockd":[]}}"#,
        ] {
            assert!(Policy::parse(text).blocks("simulation"), "{text}");
        }
        assert!(!Policy::parse("{}").blocks("simulation"));
        assert!(Policy::parse(r#"{"modules":{"blocked":"*"}}"#).blocks("anything"));
        let quiet = Policy::parse(r#"{"modules":{"downloads":false,"alwaysAsk":true}}"#);
        assert!(quiet.no_downloads && quiet.always_ask && !quiet.blocks("simulation"));
    }

    #[test]
    fn a_state_file_cannot_point_outside_the_modules_folder() {
        let dir = Dir::new();
        let (m, _) = setup(&dir.0, "1.0.0", b"x", Policy::default());
        let outside = dir.0.join("outside");
        fs::create_dir_all(&outside).unwrap();
        fs::write(outside.join("plugin.json"), "{}").unwrap();
        fs::create_dir_all(dir.0.join("modules")).unwrap();
        for rel in ["../outside", outside.to_str().unwrap()] {
            fs::write(
                dir.0.join("modules/state.json"),
                json!({ "modules": { "simulation": { "enabled": true, "dir": rel } } }).to_string(),
            )
            .unwrap();
            assert_eq!(status(&m), "available");
        }
    }
}
