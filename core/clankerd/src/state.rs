//! Shared per-user daemon discovery state file (`clankerd --shared`).
//!
//! Persists `{ endpoint, token, pid, protocolVersion, startedAt }` atomically
//! with `0600` permissions on Unix so multiple local hosts (e.g. VS Code +
//! GPUI desktop app) can discover and authenticate against one shared daemon.

use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

static TMP_SEQ: AtomicU64 = AtomicU64::new(0);

/// Computes the lowercase hex SHA-256 digest of a file by streaming 64 KiB chunks.
pub fn compute_file_sha256(path: &Path) -> io::Result<String> {
    let mut file = File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(digest.len() * 2);
    for byte in digest {
        use std::fmt::Write as _;
        let _ = write!(&mut hex, "{byte:02x}");
    }
    Ok(hex)
}

/// Computes the SHA-256 hex digest of the running `clankerd` executable, cached by path, size, and mtime.
pub fn compute_current_exe_sha256() -> Option<String> {
    use std::sync::{Mutex, PoisonError};
    #[allow(clippy::type_complexity)]
    static CACHE: Mutex<Option<(PathBuf, u64, Option<SystemTime>, String)>> = Mutex::new(None);
    let exe = std::env::current_exe().ok()?;
    let meta = fs::metadata(&exe).ok()?;
    let len = meta.len();
    let mtime = meta.modified().ok();
    {
        let guard = CACHE.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some((cached_path, cached_len, cached_mtime, digest)) = guard.as_ref() {
            if cached_path == &exe && *cached_len == len && *cached_mtime == mtime {
                return Some(digest.clone());
            }
        }
    }
    let digest = compute_file_sha256(&exe).ok()?;
    let mut guard = CACHE.lock().unwrap_or_else(PoisonError::into_inner);
    *guard = Some((exe, len, mtime, digest.clone()));
    Some(digest)
}

/// JSON payload persisted to the per-user shared daemon state file.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedDaemonState {
    pub endpoint: String,
    pub token: String,
    pub pid: u32,
    pub protocol_version: u32,
    pub started_at: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub binary_sha256: Option<String>,
    #[serde(default)]
    pub draining: bool,
}

impl std::fmt::Debug for SharedDaemonState {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SharedDaemonState")
            .field("endpoint", &self.endpoint)
            .field("token", &"<redacted>")
            .field("pid", &self.pid)
            .field("protocol_version", &self.protocol_version)
            .field("started_at", &self.started_at)
            .field("version", &self.version)
            .field("binary_sha256", &self.binary_sha256)
            .field("draining", &self.draining)
            .finish()
    }
}

/// Returns the current Unix timestamp in milliseconds.
pub fn now_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Default per-user state file path for `clankerd --shared`.
///
/// - Unix: `$XDG_RUNTIME_DIR/clankerd/session.json`, else
///   `$HOME/.clanker/clankerd-shared.json`, else `$TMPDIR/clankerd-shared.json`.
/// - Windows: `%LOCALAPPDATA%\clanker\clankerd-shared.json`, else
///   `%USERPROFILE%\.clanker\clankerd-shared.json`, else `%TEMP%\clankerd-shared.json`.
pub fn default_shared_state_path() -> PathBuf {
    #[cfg(unix)]
    {
        if let Some(runtime_dir) = non_empty_env("XDG_RUNTIME_DIR") {
            return PathBuf::from(runtime_dir)
                .join("clankerd")
                .join("session.json");
        }
        if let Some(home) = non_empty_env("HOME") {
            return PathBuf::from(home)
                .join(".clanker")
                .join("clankerd-shared.json");
        }
        std::env::temp_dir().join("clankerd-shared.json")
    }
    #[cfg(windows)]
    {
        if let Some(local_app_data) = non_empty_env("LOCALAPPDATA") {
            return PathBuf::from(local_app_data)
                .join("clanker")
                .join("clankerd-shared.json");
        }
        if let Some(profile) = non_empty_env("USERPROFILE") {
            return PathBuf::from(profile)
                .join(".clanker")
                .join("clankerd-shared.json");
        }
        std::env::temp_dir().join("clankerd-shared.json")
    }
}

fn non_empty_env(name: &str) -> Option<String> {
    std::env::var(name)
        .ok()
        .map(|v| v.trim().to_owned())
        .filter(|v| !v.is_empty())
}

/// Removes the shared state file when dropped, provided it still belongs to
/// this daemon instance.
pub struct StateFileGuard {
    path: PathBuf,
    pid: u32,
    endpoint: String,
    #[cfg(unix)]
    identity: Option<(u64, u64)>,
    removed: bool,
}

