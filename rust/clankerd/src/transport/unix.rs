use std::fs;
use std::io::{self, Read, Write};
use std::net::Shutdown;
use std::os::unix::fs::{FileTypeExt, MetadataExt, PermissionsExt};
use std::os::unix::io::AsRawFd;
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::Duration;

const ACCEPT_POLL: Duration = Duration::from_millis(25);

/// `$TMPDIR/clankerd-<uid>-<pid>.sock`.
pub fn default_endpoint() -> String {
    // SAFETY: geteuid has no preconditions and cannot fail.
    let uid = unsafe { libc::geteuid() };
    std::env::temp_dir()
        .join(format!("clankerd-{uid}-{}.sock", std::process::id()))
        .to_string_lossy()
        .into_owned()
}

pub struct Listener {
    inner: UnixListener,
    path: PathBuf,
    display: String,
    /// `(dev, ino)` of the socket we created, so `Drop` never unlinks a replacement.
    identity: (u64, u64),
}

impl Listener {
    pub fn bind(endpoint: &str) -> io::Result<Self> {
        let path = PathBuf::from(endpoint);
        remove_stale_socket(&path)?;

        // Create the socket inode as 0600 from the start (no chmod race), then
        // re-apply the mode explicitly in case the filesystem ignored the umask.
        // SAFETY: umask only swaps the process file-mode mask; this runs before
        // the daemon spawns any thread.
        let previous = unsafe { libc::umask(0o177) };
        let bound = UnixListener::bind(&path);
        // SAFETY: restores the mask saved above.
        unsafe { libc::umask(previous) };
        let inner = bound?;
        fs::set_permissions(&path, fs::Permissions::from_mode(0o600))?;
        inner.set_nonblocking(true)?;

        let meta = fs::symlink_metadata(&path)?;
        Ok(Self {
            inner,
            display: path.to_string_lossy().into_owned(),
            path,
            identity: (meta.dev(), meta.ino()),
        })
    }

    pub fn endpoint(&self) -> &str {
        &self.display
    }

    pub fn accept(&self, stop: &AtomicBool) -> io::Result<Option<Conn>> {
        loop {
            if stop.load(Ordering::SeqCst) {
                return Ok(None);
            }
            match self.inner.accept() {
                Ok((stream, _)) => {
                    stream.set_nonblocking(false)?;
                    match peer_is_same_user(&stream) {
                        Ok(true) => return Ok(Some(Conn(stream))),
                        Ok(false) => {
                            eprintln!("clankerd: rejected connection from another user");
                            let _ = stream.shutdown(Shutdown::Both);
                        }
                        Err(err) => {
                            eprintln!("clankerd: could not verify peer credentials: {err}");
                            let _ = stream.shutdown(Shutdown::Both);
                        }
                    }
                }
                Err(err) if err.kind() == io::ErrorKind::WouldBlock => thread::sleep(ACCEPT_POLL),
                Err(err) if err.kind() == io::ErrorKind::Interrupted => {}
                Err(err) => return Err(err),
            }
        }
    }
}

impl Drop for Listener {
    fn drop(&mut self) {
        if let Ok(meta) = fs::symlink_metadata(&self.path) {
            if (meta.dev(), meta.ino()) == self.identity {
                let _ = fs::remove_file(&self.path);
            }
        }
    }
}

/// Refuses to start over a live daemon; removes a dead socket left by a crash.
/// Never deletes anything that is not a socket.
fn remove_stale_socket(path: &Path) -> io::Result<()> {
    let meta = match fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(err) => return Err(err),
    };
    if !meta.file_type().is_socket() {
        return Err(io::Error::new(
            io::ErrorKind::AlreadyExists,
            format!("{} exists and is not a socket", path.display()),
        ));
    }
    if UnixStream::connect(path).is_ok() {
        return Err(io::Error::new(
            io::ErrorKind::AddrInUse,
            format!("another daemon is listening on {}", path.display()),
        ));
    }
    fs::remove_file(path)
}

#[cfg(any(target_os = "linux", target_os = "android"))]
fn peer_is_same_user(stream: &UnixStream) -> io::Result<bool> {
    let mut cred = libc::ucred {
        pid: 0,
        uid: 0,
        gid: 0,
    };
    let mut len = std::mem::size_of::<libc::ucred>() as libc::socklen_t;
    // SAFETY: `cred`/`len` point to a properly sized `ucred` for SO_PEERCRED.
    let rc = unsafe {
        libc::getsockopt(
            stream.as_raw_fd(),
            libc::SOL_SOCKET,
            libc::SO_PEERCRED,
            (&mut cred as *mut libc::ucred).cast(),
            &mut len,
        )
    };
    if rc != 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: geteuid has no preconditions.
    Ok(cred.uid == unsafe { libc::geteuid() })
}

#[cfg(any(
    target_os = "macos",
    target_os = "ios",
    target_os = "freebsd",
    target_os = "openbsd",
    target_os = "netbsd",
    target_os = "dragonfly"
))]
fn peer_is_same_user(stream: &UnixStream) -> io::Result<bool> {
    let mut uid: libc::uid_t = 0;
    let mut gid: libc::gid_t = 0;
    // SAFETY: valid out-pointers for getpeereid.
    if unsafe { libc::getpeereid(stream.as_raw_fd(), &mut uid, &mut gid) } != 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: geteuid has no preconditions.
    Ok(uid == unsafe { libc::geteuid() })
}

#[cfg(not(any(
    target_os = "linux",
    target_os = "android",
    target_os = "macos",
    target_os = "ios",
    target_os = "freebsd",
    target_os = "openbsd",
    target_os = "netbsd",
    target_os = "dragonfly"
)))]
fn peer_is_same_user(_stream: &UnixStream) -> io::Result<bool> {
    // Socket mode 0600 already limits who can connect.
    Ok(true)
}

pub struct Conn(UnixStream);

impl Conn {
    pub fn try_clone(&self) -> io::Result<Self> {
        self.0.try_clone().map(Self)
    }

    pub fn shutdown(&self) {
        let _ = self.0.shutdown(Shutdown::Both);
    }
}

impl Read for Conn {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        self.0.read(buf)
    }
}

impl Write for Conn {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        self.0.write(buf)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.0.flush()
    }
}
