//! Parent-death detection for `--parent-pid`.
//!
//! Linux uses a pidfd and Windows a process handle, so a recycled PID can never
//! be mistaken for the original parent. Other Unix systems (and environments
//! where those calls are unavailable) fall back to polling.

use std::time::Duration;

use clanker_core::process::is_pid_alive;

pub struct ParentWatch {
    pid: u32,
    kind: WatchKind,
}

enum WatchKind {
    AlreadyGone,
    Poll,
    #[cfg(any(target_os = "linux", target_os = "android"))]
    PidFd(std::os::fd::OwnedFd),
    #[cfg(windows)]
    Handle(windows_sys::Win32::Foundation::HANDLE),
}

// SAFETY: the Windows process handle is only waited on and closed in Drop.
#[cfg(windows)]
unsafe impl Send for ParentWatch {}

impl ParentWatch {
    pub fn new(pid: u32) -> Self {
        Self {
            pid,
            kind: open(pid),
        }
    }

    pub fn pid(&self) -> u32 {
        self.pid
    }

    /// Blocks for up to `timeout`; returns `true` once the parent has exited.
    pub fn wait_for_exit(&self, timeout: Duration) -> bool {
        #[cfg(any(target_os = "linux", target_os = "android", windows))]
        let ms = timeout.as_millis().min(i32::MAX as u128) as u32;
        match &self.kind {
            WatchKind::AlreadyGone => true,
            WatchKind::Poll => {
                if !is_pid_alive(self.pid) {
                    return true;
                }
                std::thread::sleep(timeout);
                !is_pid_alive(self.pid)
            }
            #[cfg(any(target_os = "linux", target_os = "android"))]
            WatchKind::PidFd(fd) => {
                use std::os::fd::AsRawFd;
                let mut pfd = libc::pollfd {
                    fd: fd.as_raw_fd(),
                    events: libc::POLLIN,
                    revents: 0,
                };
                // SAFETY: one valid pollfd; a pidfd becomes readable when the process exits.
                let rc = unsafe { libc::poll(&mut pfd, 1, ms as libc::c_int) };
                rc > 0
            }
            #[cfg(windows)]
            WatchKind::Handle(handle) => {
                use windows_sys::Win32::Foundation::WAIT_OBJECT_0;
                use windows_sys::Win32::System::Threading::WaitForSingleObject;
                // SAFETY: `handle` is a live process handle opened with SYNCHRONIZE.
                unsafe { WaitForSingleObject(*handle, ms) == WAIT_OBJECT_0 }
            }
        }
    }
}

#[cfg(any(target_os = "linux", target_os = "android"))]
fn open(pid: u32) -> WatchKind {
    use std::os::fd::FromRawFd;
    // SAFETY: pidfd_open(pid, 0) has no memory-safety preconditions.
    let fd = unsafe { libc::syscall(libc::SYS_pidfd_open, pid as libc::pid_t, 0) };
    if fd >= 0 {
        // SAFETY: the kernel just returned this descriptor and nothing else owns it.
        return WatchKind::PidFd(unsafe { std::os::fd::OwnedFd::from_raw_fd(fd as i32) });
    }
    match std::io::Error::last_os_error().raw_os_error() {
        Some(libc::ESRCH) => WatchKind::AlreadyGone,
        _ => poll_or_gone(pid),
    }
}

#[cfg(all(unix, not(any(target_os = "linux", target_os = "android"))))]
fn open(pid: u32) -> WatchKind {
    poll_or_gone(pid)
}

#[cfg(windows)]
fn open(pid: u32) -> WatchKind {
    use windows_sys::Win32::Foundation::{GetLastError, ERROR_INVALID_PARAMETER};
    use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_SYNCHRONIZE};
    // SAFETY: OpenProcess returns null or a handle we own.
    let handle = unsafe { OpenProcess(PROCESS_SYNCHRONIZE, 0, pid) };
    if !handle.is_null() {
        return WatchKind::Handle(handle);
    }
    // SAFETY: reads the calling thread's last-error value.
    if unsafe { GetLastError() } == ERROR_INVALID_PARAMETER {
        return WatchKind::AlreadyGone;
    }
    poll_or_gone(pid)
}

fn poll_or_gone(pid: u32) -> WatchKind {
    if is_pid_alive(pid) {
        WatchKind::Poll
    } else {
        WatchKind::AlreadyGone
    }
}

#[cfg(windows)]
impl Drop for ParentWatch {
    fn drop(&mut self) {
        if let WatchKind::Handle(handle) = self.kind {
            // SAFETY: we own the handle opened in `open`.
            unsafe { windows_sys::Win32::Foundation::CloseHandle(handle) };
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn own_process_is_alive() {
        let watch = ParentWatch::new(std::process::id());
        assert!(!watch.wait_for_exit(Duration::from_millis(20)));
    }

    #[test]
    fn exited_child_is_detected() {
        #[cfg(unix)]
        let mut child = std::process::Command::new("sh")
            .args(["-c", "exit 0"])
            .spawn()
            .unwrap();
        #[cfg(windows)]
        let mut child = std::process::Command::new("cmd")
            .args(["/C", "exit 0"])
            .spawn()
            .unwrap();
        let watch = ParentWatch::new(child.id());
        child.wait().unwrap();
        assert!(watch.wait_for_exit(Duration::from_secs(5)));
    }
}
