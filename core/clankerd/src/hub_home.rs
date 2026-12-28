//! Where a hub keeps its data, and how its daemon is found and started.
//!
//! The hub is a `clankerd` that stays up without an editor. It has its own address and state file, so
//! it can run beside the short-lived daemon an editor starts on the same computer.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use clanker_core::process::locate;
use sha2::{Digest, Sha256};

use crate::config::Config;
use crate::state::SharedDaemonState;
use crate::transport;

pub const HOME_ENV: &str = "CLANKER_HUB_HOME";
const LOG_LIMIT: u64 = 5 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HubHome(PathBuf);

impl HubHome {
    pub fn new(dir: impl Into<PathBuf>) -> Self {
        Self(dir.into())
    }

    pub fn default_dir() -> Self {
        std::env::var_os(HOME_ENV)
            .filter(|v| !v.is_empty())
            .map_or_else(Self::standard, |dir| Self(dir.into()))
    }

    pub fn standard() -> Self {
        Self(locate::home().join(".clanker").join("hub"))
    }

    pub fn dir(&self) -> &Path {
        &self.0
    }
    pub fn state_file(&self) -> PathBuf {
        self.0.join("daemon.json")
    }
    pub fn chats(&self) -> PathBuf {
        self.0.join("chats")
    }
    /// What running replies have said so far.
    pub fn running(&self) -> PathBuf {
        self.0.join("running")
    }
    /// Who did what, see `hub_record`.
    pub fn record(&self) -> PathBuf {
        self.0.join("record")
    }
    pub fn repos(&self) -> PathBuf {
        self.0.join("repos")
    }
    pub fn work(&self) -> PathBuf {
        self.0.join("work")
    }
    /// A folder for each chat that has no project.
    pub fn loose(&self) -> PathBuf {
        self.work().join("loose")
    }
    /// Is there while a copy is being restored. After a crash it says that what is here is only half of it.
    pub fn restoring(&self) -> PathBuf {
        self.0.join("restoring")
    }
    /// Files of deleted chats that were in no result, see `HubCode::remove`.
    pub fn kept(&self) -> PathBuf {
        self.0.join("kept")
    }
    /// Which chats were deleted when, and what of them is still here.
    pub fn gone(&self) -> PathBuf {
        self.0.join("gone")
    }
    pub fn places(&self) -> PathBuf {
        self.0.join("places")
    }
    pub fn uploads(&self) -> PathBuf {
        self.0.join("uploads")
    }
    pub fn attachments(&self) -> PathBuf {
        self.0.join("attachments")
    }
    /// Chats that run on other computers of the same person, see `hub_shelf`.
    pub fn shelf(&self) -> PathBuf {
        self.0.join("shelf")
    }
    pub fn web_file(&self) -> PathBuf {
        self.0.join("web.json")
    }
    pub fn channels_file(&self) -> PathBuf {
        self.0.join("channels.json")
    }
    pub fn log_file(&self) -> PathBuf {
        self.0.join("hub.log")
    }

