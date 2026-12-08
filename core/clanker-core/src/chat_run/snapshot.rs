use std::fs::{self, File, OpenOptions};
use std::io::{self, BufReader, BufWriter, Write};
use std::path::{Path, PathBuf};

use thiserror::Error;

use super::{ChatRun, Command, Effect, QueueError};

#[derive(Debug, Error)]
pub enum SnapshotError {
    #[error("chat snapshot I/O: {0}")]
    Io(#[from] io::Error),
    #[error("invalid chat snapshot JSON: {0}")]
    Json(#[from] serde_json::Error),
    #[error(transparent)]
    Queue(#[from] QueueError),
    #[error("snapshot identity does not match the chat or pinned project root")]
    IdentityMismatch,
    #[error("snapshot rename succeeded but durability could not be confirmed; reopen the writer")]
    DurabilityUnconfirmed,
}

/// The lock stays open for the writer's lifetime and is released by the OS on process exit.
/// All processes writing the same snapshot must use this writer.
pub struct SnapshotWriter {
    _lock: File,
    path: PathBuf,
    temporary: PathBuf,
    state: ChatRun,
    durability_uncertain: bool,
}

impl SnapshotWriter {
    /// Load the committed snapshot or create it from `initial`. After a restart, apply
    /// `CrashReconcile` before dispatching and reconcile any active routine with its own store.
    pub fn open(path: impl AsRef<Path>, initial: ChatRun) -> Result<Self, SnapshotError> {
        let path = path.as_ref();
        let name = path.file_name().ok_or_else(|| {
            io::Error::new(io::ErrorKind::InvalidInput, "expected snapshot filename")
        })?;
        let parent = path
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or_else(|| Path::new("."))
            .canonicalize()?;
        let path = parent.join(name);
        let lock = lock_file(&sibling(&path, ".lock"))?;
        let temporary = sibling(&path, ".tmp");
        let (state, create) = match File::open(&path) {
            Ok(file) => (serde_json::from_reader(BufReader::new(file))?, false),
            Err(error) if error.kind() == io::ErrorKind::NotFound => (initial.clone(), true),
            Err(error) => return Err(error.into()),
        };
        if state.chat_id() != initial.chat_id() || state.project_root() != initial.project_root() {
            return Err(SnapshotError::IdentityMismatch);
        }
        let mut writer = Self {
            _lock: lock,
            path,
            temporary,
            state,
            durability_uncertain: false,
        };
        if create {
            writer.write(&writer.state.clone())?;
        }
        Ok(writer)
    }

    pub fn state(&self) -> &ChatRun {
        &self.state
    }

    /// Return a dispatch or stop effect only after its state transition is committed.
    pub fn apply(&mut self, command: Command) -> Result<Option<Effect>, SnapshotError> {
        if self.durability_uncertain {
            return Err(SnapshotError::DurabilityUnconfirmed);
        }
        let transition = self.state.apply(command)?;
        if transition.state != self.state {
            self.write(&transition.state)?;
            self.state = transition.state;
        }
        Ok(transition.effect)
    }

    fn write(&mut self, state: &ChatRun) -> Result<(), SnapshotError> {
        // A crash before rename can leave a temporary file. Only the lock holder may remove it.
        match fs::remove_file(&self.temporary) {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.into()),
        }
        let file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&self.temporary)?;
        let mut writer = BufWriter::new(file);
        serde_json::to_writer(&mut writer, state)?;
        writer.flush()?;
        writer.get_ref().sync_all()?;
        drop(writer);
        fs::rename(&self.temporary, &self.path)?;
        #[cfg(unix)]
        if let Err(error) = File::open(self.path.parent().expect("snapshot has a parent"))
            .and_then(|dir| dir.sync_all())
        {
            self.state = state.clone();
            self.durability_uncertain = true;
            return Err(error.into());
        }
        Ok(())
    }
}

fn sibling(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.as_os_str().to_os_string();
    name.push(suffix);
    name.into()
}

#[cfg(unix)]
fn lock_file(path: &Path) -> io::Result<File> {
    use std::os::fd::AsRawFd;

    let file = OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(false)
        .open(path)?;
    // SAFETY: the live File owns this descriptor until the lock can be released on drop.
    if unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } == -1 {
        return Err(io::Error::last_os_error());
    }
    Ok(file)
}

#[cfg(windows)]
fn lock_file(path: &Path) -> io::Result<File> {
    use std::os::windows::fs::OpenOptionsExt;

    OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(false)
        .share_mode(0)
        .open(path)
}