impl StateFileGuard {
    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Removes the state file now if it still belongs to this daemon instance.
    /// Returns `true` if this call actually unlinked the state file.
    pub fn remove_now(&mut self) -> bool {
        if self.removed {
            return false;
        }
        self.removed = true;

        #[cfg(unix)]
        if let Some(expected) = self.identity {
            use std::os::unix::fs::MetadataExt;
            return match fs::symlink_metadata(&self.path) {
                Ok(meta) if (meta.dev(), meta.ino()) == expected => {
                    fs::remove_file(&self.path).is_ok()
                }
                _ => false,
            };
        }

        if let Ok(raw) = fs::read_to_string(&self.path) {
            if let Ok(state) = serde_json::from_str::<SharedDaemonState>(&raw) {
                if state.pid == self.pid && state.endpoint == self.endpoint {
                    return fs::remove_file(&self.path).is_ok();
                }
            }
        }
        false
    }
}

impl Drop for StateFileGuard {
    fn drop(&mut self) {
        self.remove_now();
    }
}

/// Atomically writes `state` to `path` (creating parent directories as needed,
/// and enforcing `0600` permissions on Unix).
pub fn write_atomic(path: &Path, state: &SharedDaemonState) -> io::Result<StateFileGuard> {
    if let Some(parent) = path.parent().filter(|p| !p.as_os_str().is_empty()) {
        #[cfg(unix)]
        let existed = parent.exists();
        fs::create_dir_all(parent)?;
        #[cfg(unix)]
        if !existed {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(parent, fs::Permissions::from_mode(0o700));
        }
    }

    let payload = serde_json::to_vec_pretty(state)
        .map_err(|err| io::Error::new(io::ErrorKind::InvalidData, err))?;

    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("clankerd-shared.json");
    let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp_name = format!(".{file_name}.tmp.{}.{seq}", std::process::id());
    let tmp_path = path.with_file_name(tmp_name);

    let write_result = (|| -> io::Result<()> {
        let mut opts = OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        let mut file = opts.open(&tmp_path)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            file.set_permissions(fs::Permissions::from_mode(0o600))?;
        }
        file.write_all(&payload)?;
        file.write_all(b"\n")?;
        file.sync_all()?;
        drop(file);
        fs::rename(&tmp_path, path)?;
        Ok(())
    })();

    if let Err(err) = write_result {
        let _ = fs::remove_file(&tmp_path);
        return Err(err);
    }

    #[cfg(unix)]
    let identity = {
        use std::os::unix::fs::MetadataExt;
        fs::symlink_metadata(path).ok().map(|m| (m.dev(), m.ino()))
    };

    Ok(StateFileGuard {
        path: path.to_path_buf(),
        pid: state.pid,
        endpoint: state.endpoint.clone(),
        #[cfg(unix)]
        identity,
        removed: false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_state_path(name: &str) -> (PathBuf, PathBuf) {
        let dir = std::env::temp_dir().join(format!(
            "clankerd-state-unit-{}-{}-{}",
            name,
            std::process::id(),
            TMP_SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        let path = dir.join("nested").join("session.json");
        (dir, path)
    }

    fn sample_state(pid: u32, endpoint: &str) -> SharedDaemonState {
        SharedDaemonState {
            endpoint: endpoint.to_owned(),
            token: "a".repeat(64),
            pid,
            protocol_version: 1,
            started_at: 1_700_000_000_000,
            version: Some("0.5.7".to_owned()),
            binary_sha256: Some("b".repeat(64)),
            draining: false,
        }
    }

    #[test]
    fn atomic_write_persists_json_redacts_debug_and_cleans_up_on_drop() {
        let (dir, path) = temp_state_path("roundtrip");
        let state = sample_state(1234, "/tmp/test.sock");
        assert!(!format!("{state:?}").contains(&state.token));

        {
            let guard = write_atomic(&path, &state).unwrap();
            assert_eq!(guard.path(), path.as_path());
            let raw = fs::read_to_string(&path).unwrap();
            let parsed: SharedDaemonState = serde_json::from_str(&raw).unwrap();
            assert_eq!(parsed, state);

            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let mode = fs::metadata(&path).unwrap().permissions().mode() & 0o777;
                assert_eq!(mode, 0o600);
            }
        }

        assert!(!path.exists(), "guard drop should remove state file");
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn guard_does_not_remove_replacement_state_file() {
        let (dir, path) = temp_state_path("replace");
        let first = sample_state(1111, "/tmp/first.sock");
        let second = sample_state(2222, "/tmp/second.sock");

        let guard1 = write_atomic(&path, &first).unwrap();
        let guard2 = write_atomic(&path, &second).unwrap();
        drop(guard1);

        assert!(path.exists(), "old guard must not delete newer state file");
        let parsed: SharedDaemonState =
            serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(parsed, second);

        drop(guard2);
        assert!(!path.exists(), "owner guard should clean up state file");
        let _ = fs::remove_dir_all(dir);
    }
}
