//! Process registry and stdin-EOF parent-death reap helper.
//!
//! Guarantees that every active turn child and warm `agy` child is terminated via
//! `kill_tree` when the extension host exits (stdin EOF), a chat is disposed, or the
//! registry is dropped.

use std::collections::{BTreeMap, BTreeSet};
use std::io::Read;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use clanker_protocol::ReleaseIdleWarmResult;

use super::kill::ManagedChild;
use super::warm_agy::{WarmAgyCache, WarmAgyEntry, WarmAgyRequest};

#[derive(Debug, Default)]
struct RegistryInner {
    active: BTreeMap<String, ManagedChild>,
    warm_agy: WarmAgyCache,
}

/// Shared, thread-safe registry of active and warm child processes across chats.
#[derive(Debug, Clone, Default)]
pub struct ProcessRegistry {
    inner: Arc<Mutex<RegistryInner>>,
}

impl ProcessRegistry {
    pub fn new() -> Self {
        Self::default()
    }

    /// Registers the active child process for `chat_id`, terminating any prior active child for that chat.
    pub fn register_active(&self, chat_id: impl Into<String>, child: ManagedChild) {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(mut prev) = guard.active.insert(chat_id.into(), child) {
            prev.kill_tree(Duration::from_millis(500));
        }
    }

    /// Removes and returns the active child for `chat_id` (e.g. to move it into `warm_agy`).
    pub fn take_active(&self, chat_id: &str) -> Option<ManagedChild> {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.active.remove(chat_id)
    }

    /// Parks a finished warm `agy` process for `chat_id`.
    pub fn park_warm_agy(&self, chat_id: impl Into<String>, entry: WarmAgyEntry) {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.warm_agy.insert(chat_id, entry);
    }

    /// Attempts to reuse an idle warm `agy` process for `chat_id`.
    pub fn take_reusable_warm_agy(
        &self,
        chat_id: &str,
        req: &WarmAgyRequest,
    ) -> Option<WarmAgyEntry> {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.warm_agy.take_reusable(chat_id, req)
    }

    /// Releases idle warm processes for `chat_id` (or all chats when `None`).
    pub fn release_idle_warm(&self, chat_id: Option<&str>) -> ReleaseIdleWarmResult {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let (closed, released) = guard.warm_agy.release_idle_warm(chat_id);
        ReleaseIdleWarmResult { closed, released }
    }

    /// Reaps warm processes whose idle TTL has expired at `now`.
    pub fn reap_expired_warm(&self, now: Instant) -> usize {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.warm_agy.reap_expired(now)
    }

    /// Returns deduplicated, sorted live PIDs across active and warm children (for `oom-guard`).
    pub fn active_pids(&self, chat_id: Option<&str>) -> Vec<u32> {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let mut pids = BTreeSet::new();
        let mut dead_active = Vec::new();

        for (id, child) in &mut guard.active {
            if let Some(filter) = chat_id {
                if id != filter {
                    continue;
                }
            }
            if child.is_running() {
                let pid = child.pid();
                if pid > 1 {
                    pids.insert(pid);
                }
            } else {
                dead_active.push(id.clone());
            }
        }
        for id in dead_active {
            guard.active.remove(&id);
        }

        for pid in guard.warm_agy.active_pids(chat_id) {
            pids.insert(pid);
        }
        pids.into_iter().collect()
    }

    /// Kills both the active child and any warm `agy` process belonging to `chat_id`.
    pub fn kill_chat(&self, chat_id: &str) -> bool {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let mut killed = false;
        if let Some(mut child) = guard.active.remove(chat_id) {
            child.kill_tree(Duration::from_millis(500));
            killed = true;
        }
        if guard.warm_agy.kill_chat(chat_id) {
            killed = true;
        }
        killed
    }

    /// Terminates every tracked active and warm process tree immediately.
    pub fn kill_all(&self) {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let active = std::mem::take(&mut guard.active);
        for (_, mut child) in active {
            child.kill_tree(Duration::from_millis(500));
        }
        guard.warm_agy.kill_all();
    }
}

/// Scope guard that reaps all tracked child process trees on drop (including on stdin EOF or panic).
#[derive(Debug)]
pub struct ParentDeathGuard {
    registry: ProcessRegistry,
}

impl ParentDeathGuard {
    pub fn new(registry: ProcessRegistry) -> Self {
        Self { registry }
    }

    pub fn registry(&self) -> &ProcessRegistry {
        &self.registry
    }
}

impl Drop for ParentDeathGuard {
    fn drop(&mut self) {
        self.registry.kill_all();
    }
}

/// Blocks reading `reader` until EOF (or I/O error) and then calls `registry.kill_all()`.
///
/// Designed for sidecar parent-death detection when the extension host closes stdin or crashes.
pub fn reap_on_eof<R: Read>(mut reader: R, registry: &ProcessRegistry) {
    let mut buf = [0u8; 256];
    loop {
        match reader.read(&mut buf) {
            Ok(0) | Err(_) => break,
            Ok(_) => {}
        }
    }
    registry.kill_all();
}
