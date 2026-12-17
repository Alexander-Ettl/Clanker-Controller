//! Cross-platform process spawn & process-tree termination.
//!
//! - Unix: spawns children in their own process group (`setpgid(0, 0)`), stops optional
//!   systemd user scopes, collects `/proc` (or `pgrep`) descendants, sends `SIGTERM` to the
//!   process group and descendants, then escalates to `SIGKILL` and reaps the child.
//! - Windows: spawns with `CREATE_NO_WINDOW`, assigns each child to a Win32 Job Object with
//!   `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`, and terminates the entire job tree via
//!   `TerminateJobObject` (with `taskkill /PID <pid> /T /F` fallback).

use std::collections::BTreeMap;
use std::io::{self, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStderr, ChildStdin, ChildStdout, Command, ExitStatus, Stdio};
use std::time::Duration;
#[cfg(unix)]
use std::time::Instant;

use super::env::resolve_spawn_command;
#[cfg(unix)]
use super::is_pid_alive;

/// Default grace period between `SIGTERM` and `SIGKILL` escalation on Unix.
pub const DEFAULT_SIGKILL_DELAY: Duration = Duration::from_millis(2000);

/// Options for spawning a managed child process.
#[derive(Debug, Clone)]
pub struct SpawnOptions {
    pub command: String,
    pub args: Vec<String>,
    pub cwd: PathBuf,
    pub env: BTreeMap<String, String>,
    pub scope_unit: Option<String>,
    pub stdin_piped: bool,
    pub stdout_piped: bool,
    pub stderr_piped: bool,
}

impl SpawnOptions {
    pub fn new(command: impl Into<String>, args: Vec<String>, cwd: impl Into<PathBuf>) -> Self {
        Self {
            command: command.into(),
            args,
            cwd: cwd.into(),
            env: BTreeMap::new(),
            scope_unit: None,
            stdin_piped: true,
            stdout_piped: true,
            stderr_piped: true,
        }
    }
}

#[cfg(windows)]
mod win_job {
    use std::io;
    use std::mem::size_of;
    use std::ptr;

    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, TerminateJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };

    #[derive(Debug)]
    pub struct WinJobObject {
        handle: HANDLE,
    }

    // SAFETY: Win32 Job Object handles are kernel handles safe to send across threads.
    unsafe impl Send for WinJobObject {}

    impl WinJobObject {
        pub fn create_and_assign(process_handle: HANDLE) -> io::Result<Self> {
            // SAFETY: Null security attributes and unnamed job object are valid Win32 calls.
            let handle = unsafe { CreateJobObjectW(ptr::null(), ptr::null()) };
            if handle.is_null() {
                return Err(io::Error::last_os_error());
            }
            let job = Self { handle };

            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { std::mem::zeroed() };
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;

            // SAFETY: `info` matches `JobObjectExtendedLimitInformation` and its byte size.
            let set_ok = unsafe {
                SetInformationJobObject(
                    job.handle,
                    JobObjectExtendedLimitInformation,
                    (&info as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                    size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
                )
            };
            if set_ok == 0 {
                return Err(io::Error::last_os_error());
            }

            // SAFETY: `process_handle` is the live raw handle of our spawned child process.
            let assign_ok = unsafe { AssignProcessToJobObject(job.handle, process_handle) };
            if assign_ok == 0 {
                return Err(io::Error::last_os_error());
            }

            Ok(job)
        }

        pub fn terminate(&self) {
            // SAFETY: Terminating a valid job object kills all processes inside the job.
            unsafe {
                let _ = TerminateJobObject(self.handle, 1);
            }
        }
    }

    impl Drop for WinJobObject {
        fn drop(&mut self) {
            // SAFETY: Closing the handle triggers `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`.
            unsafe {
                let _ = CloseHandle(self.handle);
            }
        }
    }
}

/// A spawned child process managed for orphan-free process-tree termination.
#[derive(Debug)]
pub struct ManagedChild {
    child: Child,
    pid: u32,
    scope_unit: Option<String>,
    reaped: bool,
    #[cfg(windows)]
    job: Option<win_job::WinJobObject>,
}

