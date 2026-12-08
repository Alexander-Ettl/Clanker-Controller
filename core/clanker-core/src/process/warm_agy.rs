//! Warm `agy` process reuse cache with key matching, idle TTL reaping, and `oom-guard` PID reporting.
//!
//! Direct port of `canReuseWarmAgy`, `armWarmAgyIdle`, `releaseIdleWarm`, and `activeChildPids`
//! from `ai-chat-panel/lib/stream-engine.js`.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use clanker_protocol::PermissionMode;
use clanker_stream::gemini::{dir_dedup_key, resolve_lexical};

use super::kill::{ManagedChild, DEFAULT_SIGKILL_DELAY};

/// Default idle TTL for warm `agy` processes (3 minutes, matching `AGY_IDLE_MS`).
pub const DEFAULT_AGY_IDLE_MS: u64 = 3 * 60 * 1000;

fn normalize_dir(path: &Path) -> PathBuf {
    let base = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    resolve_lexical(&base, path)
}

fn normalize_dir_set<'a>(dirs: impl IntoIterator<Item = &'a str>) -> BTreeSet<String> {
    let base = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    dirs.into_iter()
        .map(str::trim)
        .filter(|d| !d.is_empty())
        .map(|d| dir_dedup_key(&resolve_lexical(&base, Path::new(d))))
        .collect()
}

/// Configuration key describing a running warm `agy` stream-json process.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WarmAgyConfig {
    pub account: String,
    pub api_key_id: Option<String>,
    pub model: String,
    pub effort: Option<String>,
    pub permission_mode: PermissionMode,
    pub cwd: PathBuf,
    pub conversation_id: Option<String>,
    pub add_dirs: BTreeSet<String>,
}

/// Parameters of an upcoming Gemini turn checked against an idle `WarmAgyConfig`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WarmAgyRequest {
    pub keep_agy_warm: bool,
    pub compact: bool,
    pub auto_compact: bool,
    pub account: String,
    pub api_key_id: Option<String>,
    pub model: String,
    pub effort: Option<String>,
    pub permission_mode: PermissionMode,
    pub cwd: PathBuf,
    pub resume: Option<String>,
    pub add_dirs: Vec<String>,
}

impl WarmAgyConfig {
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        account: impl Into<String>,
        api_key_id: Option<String>,
        model: impl Into<String>,
        effort: Option<String>,
        permission_mode: PermissionMode,
        cwd: impl AsRef<Path>,
        conversation_id: Option<String>,
        add_dirs: &[String],
    ) -> Self {
        Self {
            account: account.into(),
            api_key_id,
            model: model.into(),
            effort,
            permission_mode,
            cwd: normalize_dir(cwd.as_ref()),
            conversation_id,
            add_dirs: normalize_dir_set(add_dirs.iter().map(String::as_str)),
        }
    }

    /// True when this warm `agy` process matches the requested turn's account, model, effort,
    /// permission mode, cwd, conversation id, and covers every required `--add-dir`.
    pub fn can_reuse(&self, req: &WarmAgyRequest) -> bool {
        if !req.keep_agy_warm || req.compact || req.auto_compact {
            return false;
        }
        if self.account != req.account || self.api_key_id != req.api_key_id {
            return false;
        }
        if self.model != req.model
            || self.effort != req.effort
            || self.permission_mode != req.permission_mode
        {
            return false;
        }
        if self.cwd != normalize_dir(&req.cwd) {
            return false;
        }
        if let Some(resume) = req.resume.as_deref().filter(|s| !s.is_empty()) {
            if self.conversation_id.as_deref() != Some(resume) {
                return false;
            }
        }
        let needed = normalize_dir_set(req.add_dirs.iter().map(String::as_str));
        needed.is_subset(&self.add_dirs)
    }
}

/// One warm `agy` child process held between turns.
#[derive(Debug)]
pub struct WarmAgyEntry {
    pub config: WarmAgyConfig,
    pub child: ManagedChild,
    pub turn_completed: bool,
    pub last_warm_at: Instant,
    pub idle_ttl: Duration,
}

impl WarmAgyEntry {
    pub fn new(config: WarmAgyConfig, child: ManagedChild, idle_ttl: Duration) -> Self {
        Self {
            config,
            child,
            turn_completed: true,
            last_warm_at: Instant::now(),
            idle_ttl,
        }
    }

    pub fn is_expired(&self, now: Instant) -> bool {
        self.turn_completed
            && !self.idle_ttl.is_zero()
            && now.saturating_duration_since(self.last_warm_at) >= self.idle_ttl
    }
}

/// Per-chat cache of warm `agy` processes with idle TTL eviction and PID tracking.
#[derive(Debug, Default)]
pub struct WarmAgyCache {
    entries: BTreeMap<String, WarmAgyEntry>,
}