    pub fn create(&self) -> io::Result<()> {
        for dir in [
            self.0.clone(),
            self.chats(),
            self.running(),
            self.repos(),
            self.work(),
            self.places(),
            self.uploads(),
            self.attachments(),
        ] {
            fs::create_dir_all(&dir)?;
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&self.0, fs::Permissions::from_mode(0o700))?;
        }
        Ok(())
    }

    /// One fixed address per folder: a second hub for the same folder cannot start.
    pub fn endpoint(&self) -> io::Result<String> {
        let digest = Sha256::digest(self.0.to_string_lossy().as_bytes());
        let short: String = digest.iter().take(6).map(|b| format!("{b:02x}")).collect();
        transport::private_endpoint(&format!("clanker-hub-{short}"))
    }

    pub fn config(&self) -> io::Result<Config> {
        Ok(Config {
            endpoint: Some(self.endpoint()?),
            shared: true,
            state_file: Some(self.state_file()),
            idle_timeout: None,
            hub: Some(self.clone()),
            ..Config::default()
        })
    }

    pub fn read_state(&self) -> Option<SharedDaemonState> {
        serde_json::from_slice(&fs::read(self.state_file()).ok()?).ok()
    }

    /// Starts the hub so that it outlives this process and the SSH session it may be in.
    pub fn spawn_detached(&self) -> io::Result<()> {
        self.spawn_program(&std::env::current_exe()?)
    }

    /// `exe`: a program whose file was replaced no longer finds its own path, so it has to have asked before.
    pub fn spawn_program(&self, exe: &Path) -> io::Result<()> {
        self.create()?;
        // A service has to stay one: whoever starts the hub past it takes away its restart after a crash.
        if *self == Self::standard() && crate::autostart::start_service() {
            return Ok(());
        }
        #[cfg(windows)]
        if self.start_on_the_desktop(exe) {
            return Ok(());
        }
        #[cfg(target_os = "macos")]
        if *self == Self::standard()
            && crate::autostart::start_in_login_session(exe, &self.0)
            && self.wait_ready(Duration::from_secs(6)).is_some()
        {
            return Ok(());
        }
        let log_path = self.log_file();
        if fs::metadata(&log_path).is_ok_and(|m| m.len() > LOG_LIMIT) {
            let _ = fs::rename(&log_path, self.0.join("hub.old.log"));
        }
        let log = fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&log_path)?;
        let mut cmd = Command::new(exe);
        cmd.arg("hub")
            .env(HOME_ENV, &self.0)
            // The hub manages its own bearer token; never inherit an editor daemon's token.
            .env_remove("CLANKERD_TOKEN")
            .current_dir(&self.0)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(log);
        detach_and_spawn(&mut cmd)
    }

    /// Windows keeps sign-ins (Credential Manager) in the session of the logged-in user, where an SSH
    /// session cannot read them. A task that runs as that user, without administrator rights, starts
    /// the hub there. Returns `false` when nobody is logged in at the computer.
    #[cfg(windows)]
    fn start_on_the_desktop(&self, exe: &Path) -> bool {
        use windows_sys::Win32::System::RemoteDesktop::ProcessIdToSessionId;
        let mut session = 1;
        // SAFETY: writes one number into a valid local.
        let known = unsafe { ProcessIdToSessionId(std::process::id(), &mut session) } != 0;
        if !known || session != 0 || *self != Self::standard() {
            return false;
        }
        let name = format!(
            "Clanker Hub {}",
            std::env::var("USERNAME").unwrap_or_default()
        );
        let action = format!(
            "conhost.exe --headless \"{}\" hub start",
            exe.to_string_lossy()
        );
        let schtasks = |args: &[&str]| {
            Command::new("schtasks.exe")
                .args(args)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .is_ok_and(|s| s.success())
        };
        schtasks(&[
            "/Create", "/F", "/IT", "/TN", &name, "/TR", &action, "/SC", "ONCE", "/ST", "00:00",
        ]) && schtasks(&["/Run", "/TN", &name])
            && self.wait_ready(Duration::from_secs(6)).is_some()
    }

    /// Waits until a hub answers at the address in the state file.
    pub fn wait_ready(&self, limit: Duration) -> Option<SharedDaemonState> {
        let deadline = Instant::now() + limit;
        loop {
            if let Some(state) = self.read_state() {
                if transport::Conn::connect(&state.endpoint)
                    .map(|c| c.shutdown())
                    .is_ok()
                {
                    return Some(state);
                }
            }
            if Instant::now() >= deadline {
                return None;
            }
            std::thread::sleep(Duration::from_millis(40));
        }
    }
}

#[cfg(unix)]
fn detach_and_spawn(cmd: &mut Command) -> io::Result<()> {
    use std::os::unix::process::CommandExt;
    // SAFETY: setsid is async-signal-safe; a new session is not signalled when the SSH session ends.
    unsafe {
        cmd.pre_exec(|| {
            libc::setsid();
            Ok(())
        });
    }
    let mut child = cmd.spawn()?;
    // Collect it if it ends while we still run, so no zombie is left behind.
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

#[cfg(windows)]
fn detach_and_spawn(cmd: &mut Command) -> io::Result<()> {
    use std::os::windows::process::CommandExt;
    use windows_sys::Win32::Foundation::{SetHandleInformation, HANDLE_FLAG_INHERIT};
    use windows_sys::Win32::System::Console::{
        GetStdHandle, STD_ERROR_HANDLE, STD_INPUT_HANDLE, STD_OUTPUT_HANDLE,
    };
    const DETACHED_PROCESS: u32 = 0x0000_0008;
    const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
    const CREATE_BREAKAWAY_FROM_JOB: u32 = 0x0100_0000;
    // A child inherits every inheritable handle. With ours it would keep the SSH channel open for good.
    for which in [STD_INPUT_HANDLE, STD_OUTPUT_HANDLE, STD_ERROR_HANDLE] {
        // SAFETY: changes a flag on this process's own standard handles.
        unsafe { SetHandleInformation(GetStdHandle(which), HANDLE_FLAG_INHERIT, 0) };
    }
    let flags = DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP;
    cmd.creation_flags(flags | CREATE_BREAKAWAY_FROM_JOB);
    if cmd.spawn().is_ok() {
        return Ok(());
    }
    cmd.creation_flags(flags);
    cmd.spawn().map(|_| ())
}
