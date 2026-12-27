//! Named-pipe transport using overlapped I/O so one thread can block in a read
//! while another writes on the same pipe (synchronous pipe handles serialize
//! all I/O on the file object and would deadlock full-duplex NDJSON).

use std::io::{self, Read, Write};
use std::ptr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use windows_sys::Win32::Foundation::{
    CloseHandle, GetLastError, LocalFree, ERROR_BROKEN_PIPE, ERROR_FILE_NOT_FOUND,
    ERROR_IO_PENDING, ERROR_NO_DATA, ERROR_OPERATION_ABORTED, ERROR_PIPE_BUSY,
    ERROR_PIPE_CONNECTED, ERROR_PIPE_NOT_CONNECTED, GENERIC_READ, GENERIC_WRITE, HANDLE,
    INVALID_HANDLE_VALUE, WAIT_OBJECT_0,
};
use windows_sys::Win32::Security::Authorization::{
    ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1,
};
use windows_sys::Win32::Security::{
    GetTokenInformation, TokenUser, PSECURITY_DESCRIPTOR, SECURITY_ATTRIBUTES, TOKEN_QUERY,
    TOKEN_USER,
};
use windows_sys::Win32::Storage::FileSystem::{
    CreateFileW, ReadFile, WriteFile, FILE_FLAG_FIRST_PIPE_INSTANCE, FILE_FLAG_OVERLAPPED,
    OPEN_EXISTING, PIPE_ACCESS_DUPLEX, SECURITY_IDENTIFICATION, SECURITY_SQOS_PRESENT,
};
use windows_sys::Win32::System::Pipes::{
    ConnectNamedPipe, CreateNamedPipeW, PIPE_READMODE_BYTE, PIPE_REJECT_REMOTE_CLIENTS,
    PIPE_TYPE_BYTE, PIPE_UNLIMITED_INSTANCES, PIPE_WAIT,
};
use windows_sys::Win32::System::Threading::{
    CreateEventW, GetCurrentProcess, OpenProcessToken, WaitForSingleObject,
};
use windows_sys::Win32::System::IO::{CancelIoEx, GetOverlappedResult, OVERLAPPED};

use crate::hub::lock;

const PIPE_PREFIX: &str = r"\\.\pipe\";
const PIPE_BUFFER: u32 = 64 * 1024;
const WAIT_SLICE_MS: u32 = 100;

/// `\\.\pipe\clankerd-<pid>`.
pub fn default_endpoint() -> String {
    format!("{PIPE_PREFIX}clankerd-{}", std::process::id())
}

/// Pipe for `name`, separate for each user; the pipe itself only admits its owner.
pub fn private_endpoint(name: &str) -> io::Result<String> {
    Ok(format!("{PIPE_PREFIX}{name}-{}", current_user_sid()?))
}

struct OwnedHandle(HANDLE);

// SAFETY: kernel handles may be used and closed from any thread.
unsafe impl Send for OwnedHandle {}
// SAFETY: all operations used on shared handles are thread-safe kernel calls.
unsafe impl Sync for OwnedHandle {}

impl Drop for OwnedHandle {
    fn drop(&mut self) {
        if !self.0.is_null() && self.0 != INVALID_HANDLE_VALUE {
            // SAFETY: we own this handle and close it exactly once.
            unsafe { CloseHandle(self.0) };
        }
    }
}

fn new_event() -> io::Result<OwnedHandle> {
    // SAFETY: manual-reset, initially unsignalled, unnamed event.
    let h = unsafe { CreateEventW(ptr::null(), 1, 0, ptr::null()) };
    if h.is_null() {
        Err(io::Error::last_os_error())
    } else {
        Ok(OwnedHandle(h))
    }
}

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

