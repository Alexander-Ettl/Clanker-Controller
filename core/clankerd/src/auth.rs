//! Bearer-token handshake.
//!
//! The first NDJSON line on every connection must be a v1 `req` envelope:
//!
//! ```json
//! {"v":1,"kind":"req","id":"auth-1","method":"clankerd/authenticate",
//!  "params":{"scheme":"bearer","token":"<token>"}}
//! ```
//!
//! The daemon answers with a `res` frame carrying the same `id`. Any other first
//! frame, a wrong token, or silence past the auth timeout yields
//! `{"ok":false,"error":{"code":"UNAUTHENTICATED",...}}` and the connection closes.

use std::fmt;
use std::io;
use std::path::Path;

use clanker_protocol::{Envelope, PROTOCOL_VERSION};
use serde_json::Value;
use subtle::ConstantTimeEq;
use thiserror::Error;

use crate::TOKEN_ENV;

pub const AUTH_METHOD: &str = "clankerd/authenticate";
pub const AUTH_SCHEME: &str = "bearer";
pub const ERR_UNAUTHENTICATED: &str = "UNAUTHENTICATED";
/// `res` id used when the rejected first frame carried no usable `id`.
pub const FALLBACK_AUTH_ID: &str = "clankerd:auth";
/// Minimum accepted token length (a generated token is 64 hex chars / 256 bits).
pub const MIN_TOKEN_LEN: usize = 32;
const GENERATED_TOKEN_BYTES: usize = 32;

#[derive(Debug, Error, PartialEq, Eq)]
pub enum TokenError {
    #[error("bearer token must be at least {MIN_TOKEN_LEN} characters")]
    TooShort,
    #[error("bearer token must be printable ASCII without whitespace")]
    InvalidCharacters,
}

/// Shared secret clients must present. `Debug` never prints the value.
#[derive(Clone, PartialEq, Eq)]
pub struct Token(String);

impl fmt::Debug for Token {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Token(<redacted>)")
    }
}

impl Token {
    pub fn new(raw: &str) -> Result<Self, TokenError> {
        let raw = raw.trim();
        if raw.len() < MIN_TOKEN_LEN {
            return Err(TokenError::TooShort);
        }
        if !raw.bytes().all(|b| b.is_ascii_graphic()) {
            return Err(TokenError::InvalidCharacters);
        }
        Ok(Self(raw.to_owned()))
    }

    /// Generates a 256-bit token from the OS CSPRNG, hex encoded.
    pub fn generate() -> io::Result<Self> {
        Ok(Self(random_hex(GENERATED_TOKEN_BYTES)?))
    }

    /// Constant-time comparison via `subtle::ConstantTimeEq`.
    pub fn verify(&self, candidate: &str) -> bool {
        bool::from(self.0.as_bytes().ct_eq(candidate.as_bytes()))
    }

    pub fn expose(&self) -> &str {
        &self.0
    }

    /// Reads a token previously written to `path`.
    pub fn read_file(path: &Path) -> io::Result<Self> {
        let raw = std::fs::read_to_string(path)?;
        Self::new(&raw).map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))
    }

    /// Writes the token to a new file that only the current user can read.
    /// Fails if `path` already exists so an attacker cannot pre-create it.
    pub fn write_new_file(&self, path: &Path) -> io::Result<()> {
        use std::io::Write;
        let mut opts = std::fs::OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        let mut file = opts.open(path)?;
        file.write_all(self.0.as_bytes())?;
        file.write_all(b"\n")?;
        file.sync_all()
    }
}

