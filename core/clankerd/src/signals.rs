//! SIGTERM / SIGINT / SIGHUP (Unix) and Ctrl+C / Ctrl+Break / console close
//! (Windows) request the same clean teardown as the `shutdown` command.

use std::sync::atomic::{AtomicBool, Ordering};

static REQUESTED: AtomicBool = AtomicBool::new(false);

/// True once a termination signal arrived.
pub fn requested() -> bool {
    REQUESTED.load(Ordering::SeqCst)
}

#[cfg(unix)]
extern "C" fn on_signal(_signal: libc::c_int) {
    // Only async-signal-safe work here: a single atomic store.
    REQUESTED.store(true, Ordering::SeqCst);
}

/// Installs the handlers. Idempotent.
#[cfg(unix)]
pub fn install() {
    // SAFETY: `sa` is fully initialised; the handler only touches an atomic.
    // SA_RESTART keeps blocking socket reads from failing with EINTR.
    unsafe {
        let mut sa: libc::sigaction = std::mem::zeroed();
        sa.sa_sigaction = on_signal as extern "C" fn(libc::c_int) as libc::sighandler_t;
        sa.sa_flags = libc::SA_RESTART;
        libc::sigemptyset(&mut sa.sa_mask);
        for signal in [libc::SIGTERM, libc::SIGINT, libc::SIGHUP] {
            libc::sigaction(signal, &sa, std::ptr::null_mut());
        }
    }
}

#[cfg(windows)]
unsafe extern "system" fn on_console_event(
    _ctrl_type: u32,
) -> windows_sys::Win32::Foundation::BOOL {
    REQUESTED.store(true, Ordering::SeqCst);
    1
}

/// Installs the console control handler. Idempotent enough for one call per process.
#[cfg(windows)]
pub fn install() {
    use windows_sys::Win32::System::Console::SetConsoleCtrlHandler;
    // SAFETY: registers a static handler that only touches an atomic.
    unsafe { SetConsoleCtrlHandler(Some(on_console_event), 1) };
}