/// Issues one overlapped operation and waits for it, polling `cancelled` so a
/// concurrent `shutdown()` always unblocks the waiter.
fn run_overlapped(
    handle: HANDLE,
    cancelled: &AtomicBool,
    issue: impl FnOnce(*mut OVERLAPPED) -> i32,
) -> io::Result<u32> {
    let event = new_event()?;
    // SAFETY: OVERLAPPED is a plain C struct; all-zero is its documented initial state.
    let mut ov: OVERLAPPED = unsafe { std::mem::zeroed() };
    ov.hEvent = event.0;

    if issue(&mut ov) == 0 {
        // SAFETY: reads the calling thread's last-error value.
        let err = unsafe { GetLastError() };
        if err != ERROR_IO_PENDING {
            return Err(io::Error::from_raw_os_error(err as i32));
        }
        loop {
            // SAFETY: `event` stays alive until the operation completes below.
            if unsafe { WaitForSingleObject(event.0, WAIT_SLICE_MS) } == WAIT_OBJECT_0 {
                break;
            }
            if cancelled.load(Ordering::SeqCst) {
                // SAFETY: cancels only this operation; we then wait for completion
                // so `ov` is not freed while the kernel still references it.
                unsafe { CancelIoEx(handle, &ov) };
                break;
            }
        }
    }
    let mut transferred = 0u32;
    // SAFETY: `ov` belongs to an operation issued on `handle`; bWait=TRUE blocks
    // until the kernel is done with it.
    if unsafe { GetOverlappedResult(handle, &ov, &mut transferred, 1) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(transferred)
}

fn is_disconnect(err: &io::Error) -> bool {
    matches!(
        err.raw_os_error().map(|c| c as u32),
        Some(
            ERROR_BROKEN_PIPE | ERROR_PIPE_NOT_CONNECTED | ERROR_OPERATION_ABORTED | ERROR_NO_DATA
        )
    )
}

struct SecurityDescriptor(PSECURITY_DESCRIPTOR);

// SAFETY: the descriptor is immutable after creation and only read by CreateNamedPipeW.
unsafe impl Send for SecurityDescriptor {}
// SAFETY: see above.
unsafe impl Sync for SecurityDescriptor {}

impl Drop for SecurityDescriptor {
    fn drop(&mut self) {
        // SAFETY: allocated by ConvertStringSecurityDescriptorToSecurityDescriptorW (LocalAlloc).
        unsafe { LocalFree(self.0) };
    }
}

impl SecurityDescriptor {
    /// Protected DACL: full access for `SYSTEM` and the current user only.
    fn current_user_only() -> io::Result<Self> {
        let sddl = wide(&format!("D:P(A;;GA;;;SY)(A;;GA;;;{})", current_user_sid()?));
        let mut sd: PSECURITY_DESCRIPTOR = ptr::null_mut();
        // SAFETY: `sddl` is NUL-terminated; `sd` receives a LocalAlloc'd descriptor.
        let ok = unsafe {
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                sddl.as_ptr(),
                SDDL_REVISION_1,
                &mut sd,
                ptr::null_mut(),
            )
        };
        if ok == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(Self(sd))
    }
}

fn current_user_sid() -> io::Result<String> {
    let mut token: HANDLE = ptr::null_mut();
    // SAFETY: GetCurrentProcess returns a pseudo handle; `token` receives a real handle.
    if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) } == 0 {
        return Err(io::Error::last_os_error());
    }
    let token = OwnedHandle(token);

    let mut needed = 0u32;
    // SAFETY: size query with a null buffer; expected to fail with ERROR_INSUFFICIENT_BUFFER.
    unsafe { GetTokenInformation(token.0, TokenUser, ptr::null_mut(), 0, &mut needed) };
    if needed == 0 {
        return Err(io::Error::last_os_error());
    }
    let mut buf = vec![0u64; (needed as usize).div_ceil(8)];
    // SAFETY: `buf` holds at least `needed` bytes.
    if unsafe {
        GetTokenInformation(
            token.0,
            TokenUser,
            buf.as_mut_ptr().cast(),
            needed,
            &mut needed,
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: GetTokenInformation(TokenUser) filled `buf` with a TOKEN_USER.
    let sid = unsafe { (*buf.as_ptr().cast::<TOKEN_USER>()).User.Sid };

    let mut text: *mut u16 = ptr::null_mut();
    // SAFETY: `sid` points into `buf`, which outlives this call.
    if unsafe { ConvertSidToStringSidW(sid, &mut text) } == 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: ConvertSidToStringSidW returns a NUL-terminated LocalAlloc'd string.
    let out = unsafe {
        let len = (0..).take_while(|&i| *text.add(i) != 0).count();
        let s = String::from_utf16_lossy(std::slice::from_raw_parts(text, len));
        LocalFree(text.cast());
        s
    };
    Ok(out)
}

pub struct Listener {
    name: Vec<u16>,
    display: String,
    sd: SecurityDescriptor,
    pending: Mutex<Option<OwnedHandle>>,
}

impl Listener {
    pub fn bind(endpoint: &str) -> io::Result<Self> {
        if !endpoint.starts_with(PIPE_PREFIX) || endpoint.len() <= PIPE_PREFIX.len() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                format!("pipe endpoint must look like {PIPE_PREFIX}<name>"),
            ));
        }
        let sd = SecurityDescriptor::current_user_only()?;
        let name = wide(endpoint);
        let first = create_instance(&name, &sd, true)?;
        Ok(Self {
            name,
            display: endpoint.to_owned(),
            sd,
            pending: Mutex::new(Some(first)),
        })
    }

    pub fn endpoint(&self) -> &str {
        &self.display
    }

    pub fn accept(&self, stop: &AtomicBool) -> io::Result<Option<Conn>> {
        if stop.load(Ordering::SeqCst) {
            return Ok(None);
        }
        let taken = lock(&self.pending).take();
        let handle = match taken {
            Some(h) => h,
            None => create_instance(&self.name, &self.sd, false)?,
        };
        match run_overlapped(handle.0, stop, |ov| {
            // SAFETY: `handle` is a fresh overlapped pipe instance; `ov` is live.
            unsafe { ConnectNamedPipe(handle.0, ov) }
        }) {
            Ok(_) => {}
            Err(err) if err.raw_os_error() == Some(ERROR_PIPE_CONNECTED as i32) => {}
            Err(_) if stop.load(Ordering::SeqCst) => return Ok(None),
            Err(err) => return Err(err),
        }
        if stop.load(Ordering::SeqCst) {
            return Ok(None);
        }
        if let Ok(next) = create_instance(&self.name, &self.sd, false) {
            *lock(&self.pending) = Some(next);
        }
        Ok(Some(Conn(Arc::new(PipeInner {
            handle,
            closed: AtomicBool::new(false),
        }))))
    }
}