impl ManagedChild {
    pub fn pid(&self) -> u32 {
        self.pid
    }

    pub fn scope_unit(&self) -> Option<&str> {
        self.scope_unit.as_deref()
    }

    pub fn stdin(&mut self) -> Option<&mut ChildStdin> {
        self.child.stdin.as_mut()
    }

    pub fn take_stdin(&mut self) -> Option<ChildStdin> {
        self.child.stdin.take()
    }

    pub fn take_stdout(&mut self) -> Option<ChildStdout> {
        self.child.stdout.take()
    }

    pub fn take_stderr(&mut self) -> Option<ChildStderr> {
        self.child.stderr.take()
    }

    pub fn write_stdin(&mut self, bytes: &[u8]) -> io::Result<()> {
        let stdin =
            self.child.stdin.as_mut().ok_or_else(|| {
                io::Error::new(io::ErrorKind::BrokenPipe, "child stdin is closed")
            })?;
        stdin.write_all(bytes)?;
        stdin.flush()
    }

    pub fn close_stdin(&mut self) {
        let _ = self.child.stdin.take();
    }

    pub fn try_wait(&mut self) -> io::Result<Option<ExitStatus>> {
        if self.reaped {
            return Ok(None);
        }
        let res = self.child.try_wait()?;
        if res.is_some() {
            self.reaped = true;
        }
        Ok(res)
    }

    pub fn wait(&mut self) -> io::Result<ExitStatus> {
        let status = self.child.wait()?;
        self.reaped = true;
        Ok(status)
    }

    /// True if the direct child process has not yet exited.
    pub fn is_running(&mut self) -> bool {
        if self.reaped {
            return false;
        }
        match self.child.try_wait() {
            Ok(Some(_)) => {
                self.reaped = true;
                false
            }
            Ok(None) => true,
            Err(_) => false,
        }
    }

    /// Terminates this child and its entire descendant tree, waiting until the direct child is reaped.
    pub fn kill_tree(&mut self, sigkill_delay: Duration) {
        self.close_stdin();

        #[cfg(windows)]
        {
            if let Some(ref job) = self.job {
                job.terminate();
            } else {
                kill_tree_pid(self.pid, None, sigkill_delay);
            }
            let _ = self.child.kill();
            let _ = self.child.wait();
            self.reaped = true;
        }

        #[cfg(unix)]
        {
            let scope = self.scope_unit.clone();
            kill_tree_unix_managed(self, scope.as_deref(), sigkill_delay);
        }
    }
}

impl Drop for ManagedChild {
    fn drop(&mut self) {
        if !self.reaped && self.is_running() {
            self.kill_tree(Duration::from_millis(200));
        }
    }
}

/// Spawns a child process configured for reliable process-tree cleanup across platforms.
pub fn spawn_managed(opts: &SpawnOptions) -> io::Result<ManagedChild> {
    let resolved = resolve_spawn_command(&opts.command, &opts.args, &opts.env);

    let mut cmd = if resolved.use_shell {
        #[cfg(windows)]
        {
            let mut c = Command::new("cmd.exe");
            c.arg("/C").arg(&resolved.command).args(&resolved.args);
            c
        }
        #[cfg(not(windows))]
        {
            let mut c = Command::new(&resolved.command);
            c.args(&resolved.args);
            c
        }
    } else {
        let mut c = Command::new(&resolved.command);
        c.args(&resolved.args);
        c
    };

    cmd.current_dir(&opts.cwd);
    if !opts.env.is_empty() {
        cmd.env_clear();
        cmd.envs(&opts.env);
    }
    cmd.stdin(if opts.stdin_piped {
        Stdio::piped()
    } else {
        Stdio::null()
    });
    cmd.stdout(if opts.stdout_piped {
        Stdio::piped()
    } else {
        Stdio::null()
    });
    cmd.stderr(if opts.stderr_piped {
        Stdio::piped()
    } else {
        Stdio::null()
    });

    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        // SAFETY: `setpgid(0, 0)` is async-signal-safe and isolates the child in its own process group.
        unsafe {
            cmd.pre_exec(|| {
                if libc::setpgid(0, 0) != 0 {
                    return Err(io::Error::last_os_error());
                }
                #[cfg(target_os = "linux")]
                {
                    let _ = libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGKILL);
                }
                Ok(())
            });
        }
    }

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let child = cmd.spawn()?;
    let pid = child.id();

    #[cfg(windows)]
    let job = {
        use std::os::windows::io::AsRawHandle;
        let raw = child.as_raw_handle() as windows_sys::Win32::Foundation::HANDLE;
        win_job::WinJobObject::create_and_assign(raw).ok()
    };

    Ok(ManagedChild {
        child,
        pid,
        scope_unit: opts.scope_unit.clone(),
        reaped: false,
        #[cfg(windows)]
        job,
    })
}

