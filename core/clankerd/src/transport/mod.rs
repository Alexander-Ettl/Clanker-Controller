//! Local IPC endpoints: Unix domain sockets (`0o600`) and Windows named pipes
//! (DACL limited to the current user and `SYSTEM`, remote clients rejected).
//!
//! Both expose the same surface:
//! - `Listener::bind(endpoint)`, `Listener::endpoint()`, and
//!   `Listener::accept(&stop) -> io::Result<Option<Conn>>` (returns `None` once `stop` is set);
//! - `Conn::connect(endpoint)` for the client side;
//! - `private_endpoint(name)`: a fixed address per user, so a second daemon cannot start beside it;
//! - `Conn`: `Read + Write`, `try_clone()`, and an idempotent
//!   `shutdown()` that unblocks pending reads/writes on every clone.

#[cfg(unix)]
mod unix;
#[cfg(unix)]
pub use unix::{default_endpoint, private_endpoint, Conn, Listener};

#[cfg(windows)]
mod windows;
#[cfg(windows)]
pub use windows::{default_endpoint, private_endpoint, Conn, Listener};

/// Transport name reported in `--version` / the ready line.
pub const TRANSPORT: &str = if cfg!(windows) {
    "named_pipe"
} else {
    "unix_socket"
};
