use std::fs;
use std::io::{self, Read, Write};
use std::net::Shutdown;
use std::os::unix::fs::{DirBuilderExt, FileTypeExt, MetadataExt, PermissionsExt};
use std::os::unix::io::AsRawFd;
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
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

/// macOS clears old files out of its temporary folder, and a hub runs for weeks. A socket's path holds 103 characters there.
fn lasting_dir() -> Option<PathBuf> {
    if !cfg!(target_os = "macos") {
        return None;
    }
    let home = PathBuf::from(std::env::var_os("HOME").filter(|v| !v.is_empty())?).join(".clanker");
    let dir = home.join("run");
    (dir.as_os_str().len() <= 60 && fs::create_dir_all(&home).is_ok()).then_some(dir)
}

/// Endpoint for `name` in a folder only this user can enter.
pub fn private_endpoint(name: &str) -> io::Result<String> {
    // SAFETY: geteuid has no preconditions and cannot fail.
    let uid = unsafe { libc::geteuid() };
    let dir = match std::env::var_os("XDG_RUNTIME_DIR").filter(|v| !v.is_empty()) {
        Some(dir) if Path::new(&dir).is_dir() => PathBuf::from(dir).join("clankerd"),
        _ => lasting_dir().unwrap_or_else(|| std::env::temp_dir().join(format!("clankerd-{uid}"))),
    };
    match fs::DirBuilder::new().mode(0o700).create(&dir) {
        Ok(()) => {}
        Err(err) if err.kind() == io::ErrorKind::AlreadyExists => {
            let meta = fs::symlink_metadata(&dir)?;
            if !meta.is_dir() || meta.uid() != uid {
                return Err(io::Error::new(
                    io::ErrorKind::PermissionDenied,
                    format!("{} belongs to another user", dir.display()),
                ));
            }
            if meta.permissions().mode() & 0o077 != 0 {
                fs::set_permissions(&dir, fs::Permissions::from_mode(0o700))?;
            }
        }
        Err(err) => return Err(err),
    }
    Ok(dir
        .join(format!("{name}.sock"))
        .to_string_lossy()
        .into_owned())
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

        // Create the socket inside a private 0700 staging directory, chmod it
        // to 0600, then atomically rename it into place. This avoids mutating
        // the process-wide umask (which races with concurrent threads creating
        // directories in tests or embedded daemons) while still guaranteeing
        // zero chmod race on the final socket path.
        let inner = bind_private_0600(&path)?;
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
                            clanker_core::log_line!(
                                "clankerd: rejected connection from another user"
                            );
                            let _ = stream.shutdown(Shutdown::Both);
                        }
                        Err(err) => {
                            clanker_core::log_line!(
                                "clankerd: could not verify peer credentials: {err}"
                            );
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

static STAGE_SEQ: AtomicU64 = AtomicU64::new(0);

/// Binds a Unix socket with mode 0600 without mutating process-wide `umask`.
/// When the staged path fits comfortably inside `sun_path` (<= 96 bytes), the
/// socket is created inside a private 0700 sibling directory, chmod'd to 0600,
/// and atomically renamed into `path` before removing the staging directory.
fn bind_private_0600(path: &Path) -> io::Result<UnixListener> {
    if let Some(parent) = path.parent().filter(|p| !p.as_os_str().is_empty()) {
        let seq = STAGE_SEQ.fetch_add(1, Ordering::Relaxed);
        let stage_dir = parent.join(format!(".ckd-{}-{seq}", std::process::id()));
        let stage_sock = stage_dir.join("s");
        if stage_sock.as_os_str().len() <= 96 {
            let created = fs::DirBuilder::new().mode(0o700).create(&stage_dir);
            if created.is_ok() {
                let res = (|| {
                    let listener = UnixListener::bind(&stage_sock)?;
                    fs::set_permissions(&stage_sock, fs::Permissions::from_mode(0o600))?;
                    fs::rename(&stage_sock, path)?;
                    Ok(listener)
                })();
                let _ = fs::remove_file(&stage_sock);
                let _ = fs::remove_dir(&stage_dir);
                return res;
            }
        }
    }
    let listener = UnixListener::bind(path)?;
    fs::set_permissions(path, fs::Permissions::from_mode(0o600))?;
    Ok(listener)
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
    Ok(true)
}

pub struct Conn(UnixStream);

impl Conn {
    /// Opens a connection to a daemon of the same user.
    pub fn connect(endpoint: &str) -> io::Result<Self> {
        let stream = UnixStream::connect(endpoint)?;
        // The bearer token goes out on this socket, so make sure who is listening first.
        if !peer_is_same_user(&stream)? {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "the daemon socket belongs to another user",
            ));
        }
        Ok(Self(stream))
    }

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
