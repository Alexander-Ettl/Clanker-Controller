//! Who did what on a hub, and how much the agents worked: one line of JSON for each, one file for each month
//! in `~/.clanker/hub/record/`. Never what was written, only that it was.

use std::fs;
use std::io::{self, Write};
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, SystemTime};

use serde_json::{json, Value};

use crate::hub::lock;
use crate::hub_home::HubHome;
use crate::turn_journal::now_iso_utc;

pub struct Record {
    dir: PathBuf,
    writing: Mutex<()>,
}

impl Record {
    pub fn new(home: &HubHome) -> Self {
        Self {
            dir: home.record(),
            writing: Mutex::new(()),
        }
    }

    /// Adds a line. A record that cannot be written must not stop the work, but the log says so.
    pub fn add(&self, what: &str, mut details: Value) {
        let at = now_iso_utc();
        let month = at.get(..7).unwrap_or("unknown").to_owned();
        if let Some(map) = details.as_object_mut() {
            map.retain(|_, v| !v.is_null());
            map.insert("at".into(), json!(at));
            map.insert("what".into(), json!(what));
        }
        let line = format!("{details}\n");
        let _one = lock(&self.writing);
        if let Err(e) = self.append(&month, &line) {
            clanker_core::log_line!("clankerd: the record cannot be written: {e}");
        }
    }

    fn append(&self, month: &str, line: &str) -> io::Result<()> {
        fs::create_dir_all(&self.dir)?;
        fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(self.dir.join(format!("{month}.jsonl")))?
            .write_all(line.as_bytes())
    }

    /// Removes months that ended longer ago than `days`.
    pub fn forget(&self, days: u64) {
        let limit = Duration::from_secs(days * 24 * 3600);
        for entry in fs::read_dir(&self.dir).into_iter().flatten().flatten() {
            let old = entry
                .metadata()
                .and_then(|m| m.modified())
                .is_ok_and(|at| SystemTime::now().duration_since(at).unwrap_or_default() > limit);
            if old {
                let _ = fs::remove_file(entry.path());
            }
        }
    }
}