/// Collects all descendant PIDs below `root_pid`.
///
/// On Linux this reads `/proc` directly with zero subprocess overhead; on other Unix platforms
/// it falls back to `pgrep -P`.
#[cfg(target_os = "linux")]
pub fn descendant_pids(root_pid: u32) -> Vec<u32> {
    if root_pid <= 1 {
        return Vec::new();
    }
    let mut children_by_ppid: BTreeMap<u32, Vec<u32>> = BTreeMap::new();
    let Ok(entries) = std::fs::read_dir("/proc") else {
        return Vec::new();
    };
    for entry in entries.flatten() {
        let Some(name) = entry.file_name().to_str().map(str::to_owned) else {
            continue;
        };
        let Ok(pid) = name.parse::<u32>() else {
            continue;
        };
        if let Some(ppid) = read_linux_ppid(pid) {
            children_by_ppid.entry(ppid).or_default().push(pid);
        }
    }

    let mut found = Vec::new();
    let mut queue = std::collections::VecDeque::new();
    queue.push_back(root_pid);
    while let Some(parent) = queue.pop_front() {
        if let Some(kids) = children_by_ppid.get(&parent) {
            for &kid in kids {
                if kid > 1 && !found.contains(&kid) {
                    found.push(kid);
                    queue.push_back(kid);
                }
            }
        }
    }
    found
}

#[cfg(target_os = "linux")]
fn read_linux_ppid(pid: u32) -> Option<u32> {
    let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
    // Format: `<pid> (<comm>) <state> <ppid> ...`; find the LAST `)` because comm may contain `)`.
    let after_comm = stat.rsplit_once(')')?.1;
    let mut fields = after_comm.split_whitespace();
    let _state = fields.next()?;
    fields.next()?.parse::<u32>().ok()
}

#[cfg(all(unix, not(target_os = "linux")))]
pub fn descendant_pids(root_pid: u32) -> Vec<u32> {
    if root_pid <= 1 {
        return Vec::new();
    }
    let mut found = Vec::new();
    let mut stack = vec![root_pid];
    while let Some(parent) = stack.pop() {
        let Ok(out) = Command::new("pgrep")
            .arg("-P")
            .arg(parent.to_string())
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .output()
        else {
            continue;
        };
        if !out.status.success() {
            continue;
        }
        let text = String::from_utf8_lossy(&out.stdout);
        for line in text.lines() {
            if let Ok(kid) = line.trim().parse::<u32>() {
                if kid > 1 && !found.contains(&kid) {
                    found.push(kid);
                    stack.push(kid);
                }
            }
        }
    }
    found
}

#[cfg(windows)]
pub fn descendant_pids(_root_pid: u32) -> Vec<u32> {
    Vec::new()
}

#[cfg(unix)]
fn stop_systemd_scope(unit: &str) {
    if !cfg!(target_os = "linux") || unit.is_empty() {
        return;
    }
    let Ok(mut child) = Command::new("systemctl")
        .args(["--user", "stop", "--no-block", unit])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
    else {
        return;
    };
    let deadline = Instant::now() + Duration::from_millis(1500);
    loop {
        match child.try_wait() {
            Ok(Some(_)) | Err(_) => return,
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.try_wait();
                    return;
                }
                std::thread::sleep(Duration::from_millis(15));
            }
        }
    }
}