/// Takes the token from `CLANKERD_TOKEN` and removes the variable from this
/// process so spawned CLIs never inherit it. Call before spawning threads.
pub fn take_token_from_env() -> Result<Option<Token>, TokenError> {
    let Some(raw) = std::env::var_os(TOKEN_ENV) else {
        return Ok(None);
    };
    std::env::remove_var(TOKEN_ENV);
    Token::new(&raw.to_string_lossy()).map(Some)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AuthOutcome {
    Accepted { id: String },
    Rejected { id: String, reason: String },
}

/// Checks the first frame of a connection against `token`.
pub fn authenticate(line: &str, token: &Token) -> AuthOutcome {
    let reject = |id: &str, reason: &str| AuthOutcome::Rejected {
        id: id.to_owned(),
        reason: reason.to_owned(),
    };

    let Ok(value) = serde_json::from_str::<Value>(line) else {
        return reject(
            FALLBACK_AUTH_ID,
            "first frame must be a JSON `clankerd/authenticate` request",
        );
    };
    let id = value
        .get("id")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .unwrap_or(FALLBACK_AUTH_ID)
        .to_owned();

    let Ok(envelope) = serde_json::from_value::<Envelope>(value) else {
        return reject(&id, "first frame is not a valid v1 envelope");
    };
    let Envelope::Req {
        v, method, params, ..
    } = envelope
    else {
        return reject(
            &id,
            "authenticate with a `clankerd/authenticate` req frame first",
        );
    };
    if method != AUTH_METHOD {
        return reject(
            &id,
            "authenticate with a `clankerd/authenticate` req frame first",
        );
    }
    if v != PROTOCOL_VERSION {
        return reject(&id, "unsupported protocol version");
    }
    match params.get("scheme") {
        None => {}
        Some(Value::String(s)) if s.eq_ignore_ascii_case(AUTH_SCHEME) => {}
        Some(_) => return reject(&id, "unsupported auth scheme (expected `bearer`)"),
    }
    let Some(candidate) = params.get("token").and_then(Value::as_str) else {
        return reject(&id, "missing bearer token");
    };
    if !token.verify(candidate) {
        return reject(&id, "invalid bearer token");
    }
    AuthOutcome::Accepted { id }
}

/// Generates `num_bytes` of OS CSPRNG bytes formatted as lowercase hex.
pub(crate) fn random_hex(num_bytes: usize) -> io::Result<String> {
    let mut bytes = vec![0u8; num_bytes];
    os_random(&mut bytes)?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

#[cfg(unix)]
fn os_random(buf: &mut [u8]) -> io::Result<()> {
    use std::io::Read;
    std::fs::File::open("/dev/urandom")?.read_exact(buf)
}

#[cfg(windows)]
fn os_random(buf: &mut [u8]) -> io::Result<()> {
    use windows_sys::Win32::Security::Cryptography::{
        BCryptGenRandom, BCRYPT_USE_SYSTEM_PREFERRED_RNG,
    };
    let len = u32::try_from(buf.len()).map_err(|_| io::Error::from(io::ErrorKind::InvalidInput))?;
    // SAFETY: `buf` is valid for `len` writable bytes; a null algorithm handle is
    // allowed together with BCRYPT_USE_SYSTEM_PREFERRED_RNG.
    let status = unsafe {
        BCryptGenRandom(
            std::ptr::null_mut(),
            buf.as_mut_ptr(),
            len,
            BCRYPT_USE_SYSTEM_PREFERRED_RNG,
        )
    };
    if status == 0 {
        Ok(())
    } else {
        Err(io::Error::other(format!(
            "BCryptGenRandom failed: {status:#x}"
        )))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn token() -> Token {
        Token::new(&"a1".repeat(32)).unwrap()
    }

    fn auth_line(tok: &str) -> String {
        format!(
            r#"{{"v":1,"kind":"req","id":"a-1","method":"clankerd/authenticate","params":{{"scheme":"bearer","token":"{tok}"}}}}"#
        )
    }

    #[test]
    fn generated_tokens_are_long_unique_and_valid() {
        let a = Token::generate().unwrap();
        let b = Token::generate().unwrap();
        assert_eq!(a.expose().len(), 64);
        assert_ne!(a, b);
        assert!(Token::new(a.expose()).is_ok());
    }

    #[test]
    fn token_validation_rules() {
        assert_eq!(Token::new("short"), Err(TokenError::TooShort));
        assert_eq!(
            Token::new(&format!("{} x", "a".repeat(40))),
            Err(TokenError::InvalidCharacters)
        );
        assert!(Token::new(&format!("  {}\n", "a".repeat(40))).is_ok());
        assert_eq!(format!("{:?}", token()), "Token(<redacted>)");
    }

    #[test]
    fn verify_requires_exact_match() {
        let t = token();
        assert!(t.verify(&"a1".repeat(32)));
        assert!(!t.verify(&"a1".repeat(31)));
        assert!(!t.verify(&format!("{}a2", "a1".repeat(31))));
    }

    #[test]
    fn accepts_correct_bearer_token_and_echoes_id() {
        assert_eq!(
            authenticate(&auth_line(&"a1".repeat(32)), &token()),
            AuthOutcome::Accepted { id: "a-1".into() }
        );
        // `scheme` is optional.
        let line = format!(
            r#"{{"v":1,"kind":"req","id":"x","method":"clankerd/authenticate","params":{{"token":"{}"}}}}"#,
            "a1".repeat(32)
        );
        assert!(matches!(
            authenticate(&line, &token()),
            AuthOutcome::Accepted { .. }
        ));
    }

    #[test]
    fn rejects_everything_else() {
        let t = token();
        let cases = [
            auth_line("wrong-token-wrong-token-wrong-token"),
            "not json".to_owned(),
            r#"{"v":1,"kind":"cmd","id":"c1","command":{"type":"active_pids"}}"#.to_owned(),
            r#"{"v":1,"kind":"req","id":"r","method":"other","params":{}}"#.to_owned(),
            r#"{"v":1,"kind":"req","id":"r","method":"clankerd/authenticate","params":{}}"#
                .to_owned(),
            auth_line(&"a1".repeat(32)).replace("bearer", "basic"),
            auth_line(&"a1".repeat(32)).replace("\"v\":1", "\"v\":2"),
        ];
        for line in cases {
            assert!(
                matches!(authenticate(&line, &t), AuthOutcome::Rejected { .. }),
                "accepted: {line}"
            );
        }
    }

    #[test]
    fn rejection_id_falls_back_when_missing() {
        let AuthOutcome::Rejected { id, .. } = authenticate("[]", &token()) else {
            panic!("expected rejection");
        };
        assert_eq!(id, FALLBACK_AUTH_ID);
        let AuthOutcome::Rejected { id, .. } = authenticate(
            r#"{"v":1,"kind":"cmd","id":"c9","command":{"type":"shutdown"}}"#,
            &token(),
        ) else {
            panic!("expected rejection");
        };
        assert_eq!(id, "c9");
    }
}