fn create_instance(name: &[u16], sd: &SecurityDescriptor, first: bool) -> io::Result<OwnedHandle> {
    let sa = SECURITY_ATTRIBUTES {
        nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
        lpSecurityDescriptor: sd.0,
        bInheritHandle: 0,
    };
    let mut open_mode = PIPE_ACCESS_DUPLEX | FILE_FLAG_OVERLAPPED;
    if first {
        open_mode |= FILE_FLAG_FIRST_PIPE_INSTANCE;
    }
    // SAFETY: `name` is NUL-terminated and `sa` outlives the call.
    let h = unsafe {
        CreateNamedPipeW(
            name.as_ptr(),
            open_mode,
            PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS,
            PIPE_UNLIMITED_INSTANCES,
            PIPE_BUFFER,
            PIPE_BUFFER,
            0,
            &sa,
        )
    };
    if h == INVALID_HANDLE_VALUE {
        return Err(io::Error::last_os_error());
    }
    Ok(OwnedHandle(h))
}

struct PipeInner {
    handle: OwnedHandle,
    closed: AtomicBool,
}

#[derive(Clone)]
pub struct Conn(Arc<PipeInner>);

impl Conn {
    /// Opens a connection to a daemon of the same user. Overlapped, so that one thread can
    /// wait for a frame while another sends one.
    pub fn connect(endpoint: &str) -> io::Result<Self> {
        let name = wide(endpoint);
        let started = std::time::Instant::now();
        loop {
            // SAFETY: `name` is NUL-terminated; no security attributes or template are passed.
            let h = unsafe {
                CreateFileW(
                    name.as_ptr(),
                    GENERIC_READ | GENERIC_WRITE,
                    0,
                    ptr::null(),
                    OPEN_EXISTING,
                    // The other end may identify us but not act as us.
                    FILE_FLAG_OVERLAPPED | SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION,
                    ptr::null_mut(),
                )
            };
            if h != INVALID_HANDLE_VALUE {
                return Ok(Self(Arc::new(PipeInner {
                    handle: OwnedHandle(h),
                    closed: AtomicBool::new(false),
                })));
            }
            let err = io::Error::last_os_error();
            // Between two clients the listener has no free instance for a moment.
            let wait_ms = match err.raw_os_error().map(|c| c as u32) {
                Some(ERROR_PIPE_BUSY) => 3000,
                Some(ERROR_FILE_NOT_FOUND) => 300,
                _ => 0,
            };
            if started.elapsed() >= std::time::Duration::from_millis(wait_ms) {
                return Err(err);
            }
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
    }

    pub fn try_clone(&self) -> io::Result<Self> {
        Ok(self.clone())
    }

    pub fn shutdown(&self) {
        self.0.closed.store(true, Ordering::SeqCst);
        // SAFETY: cancels outstanding I/O issued by this process on the handle.
        unsafe { CancelIoEx(self.0.handle.0, ptr::null()) };
    }

    fn read_impl(&self, buf: &mut [u8]) -> io::Result<usize> {
        if buf.is_empty() || self.0.closed.load(Ordering::SeqCst) {
            return Ok(0);
        }
        let len = u32::try_from(buf.len()).unwrap_or(u32::MAX);
        let h = self.0.handle.0;
        match run_overlapped(h, &self.0.closed, |ov| {
            // SAFETY: `buf` is valid for `len` bytes until run_overlapped returns.
            unsafe { ReadFile(h, buf.as_mut_ptr(), len, ptr::null_mut(), ov) }
        }) {
            Ok(n) => Ok(n as usize),
            Err(err) if is_disconnect(&err) => Ok(0),
            Err(err) => Err(err),
        }
    }

    fn write_impl(&self, buf: &[u8]) -> io::Result<usize> {
        if self.0.closed.load(Ordering::SeqCst) {
            return Err(io::ErrorKind::BrokenPipe.into());
        }
        let len = u32::try_from(buf.len()).unwrap_or(u32::MAX);
        let h = self.0.handle.0;
        match run_overlapped(h, &self.0.closed, |ov| {
            // SAFETY: `buf` is valid for `len` bytes until run_overlapped returns.
            unsafe { WriteFile(h, buf.as_ptr(), len, ptr::null_mut(), ov) }
        }) {
            Ok(n) => Ok(n as usize),
            Err(err) if is_disconnect(&err) => Err(io::ErrorKind::BrokenPipe.into()),
            Err(err) => Err(err),
        }
    }
}

impl Read for Conn {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        self.read_impl(buf)
    }
}

impl Write for Conn {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        self.write_impl(buf)
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}