#[cfg(unix)]
fn send_signal_group_and_pids(root_pid: u32, descendants: &[u32], sig: libc::c_int) {
    if root_pid > 1 {
        // SAFETY: `killpg(pgid, sig)` targets the child's dedicated process group (positive PGID).
        unsafe {
            let _ = libc::killpg(root_pid as libc::pid_t, sig);
            let _ = libc::kill(root_pid as libc::pid_t, sig);
        }
    }
    for &pid in descendants.iter().rev() {
        if pid > 1 {
            // SAFETY: Delivering SIGTERM/SIGKILL to collected descendant PIDs.
            unsafe {
                let _ = libc::kill(pid as libc::pid_t, sig);
            }
        }
    }
}

#[cfg(unix)]
fn kill_tree_unix_managed(
    managed: &mut ManagedChild,
    scope_unit: Option<&str>,
    sigkill_delay: Duration,
) {
    if let Some(unit) = scope_unit {
        stop_systemd_scope(unit);
    }

    let pid = managed.pid;
    let descendants = descendant_pids(pid);
    send_signal_group_and_pids(pid, &descendants, libc::SIGTERM);

    let deadline = Instant::now() + sigkill_delay;
    loop {
        if !managed.reaped {
            if let Ok(Some(_)) = managed.child.try_wait() {
                managed.reaped = true;
            }
        }
        let all_desc_dead = descendants.iter().all(|&p| !is_pid_alive(p));
        if managed.reaped && all_desc_dead {
            return;
        }
        if Instant::now() >= deadline {
            break;
        }
        std::thread::sleep(Duration::from_millis(20));
    }

    // Escalate to SIGKILL for any survivors (including any newly spawned grandchildren).
    let mut survivors = descendants;
    for extra in descendant_pids(pid) {
        if !survivors.contains(&extra) {
            survivors.push(extra);
        }
    }
    send_signal_group_and_pids(pid, &survivors, libc::SIGKILL);

    if !managed.reaped {
        let wait_deadline = Instant::now() + Duration::from_millis(500);
        loop {
            match managed.child.try_wait() {
                Ok(Some(_)) => {
                    managed.reaped = true;
                    break;
                }
                Ok(None) => {
                    if Instant::now() >= wait_deadline {
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(15));
                }
                Err(_) => {
                    managed.reaped = true;
                    break;
                }
            }
        }
    }

    // Brief spin so PID 1 / kernel finishes reaping reparented grandchildren after SIGKILL.
    let reap_deadline = Instant::now() + Duration::from_millis(500);
    while Instant::now() < reap_deadline && survivors.iter().any(|&p| is_pid_alive(p)) {
        std::thread::sleep(Duration::from_millis(15));
    }
}

/// Kills an arbitrary process tree by PID (used when a `ManagedChild` handle is not held).
pub fn kill_tree_pid(pid: u32, scope_unit: Option<&str>, sigkill_delay: Duration) {
    if pid <= 1 {
        return;
    }

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let _ = (scope_unit, sigkill_delay);
        let _ = Command::new("taskkill")
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .creation_flags(CREATE_NO_WINDOW)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }

    #[cfg(unix)]
    {
        if let Some(unit) = scope_unit {
            stop_systemd_scope(unit);
        }
        let descendants = descendant_pids(pid);
        send_signal_group_and_pids(pid, &descendants, libc::SIGTERM);

        let deadline = Instant::now() + sigkill_delay;
        loop {
            let root_dead = !is_pid_alive(pid);
            let desc_dead = descendants.iter().all(|&p| !is_pid_alive(p));
            if root_dead && desc_dead {
                return;
            }
            if Instant::now() >= deadline {
                break;
            }
            std::thread::sleep(Duration::from_millis(20));
        }

        let mut survivors = descendants;
        for extra in descendant_pids(pid) {
            if !survivors.contains(&extra) {
                survivors.push(extra);
            }
        }
        send_signal_group_and_pids(pid, &survivors, libc::SIGKILL);
    }
}