impl WarmAgyCache {
    pub fn new() -> Self {
        Self {
            entries: BTreeMap::new(),
        }
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    /// Parks a warm `agy` entry for `chat_id`, closing any previously parked process for that chat.
    pub fn insert(&mut self, chat_id: impl Into<String>, entry: WarmAgyEntry) {
        let key = chat_id.into();
        if let Some(mut prev) = self.entries.insert(key, entry) {
            prev.child.kill_tree(DEFAULT_SIGKILL_DELAY);
        }
    }

    /// Takes an idle warm `agy` process for `chat_id` if it is alive and matches `req`.
    pub fn take_reusable(&mut self, chat_id: &str, req: &WarmAgyRequest) -> Option<WarmAgyEntry> {
        let mut entry = self.entries.remove(chat_id)?;
        if !entry.turn_completed || !entry.child.is_running() {
            entry.child.kill_tree(Duration::from_millis(200));
            return None;
        }
        if entry.config.can_reuse(req) {
            entry.turn_completed = false;
            Some(entry)
        } else {
            // Incompatible config: keep or retire? Caller is about to spawn a new process for this chat,
            // so close the stale warm process cleanly rather than leaving it orphaned.
            entry.child.kill_tree(Duration::from_millis(500));
            None
        }
    }

    /// Marks an entry idle with an updated TTL and timestamp.
    pub fn arm_idle(&mut self, chat_id: &str, idle_ttl: Duration, now: Instant) {
        if let Some(entry) = self.entries.get_mut(chat_id) {
            entry.turn_completed = true;
            entry.last_warm_at = now;
            entry.idle_ttl = idle_ttl;
        }
    }

    /// True if `chat_id` (or any chat when `None`) has an idle warm `agy` process.
    pub fn has_idle_warm(&mut self, chat_id: Option<&str>) -> bool {
        match chat_id {
            Some(id) => self
                .entries
                .get_mut(id)
                .is_some_and(|e| e.turn_completed && e.child.is_running()),
            None => self
                .entries
                .values_mut()
                .any(|e| e.turn_completed && e.child.is_running()),
        }
    }

    /// Closes all idle warm processes whose TTL has elapsed at `now`. Returns the count reaped.
    pub fn reap_expired(&mut self, now: Instant) -> usize {
        let expired_keys: Vec<String> = self
            .entries
            .iter()
            .filter(|(_, e)| e.is_expired(now))
            .map(|(k, _)| k.clone())
            .collect();
        let count = expired_keys.len();
        for key in expired_keys {
            if let Some(mut entry) = self.entries.remove(&key) {
                entry.child.close_stdin();
                entry.child.kill_tree(Duration::from_millis(500));
            }
        }
        count
    }

    /// Releases idle warm processes (used by `release_idle_warm` RPC / `oom-guard`).
    /// Returns `(closed_any, released_count)`.
    pub fn release_idle_warm(&mut self, chat_id: Option<&str>) -> (bool, usize) {
        let targets: Vec<String> = match chat_id {
            Some(id) => self
                .entries
                .get(id)
                .filter(|e| e.turn_completed)
                .map(|_| vec![id.to_owned()])
                .unwrap_or_default(),
            None => self
                .entries
                .iter()
                .filter(|(_, e)| e.turn_completed)
                .map(|(k, _)| k.clone())
                .collect(),
        };
        let mut released = 0usize;
        for key in targets {
            if let Some(mut entry) = self.entries.remove(&key) {
                entry.child.close_stdin();
                entry.child.kill_tree(Duration::from_millis(500));
                released += 1;
            }
        }
        (released > 0, released)
    }

    /// Returns live OS PIDs of warm `agy` processes (for `active_pids` / `oom-guard`).
    pub fn active_pids(&mut self, chat_id: Option<&str>) -> Vec<u32> {
        let mut dead_keys = Vec::new();
        let mut pids = Vec::new();
        for (key, entry) in &mut self.entries {
            if let Some(filter) = chat_id {
                if key != filter {
                    continue;
                }
            }
            if entry.child.is_running() {
                let pid = entry.child.pid();
                if pid > 1 {
                    pids.push(pid);
                }
            } else {
                dead_keys.push(key.clone());
            }
        }
        for key in dead_keys {
            self.entries.remove(&key);
        }
        pids
    }

    /// Immediately kills and removes the warm process for `chat_id`.
    pub fn kill_chat(&mut self, chat_id: &str) -> bool {
        if let Some(mut entry) = self.entries.remove(chat_id) {
            entry.child.kill_tree(Duration::from_millis(500));
            true
        } else {
            false
        }
    }

    /// Immediately kills every warm process in the cache.
    pub fn kill_all(&mut self) {
        let all = std::mem::take(&mut self.entries);
        for (_, mut entry) in all {
            entry.child.kill_tree(Duration::from_millis(500));
        }
    }
}

impl Drop for WarmAgyCache {
    fn drop(&mut self) {
        self.kill_all();
    }
}
