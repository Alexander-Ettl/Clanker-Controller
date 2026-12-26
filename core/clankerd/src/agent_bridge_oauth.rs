//! OAuth 2.1 authorization server for the agent bridge.
//!
//! Lets cloud MCP clients (ChatGPT, OpenAI Dots) connect to a clean `https://<host>/mcp` URL
//! via OAuth 2.1 (PKCE S256, RFC 7591 dynamic client registration, RFC 8414/9728 metadata)
//! instead of putting a secret token in the URL. Approval is authorized with a short-lived,
//! single-use 8-character pairing code written by the extension to `<people_dir>/pairing.json`.
//!
//! All daemon-owned OAuth state lives in `<people_dir>/oauth.json` (mode `0600` on Unix,
//! written atomically via temp file + rename, guarded by a process-wide mutex). Only SHA-256
//! hashes of authorization codes, tokens, and consumed pairing codes are persisted.

use std::collections::HashMap;
use std::fmt::Write as _;
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;

use crate::auth::random_hex;

const OAUTH_STORE_FILE: &str = "oauth.json";
const PAIRING_FILE: &str = "pairing.json";

const MAX_CLIENTS: usize = 50;
const MAX_REDIRECT_URIS: usize = 5;
const MAX_REDIRECT_URI_LEN: usize = 512;
const MAX_CLIENT_NAME_LEN: usize = 200;
const MAX_PARAM_LEN: usize = 1024;
const MAX_AUTH_CODES: usize = 100;
const MAX_TOKENS: usize = 200;

const AUTH_CODE_TTL_MS: i64 = 5 * 60 * 1000; // 5 minutes
const ACCESS_TOKEN_TTL_SECS: i64 = 2_592_000; // 30 days
const ACCESS_TOKEN_TTL_MS: i64 = ACCESS_TOKEN_TTL_SECS * 1000;
const REFRESH_TOKEN_TTL_MS: i64 = 90 * 24 * 60 * 60 * 1000; // 90 days
const REFRESH_GRACE_MS: i64 = 60 * 1000; // 60 seconds

const PAIRING_RATE_LIMIT_MAX_FAILURES: usize = 5;
const PAIRING_RATE_LIMIT_WINDOW_MS: i64 = 10 * 60 * 1000; // 10 minutes

const DEFAULT_SCOPE: &str = "clanker";
const CHATGPT_ORIGIN: &str = "https://chatgpt.com";
const AUTHORIZE_CSP: &str = "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'";

static STORE_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

fn lock_store() -> MutexGuard<'static, ()> {
    STORE_LOCK
        .get_or_init(|| Mutex::new(()))
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

// ---------------------------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------------------------

#[derive(Debug, Clone)]
pub struct OAuthRequest<'a> {
    pub method: &'a str,
    pub path: &'a str, /* no query */
    pub query: &'a str,
    pub body: &'a [u8],
    pub content_type: Option<&'a str>,
}

#[derive(Debug, Clone)]
pub struct OAuthResponse {
    pub status: u16,
    pub reason: &'static str,
    pub content_type: &'static str,
    pub body: Vec<u8>,
    pub location: Option<String>,
    pub extra_headers: Vec<(String, String)>,
}

/// `issuer` = "https://<host>" (no trailing slash), chosen by the caller from the Host header.
/// Returns `None` when `path` is not an OAuth/metadata path.
pub fn handle(req: &OAuthRequest, people_dir: &Path, issuer: &str) -> Option<OAuthResponse> {
    handle_at(req, people_dir, issuer, now_ms())
}

/// Bearer access token -> contactId when valid and unexpired.
pub fn authenticate_access_token(people_dir: &Path, token: &str) -> Option<String> {
    authenticate_access_token_at(people_dir, token, now_ms())
}

/// Value for the `WWW-Authenticate` header on a 401 from `/mcp`.
pub fn www_authenticate(issuer: &str) -> String {
    let issuer = issuer.trim_end_matches('/');
    format!(r#"Bearer resource_metadata="{issuer}/.well-known/oauth-protected-resource""#)
}

/// Drop every grant of a contact (called when the user disconnects it).
pub fn revoke_contact(people_dir: &Path, contact_id: &str) {
    revoke_contact_at(people_dir, contact_id, now_ms());
}

/// Drops every grant of a contact that is no longer in `bridge.json` (disconnected or removed in People).
pub fn retain_contacts(people_dir: &Path, keep: &[String]) {
    let _guard = lock_store();
    if !store_path(people_dir).exists() {
        return;
    }
    let mut store = load_store(people_dir);
    let kept = |id: &String| keep.iter().any(|k| k == id);
    let before = store.auth_codes.len() + store.access_tokens.len() + store.refresh_tokens.len();
    store.auth_codes.retain(|c| kept(&c.contact_id));
    store.access_tokens.retain(|t| kept(&t.contact_id));
    store.refresh_tokens.retain(|t| kept(&t.contact_id));
    if store.auth_codes.len() + store.access_tokens.len() + store.refresh_tokens.len() != before {
        let _ = save_store_atomic(people_dir, &store);
    }
}

// ---------------------------------------------------------------------------------------------
// Internal clock-injected entry points (enables deterministic unit tests)
// ---------------------------------------------------------------------------------------------

fn handle_at(
    req: &OAuthRequest,
    people_dir: &Path,
    issuer: &str,
    now: i64,
) -> Option<OAuthResponse> {
    let issuer = issuer.trim_end_matches('/');
    match req.path {
        "/.well-known/oauth-protected-resource" | "/.well-known/oauth-protected-resource/mcp" => {
            Some(match req.method {
                "GET" => handle_protected_resource_metadata(issuer),
                "OPTIONS" => cors_preflight("*", "GET, OPTIONS"),
                _ => method_not_allowed("GET, OPTIONS"),
            })
        }
        "/.well-known/oauth-authorization-server" | "/.well-known/openid-configuration" => {
            Some(match req.method {
                "GET" => handle_authorization_server_metadata(issuer),
                "OPTIONS" => cors_preflight("*", "GET, OPTIONS"),
                _ => method_not_allowed("GET, OPTIONS"),
            })
        }
        "/oauth/register" => Some(match req.method {
            "POST" => handle_register(req, people_dir, now),
            "OPTIONS" => cors_preflight(CHATGPT_ORIGIN, "POST, OPTIONS"),
            _ => method_not_allowed("POST, OPTIONS"),
        }),
        "/oauth/authorize" => Some(match req.method {
            "GET" => handle_authorize_get(req, people_dir, now),
            "POST" => handle_authorize_post(req, people_dir, issuer, now),
            _ => method_not_allowed("GET, POST"),
        }),
        "/oauth/token" => Some(match req.method {
            "POST" => handle_token(req, people_dir, now),
            "OPTIONS" => cors_preflight(CHATGPT_ORIGIN, "POST, OPTIONS"),
            _ => {
                let mut res = method_not_allowed("POST, OPTIONS");
                add_token_cors(&mut res);
                res
            }
        }),
        _ => None,
    }
}

fn authenticate_access_token_at(people_dir: &Path, token: &str, now: i64) -> Option<String> {
    let token = token.trim();
    if token.is_empty() {
        return None;
    }
    let digest = sha256_hex(token.as_bytes());
    let _guard = lock_store();
    let store = load_store(people_dir);
    let mut matched: Option<String> = None;
    for entry in &store.access_tokens {
        let equal = ct_eq_str(&entry.token_sha256, &digest);
        if equal && entry.expires_at_ms > now && matched.is_none() {
            matched = Some(entry.contact_id.clone());
        }
    }
    matched
}

fn revoke_contact_at(people_dir: &Path, contact_id: &str, now: i64) {
    let _guard = lock_store();
    let path = store_path(people_dir);
    if !path.exists() {
        return;
    }
    let mut store = load_store(people_dir);
    store.auth_codes.retain(|c| c.contact_id != contact_id);
    store.access_tokens.retain(|t| t.contact_id != contact_id);
    store.refresh_tokens.retain(|t| t.contact_id != contact_id);
    store.prune(now);
    if let Err(err) = save_store_atomic(people_dir, &store) {
        clanker_core::log_line!(
            "clankerd: the sign-ins of a disconnected agent could not be removed ({err}); trying again with the next change in People"
        );
    }
}

// ---------------------------------------------------------------------------------------------
// Metadata endpoints (RFC 9728, RFC 8414, OIDC Discovery)
// ---------------------------------------------------------------------------------------------

fn handle_protected_resource_metadata(issuer: &str) -> OAuthResponse {
    let body = json!({
        "resource": format!("{issuer}/mcp"),
        "authorization_servers": [issuer],
        "scopes_supported": ["clanker"],
        "bearer_methods_supported": ["header"],
    });
    let mut res = json_response(200, "OK", &body);
    res.extra_headers
        .push(("Access-Control-Allow-Origin".into(), "*".into()));
    res
}

fn handle_authorization_server_metadata(issuer: &str) -> OAuthResponse {
    let body = json!({
        "issuer": issuer,
        "authorization_endpoint": format!("{issuer}/oauth/authorize"),
        "token_endpoint": format!("{issuer}/oauth/token"),
        "registration_endpoint": format!("{issuer}/oauth/register"),
        "response_types_supported": ["code"],
        "grant_types_supported": ["authorization_code", "refresh_token"],
        "code_challenge_methods_supported": ["S256"],
        "token_endpoint_auth_methods_supported": ["none"],
        "scopes_supported": ["clanker", "offline_access", "openid", "email", "profile"],
        "authorization_response_iss_parameter_supported": true,
    });
    let mut res = json_response(200, "OK", &body);
    res.extra_headers
        .push(("Access-Control-Allow-Origin".into(), "*".into()));
    res
}

// ---------------------------------------------------------------------------------------------
// Dynamic Client Registration (RFC 7591): POST /oauth/register
// ---------------------------------------------------------------------------------------------

fn handle_register(req: &OAuthRequest, people_dir: &Path, now: i64) -> OAuthResponse {
    if let Some(ct) = req.content_type {
        if !content_type_matches(ct, "application/json") {
            return oauth_json_error(
                400,
                "invalid_client_metadata",
                "Content-Type must be application/json",
            );
        }
    }
    let Ok(payload) = serde_json::from_slice::<Value>(req.body) else {
        return oauth_json_error(400, "invalid_client_metadata", "Request body must be JSON");
    };
    let Some(obj) = payload.as_object() else {
        return oauth_json_error(
            400,
            "invalid_client_metadata",
            "Request body must be a JSON object",
        );
    };

    let Some(raw_uris) = obj.get("redirect_uris").and_then(Value::as_array) else {
        return oauth_json_error(
            400,
            "invalid_redirect_uri",
            "redirect_uris must be a non-empty array",
        );
    };
    if raw_uris.is_empty() || raw_uris.len() > MAX_REDIRECT_URIS {
        return oauth_json_error(
            400,
            "invalid_redirect_uri",
            "redirect_uris must contain between 1 and 5 entries",
        );
    }
    let mut redirect_uris = Vec::with_capacity(raw_uris.len());
    for entry in raw_uris {
        let Some(uri) = entry.as_str() else {
            return oauth_json_error(
                400,
                "invalid_redirect_uri",
                "Every redirect_uri must be a string",
            );
        };
        if !is_valid_redirect_uri(uri) {
            return oauth_json_error(
                400,
                "invalid_redirect_uri",
                "redirect_uri must be https:// or http://localhost/http://127.0.0.1 and <= 512 chars",
            );
        }
        redirect_uris.push(uri.to_owned());
    }

    let client_name = match obj.get("client_name") {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) => {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                None
            } else {
                let capped: String = trimmed.chars().take(MAX_CLIENT_NAME_LEN).collect();
                Some(capped)
            }
        }
        Some(_) => {
            return oauth_json_error(
                400,
                "invalid_client_metadata",
                "client_name must be a string",
            );
        }
    };

    let Ok(hex_id) = random_hex(16) else {
        return oauth_json_error(500, "server_error", "Failed to generate client_id");
    };
    let client_id = format!("cc_{hex_id}");
    let issued_at = now / 1000;

    let client = RegisteredClient {
        client_id: client_id.clone(),
        redirect_uris: redirect_uris.clone(),
        client_name: client_name.clone(),
        issued_at_secs: issued_at,
    };

    {
        let _guard = lock_store();
        let mut store = load_store(people_dir);
        store.clients.push(client);
        store.prune(now);
        if save_store_atomic(people_dir, &store).is_err() {
            return oauth_json_error(500, "server_error", "Failed to persist client registration");
        }
    }

    let mut body = json!({
        "client_id": client_id,
        "client_id_issued_at": issued_at,
        "redirect_uris": redirect_uris,
        "token_endpoint_auth_method": "none",
        "grant_types": ["authorization_code", "refresh_token"],
        "response_types": ["code"],
    });
    if let Some(name) = client_name {
        body["client_name"] = Value::String(name);
    }

    let mut res = json_response(201, "Created", &body);
    res.extra_headers
        .push(("Cache-Control".into(), "no-store".into()));
    res
}

// ---------------------------------------------------------------------------------------------
// Authorization endpoint: GET /oauth/authorize & POST /oauth/authorize
// ---------------------------------------------------------------------------------------------

struct AuthorizeParams {
    client_id: String,
    client_name: Option<String>,
    redirect_uri: String,
    code_challenge: String,
    state: String,
    scope: Option<String>,
    resource: Option<String>,
}

fn parse_and_validate_authorize(
    params: &HashMap<String, String>,
    store: &OAuthStore,
) -> Result<AuthorizeParams, &'static str> {
    let client_id = params
        .get("client_id")
        .map(String::as_str)
        .filter(|s| !s.is_empty() && s.len() <= MAX_PARAM_LEN)
        .ok_or("Missing or invalid client_id.")?;
    let redirect_uri = params
        .get("redirect_uri")
        .map(String::as_str)
        .filter(|s| !s.is_empty() && s.len() <= MAX_REDIRECT_URI_LEN)
        .ok_or("Missing or invalid redirect_uri.")?;

    let client = store
        .clients
        .iter()
        .find(|c| c.client_id == client_id)
        .ok_or("Unknown OAuth client. Register the client again.")?;
    if !client.redirect_uris.iter().any(|u| u == redirect_uri) {
        return Err("redirect_uri does not match the registered client.");
    }

    let response_type = params
        .get("response_type")
        .map(String::as_str)
        .unwrap_or("");
    if response_type != "code" {
        return Err("Unsupported response_type; expected 'code'.");
    }

    let code_challenge_method = params
        .get("code_challenge_method")
        .map(String::as_str)
        .unwrap_or("");
    if code_challenge_method != "S256" {
        return Err("PKCE code_challenge_method must be S256.");
    }

    let code_challenge = params
        .get("code_challenge")
        .map(String::as_str)
        .filter(|s| is_valid_code_challenge(s))
        .ok_or("Missing or invalid PKCE code_challenge.")?;

    let state = params
        .get("state")
        .map(String::as_str)
        .filter(|s| !s.is_empty() && s.len() <= MAX_PARAM_LEN)
        .ok_or("Missing or invalid state parameter.")?;

    let scope = params
        .get("scope")
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .map(|s| {
            if s.len() > MAX_PARAM_LEN {
                Err("scope parameter is too long.")
            } else {
                Ok(s.to_owned())
            }
        })
        .transpose()?;

    let resource = params
        .get("resource")
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .map(|s| {
            if s.len() > MAX_PARAM_LEN {
                Err("resource parameter is too long.")
            } else {
                Ok(s.to_owned())
            }
        })
        .transpose()?;

    Ok(AuthorizeParams {
        client_id: client.client_id.clone(),
        client_name: client.client_name.clone(),
        redirect_uri: redirect_uri.to_owned(),
        code_challenge: code_challenge.to_owned(),
        state: state.to_owned(),
        scope,
        resource,
    })
}

fn handle_authorize_get(req: &OAuthRequest, people_dir: &Path, _now: i64) -> OAuthResponse {
    let Ok(params) = parse_form_urlencoded_strict(req.query) else {
        return html_error_response(
            400,
            "Bad Request",
            "Duplicate or malformed query parameters.",
        );
    };
    let validated = {
        let _guard = lock_store();
        let store = load_store(people_dir);
        parse_and_validate_authorize(&params, &store)
    };
    match validated {
        Ok(auth) => html_response(200, "OK", render_authorize_page(&auth, None)),
        Err(msg) => html_error_response(400, "Bad Request", msg),
    }
}

fn handle_authorize_post(
    req: &OAuthRequest,
    people_dir: &Path,
    issuer: &str,
    now: i64,
) -> OAuthResponse {
    if let Some(ct) = req.content_type {
        if !content_type_matches(ct, "application/x-www-form-urlencoded") {
            return html_error_response(
                400,
                "Bad Request",
                "Form must be submitted as application/x-www-form-urlencoded.",
            );
        }
    }
    let Ok(body_str) = std::str::from_utf8(req.body) else {
        return html_error_response(400, "Bad Request", "Request body must be valid UTF-8.");
    };
    let Ok(params) = parse_form_urlencoded_strict(body_str) else {
        return html_error_response(
            400,
            "Bad Request",
            "Duplicate or malformed form parameters.",
        );
    };

    let _guard = lock_store();
    let mut store = load_store(people_dir);
    let auth = match parse_and_validate_authorize(&params, &store) {
        Ok(auth) => auth,
        Err(msg) => return html_error_response(400, "Bad Request", msg),
    };

    // Enforce per-client rate limit: refuse with 429 after 5 wrong attempts within 10 minutes.
    let cutoff = now.saturating_sub(PAIRING_RATE_LIMIT_WINDOW_MS);
    let recent_failures = store
        .failed_attempts
        .get(&auth.client_id)
        .map_or(0, |times| times.iter().filter(|&&ts| ts > cutoff).count());
    if recent_failures >= PAIRING_RATE_LIMIT_MAX_FAILURES {
        let mut res = html_error_response(
            429,
            "Too Many Requests",
            "Too many incorrect pairing codes. Please wait 10 minutes and try again.",
        );
        res.extra_headers.push(("Retry-After".into(), "600".into()));
        return res;
    }

    let raw_code = params.get("code").map(String::as_str).unwrap_or("");
    let matched_pairing = verify_pairing_code(people_dir, &store, raw_code, now);

    let Some(matched) = matched_pairing else {
        store
            .failed_attempts
            .entry(auth.client_id.clone())
            .or_default()
            .push(now);
        store.prune(now);
        let _ = save_store_atomic(people_dir, &store);
        return html_response(
            400,
            "Bad Request",
            render_authorize_page(
                &auth,
                Some("Invalid or expired pairing code. Check Clanker → People and try again."),
            ),
        );
    };

    // Pairing code matched: consume it (single-use) and mint a short-lived authorization code.
    let Ok(auth_code) = random_hex(32) else {
        return html_error_response(
            500,
            "Internal Server Error",
            "Failed to generate authorization code.",
        );
    };
    let auth_code_sha256 = sha256_hex(auth_code.as_bytes());
    let bound_scope = auth
        .scope
        .clone()
        .unwrap_or_else(|| DEFAULT_SCOPE.to_owned());

    store.consumed_pairing_codes.push(ConsumedPairingCode {
        code_sha256: matched.code_sha256,
        expires_at_ms: matched.expires_at_ms,
    });
    store.failed_attempts.remove(&auth.client_id);
    store.auth_codes.push(StoredAuthCode {
        code_sha256: auth_code_sha256,
        client_id: auth.client_id.clone(),
        redirect_uri: auth.redirect_uri.clone(),
        code_challenge: auth.code_challenge.clone(),
        resource: auth.resource.clone(),
        scope: bound_scope,
        contact_id: matched.contact_id,
        expires_at_ms: now.saturating_add(AUTH_CODE_TTL_MS),
    });
    store.prune(now);

    if save_store_atomic(people_dir, &store).is_err() {
        return html_error_response(
            500,
            "Internal Server Error",
            "Failed to persist authorization grant.",
        );
    }

    let sep = if auth.redirect_uri.contains('?') {
        '&'
    } else {
        '?'
    };
    let location = format!(
        "{}{sep}code={}&state={}&iss={}",
        auth.redirect_uri,
        auth_code,
        percent_encode(&auth.state),
        percent_encode(issuer),
    );

    OAuthResponse {
        status: 302,
        reason: "Found",
        content_type: "text/plain; charset=utf-8",
        body: Vec::new(),
        location: Some(location),
        extra_headers: vec![("Cache-Control".into(), "no-store".into())],
    }
}

// ---------------------------------------------------------------------------------------------
// Token endpoint: POST /oauth/token
// ---------------------------------------------------------------------------------------------

fn handle_token(req: &OAuthRequest, people_dir: &Path, now: i64) -> OAuthResponse {
    let mut res = handle_token_inner(req, people_dir, now);
    res.extra_headers
        .push(("Cache-Control".into(), "no-store".into()));
    add_token_cors(&mut res);
    res
}

fn handle_token_inner(req: &OAuthRequest, people_dir: &Path, now: i64) -> OAuthResponse {
    if let Some(ct) = req.content_type {
        if !content_type_matches(ct, "application/x-www-form-urlencoded") {
            return oauth_json_error(
                400,
                "invalid_request",
                "Content-Type must be application/x-www-form-urlencoded",
            );
        }
    }
    let Ok(body_str) = std::str::from_utf8(req.body) else {
        return oauth_json_error(400, "invalid_request", "Request body must be valid UTF-8");
    };
    let Ok(params) = parse_form_urlencoded_strict(body_str) else {
        return oauth_json_error(
            400,
            "invalid_request",
            "Duplicate or malformed form parameters",
        );
    };

    let Some(grant_type) = params
        .get("grant_type")
        .map(String::as_str)
        .filter(|s| !s.is_empty())
    else {
        return oauth_json_error(400, "invalid_request", "Missing grant_type");
    };

    match grant_type {
        "authorization_code" => handle_token_auth_code(&params, people_dir, now),
        "refresh_token" => handle_token_refresh(&params, people_dir, now),
        _ => oauth_json_error(
            400,
            "unsupported_grant_type",
            "Supported grant types are authorization_code and refresh_token",
        ),
    }
}

fn handle_token_auth_code(
    params: &HashMap<String, String>,
    people_dir: &Path,
    now: i64,
) -> OAuthResponse {
    let Some(code) = params
        .get("code")
        .map(String::as_str)
        .filter(|s| !s.is_empty())
    else {
        return oauth_json_error(400, "invalid_request", "Missing code");
    };
    let Some(redirect_uri) = params
        .get("redirect_uri")
        .map(String::as_str)
        .filter(|s| !s.is_empty())
    else {
        return oauth_json_error(400, "invalid_request", "Missing redirect_uri");
    };
    let Some(client_id) = params
        .get("client_id")
        .map(String::as_str)
        .filter(|s| !s.is_empty())
    else {
        return oauth_json_error(400, "invalid_request", "Missing client_id");
    };
    let Some(code_verifier) = params
        .get("code_verifier")
        .map(String::as_str)
        .filter(|s| !s.is_empty())
    else {
        return oauth_json_error(400, "invalid_request", "Missing code_verifier");
    };
    let req_resource = params
        .get("resource")
        .map(|s| s.trim())
        .filter(|s| !s.is_empty());

    let code_digest = sha256_hex(code.as_bytes());

    let _guard = lock_store();
    let mut store = load_store(people_dir);
    store.prune(now);

    if !store.clients.iter().any(|c| c.client_id == client_id) {
        return oauth_json_error(400, "invalid_client", "Unknown client_id");
    }

    let mut match_idx: Option<usize> = None;
    for (idx, entry) in store.auth_codes.iter().enumerate() {
        if ct_eq_str(&entry.code_sha256, &code_digest)
            && entry.expires_at_ms > now
            && match_idx.is_none()
        {
            match_idx = Some(idx);
        }
    }
    let Some(idx) = match_idx else {
        return oauth_json_error(
            400,
            "invalid_grant",
            "Authorization code is invalid, expired, or already used",
        );
    };

    let entry = &store.auth_codes[idx];
    if entry.client_id != client_id || entry.redirect_uri != redirect_uri {
        return oauth_json_error(
            400,
            "invalid_grant",
            "Authorization code does not match client_id or redirect_uri",
        );
    }
    if let Some(res_val) = req_resource {
        if entry.resource.as_deref() != Some(res_val) {
            return oauth_json_error(
                400,
                "invalid_grant",
                "Requested resource does not match authorized resource",
            );
        }
    }
    if !is_valid_code_verifier(code_verifier) {
        return oauth_json_error(400, "invalid_grant", "Invalid PKCE code_verifier");
    }
    let computed_challenge = base64url_no_pad(&Sha256::digest(code_verifier.as_bytes()));
    if !ct_eq_str(&computed_challenge, &entry.code_challenge) {
        return oauth_json_error(400, "invalid_grant", "PKCE verification failed");
    }

    // Single-use: consume the authorization code now that all checks passed.
    let consumed = store.auth_codes.remove(idx);

    mint_and_persist_tokens(
        people_dir,
        &mut store,
        &consumed.client_id,
        &consumed.contact_id,
        &consumed.scope,
        consumed.resource,
        now,
    )
}

fn handle_token_refresh(
    params: &HashMap<String, String>,
    people_dir: &Path,
    now: i64,
) -> OAuthResponse {
    let Some(refresh_token) = params
        .get("refresh_token")
        .map(String::as_str)
        .filter(|s| !s.is_empty())
    else {
        return oauth_json_error(400, "invalid_request", "Missing refresh_token");
    };
    let req_client_id = params
        .get("client_id")
        .map(String::as_str)
        .filter(|s| !s.is_empty());
    let req_resource = params
        .get("resource")
        .map(|s| s.trim())
        .filter(|s| !s.is_empty());

    let refresh_digest = sha256_hex(refresh_token.as_bytes());

    let _guard = lock_store();
    let mut store = load_store(people_dir);
    store.prune(now);

    if let Some(cid) = req_client_id {
        if !store.clients.iter().any(|c| c.client_id == cid) {
            return oauth_json_error(400, "invalid_client", "Unknown client_id");
        }
    }

    let mut match_idx: Option<usize> = None;
    for (idx, entry) in store.refresh_tokens.iter().enumerate() {
        let within_grace = entry.grace_until_ms.is_none_or(|g| g > now);
        if ct_eq_str(&entry.token_sha256, &refresh_digest)
            && entry.expires_at_ms > now
            && within_grace
            && match_idx.is_none()
        {
            match_idx = Some(idx);
        }
    }
    let Some(idx) = match_idx else {
        return oauth_json_error(400, "invalid_grant", "Refresh token is invalid or expired");
    };

    if let Some(cid) = req_client_id {
        if store.refresh_tokens[idx].client_id != cid {
            return oauth_json_error(
                400,
                "invalid_grant",
                "Refresh token does not belong to client_id",
            );
        }
    }
    if let Some(res_val) = req_resource {
        if store.refresh_tokens[idx].resource.as_deref() != Some(res_val) {
            return oauth_json_error(
                400,
                "invalid_grant",
                "Requested resource does not match refresh token resource",
            );
        }
    }

    // Start the 60-second grace window on first rotation; do not extend it on subsequent
    // concurrent refreshes within the same grace window.
    if store.refresh_tokens[idx].grace_until_ms.is_none() {
        let grace_deadline = now
            .saturating_add(REFRESH_GRACE_MS)
            .min(store.refresh_tokens[idx].expires_at_ms);
        store.refresh_tokens[idx].grace_until_ms = Some(grace_deadline);
    }

    let client_id = store.refresh_tokens[idx].client_id.clone();
    let contact_id = store.refresh_tokens[idx].contact_id.clone();
    let scope = store.refresh_tokens[idx].scope.clone();
    let resource = store.refresh_tokens[idx].resource.clone();

    mint_and_persist_tokens(
        people_dir,
        &mut store,
        &client_id,
        &contact_id,
        &scope,
        resource,
        now,
    )
}

fn mint_and_persist_tokens(
    people_dir: &Path,
    store: &mut OAuthStore,
    client_id: &str,
    contact_id: &str,
    scope: &str,
    resource: Option<String>,
    now: i64,
) -> OAuthResponse {
    let Ok(access_hex) = random_hex(32) else {
        return oauth_json_error(500, "server_error", "Failed to generate access token");
    };
    let Ok(refresh_hex) = random_hex(32) else {
        return oauth_json_error(500, "server_error", "Failed to generate refresh token");
    };
    let access_token = format!("ccat_{access_hex}");
    let refresh_token = format!("ccrt_{refresh_hex}");

    store.access_tokens.push(StoredAccessToken {
        token_sha256: sha256_hex(access_token.as_bytes()),
        client_id: client_id.to_owned(),
        contact_id: contact_id.to_owned(),
        scope: scope.to_owned(),
        resource: resource.clone(),
        expires_at_ms: now.saturating_add(ACCESS_TOKEN_TTL_MS),
    });
    store.refresh_tokens.push(StoredRefreshToken {
        token_sha256: sha256_hex(refresh_token.as_bytes()),
        client_id: client_id.to_owned(),
        contact_id: contact_id.to_owned(),
        scope: scope.to_owned(),
        resource,
        expires_at_ms: now.saturating_add(REFRESH_TOKEN_TTL_MS),
        grace_until_ms: None,
    });
    store.prune(now);

    if save_store_atomic(people_dir, store).is_err() {
        return oauth_json_error(500, "server_error", "Failed to persist OAuth tokens");
    }

    let body = json!({
        "access_token": access_token,
        "token_type": "Bearer",
        "expires_in": ACCESS_TOKEN_TTL_SECS,
        "refresh_token": refresh_token,
        "scope": scope,
    });
    json_response(200, "OK", &body)
}

// ---------------------------------------------------------------------------------------------
// Pairing code verification (<people_dir>/pairing.json)
// ---------------------------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
struct PairingFile {
    #[serde(default)]
    codes: Vec<PairingCodeEntry>,
}

#[derive(Debug, Deserialize)]
struct PairingCodeEntry {
    #[serde(rename = "codeSha256")]
    code_sha256: String,
    #[serde(rename = "contactId")]
    contact_id: String,
    #[serde(rename = "expiresAt")]
    expires_at: i64,
}

struct MatchedPairing {
    code_sha256: String,
    contact_id: String,
    expires_at_ms: i64,
}

/// Crockford-style: case, dashes and spaces do not matter, O reads as 0 and I/L as 1 (same as `lib/dots-connect.ts`).
fn normalize_pairing_code(raw: &str) -> String {
    raw.chars()
        .filter(char::is_ascii_alphanumeric)
        .map(|c| match c.to_ascii_uppercase() {
            'O' => '0',
            'I' | 'L' => '1',
            c => c,
        })
        .collect()
}

fn verify_pairing_code(
    people_dir: &Path,
    store: &OAuthStore,
    raw_code: &str,
    now: i64,
) -> Option<MatchedPairing> {
    let normalized = normalize_pairing_code(raw_code);
    if normalized.is_empty() {
        return None;
    }
    let candidate_digest = sha256_hex(normalized.as_bytes());

    let text = fs::read_to_string(people_dir.join(PAIRING_FILE)).ok()?;
    let pairing: PairingFile = serde_json::from_str(&text).ok()?;

    // Walk every entry with constant-time comparison to avoid timing leaks.
    let mut matched: Option<MatchedPairing> = None;
    for entry in pairing.codes {
        let stored_digest = entry.code_sha256.trim().to_ascii_lowercase();
        let digest_eq = stored_digest.len() == 64 && ct_eq_str(&stored_digest, &candidate_digest);
        let valid = digest_eq && !entry.contact_id.is_empty() && entry.expires_at > now;
        if valid && matched.is_none() {
            matched = Some(MatchedPairing {
                code_sha256: stored_digest,
                contact_id: entry.contact_id,
                expires_at_ms: entry.expires_at,
            });
        }
    }

    let matched = matched?;
    // Enforce single-use via the daemon-owned consumed hash table.
    let mut already_consumed = false;
    for consumed in &store.consumed_pairing_codes {
        if ct_eq_str(&consumed.code_sha256, &matched.code_sha256) {
            already_consumed = true;
        }
    }
    if already_consumed {
        None
    } else {
        Some(matched)
    }
}

// ---------------------------------------------------------------------------------------------
// Daemon-owned OAuth store (<people_dir>/oauth.json)
// ---------------------------------------------------------------------------------------------

#[derive(Debug, Default, Serialize, Deserialize)]
struct OAuthStore {
    #[serde(default)]
    clients: Vec<RegisteredClient>,
    #[serde(default)]
    auth_codes: Vec<StoredAuthCode>,
    #[serde(default)]
    access_tokens: Vec<StoredAccessToken>,
    #[serde(default)]
    refresh_tokens: Vec<StoredRefreshToken>,
    #[serde(default)]
    consumed_pairing_codes: Vec<ConsumedPairingCode>,
    #[serde(default)]
    failed_attempts: HashMap<String, Vec<i64>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct RegisteredClient {
    client_id: String,
    redirect_uris: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    client_name: Option<String>,
    issued_at_secs: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct StoredAuthCode {
    code_sha256: String,
    client_id: String,
    redirect_uri: String,
    code_challenge: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    resource: Option<String>,
    scope: String,
    contact_id: String,
    expires_at_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct StoredAccessToken {
    token_sha256: String,
    client_id: String,
    contact_id: String,
    scope: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    resource: Option<String>,
    expires_at_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct StoredRefreshToken {
    token_sha256: String,
    client_id: String,
    contact_id: String,
    scope: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    resource: Option<String>,
    expires_at_ms: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    grace_until_ms: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct ConsumedPairingCode {
    code_sha256: String,
    expires_at_ms: i64,
}

impl OAuthStore {
    fn prune(&mut self, now: i64) {
        if self.clients.len() > MAX_CLIENTS {
            let excess = self.clients.len() - MAX_CLIENTS;
            self.clients.drain(0..excess);
        }
        self.auth_codes.retain(|c| c.expires_at_ms > now);
        if self.auth_codes.len() > MAX_AUTH_CODES {
            let excess = self.auth_codes.len() - MAX_AUTH_CODES;
            self.auth_codes.drain(0..excess);
        }
        self.access_tokens.retain(|t| t.expires_at_ms > now);
        if self.access_tokens.len() > MAX_TOKENS {
            let excess = self.access_tokens.len() - MAX_TOKENS;
            self.access_tokens.drain(0..excess);
        }
        self.refresh_tokens
            .retain(|t| t.expires_at_ms > now && t.grace_until_ms.is_none_or(|g| g > now));
        if self.refresh_tokens.len() > MAX_TOKENS {
            let excess = self.refresh_tokens.len() - MAX_TOKENS;
            self.refresh_tokens.drain(0..excess);
        }
        self.consumed_pairing_codes
            .retain(|c| c.expires_at_ms > now);

        let cutoff = now.saturating_sub(PAIRING_RATE_LIMIT_WINDOW_MS);
        self.failed_attempts.retain(|_, timestamps| {
            timestamps.retain(|&ts| ts > cutoff);
            !timestamps.is_empty()
        });
    }
}

fn store_path(people_dir: &Path) -> PathBuf {
    people_dir.join(OAUTH_STORE_FILE)
}

/// The grants on disk. A damaged file is moved aside and kept: every connected agent has to sign in again, and an older
/// copy is not put back, because it could bring a revoked grant back to life.
fn load_store(people_dir: &Path) -> OAuthStore {
    let path = store_path(people_dir);
    let bytes = match fs::read(&path) {
        Ok(bytes) => bytes,
        Err(err) => {
            if err.kind() != io::ErrorKind::NotFound {
                clanker_core::log_line!(
                    "clankerd: {OAUTH_STORE_FILE} cannot be read ({err}); no agent is let in until it can"
                );
            }
            return OAuthStore::default();
        }
    };
    serde_json::from_slice(&bytes).unwrap_or_else(|err| {
        let aside = people_dir.join(format!("oauth.corrupt.{}.json", now_ms()));
        let kept = match fs::rename(&path, &aside) {
            Ok(()) => format!("kept as {}", aside.display()),
            Err(err) => format!("could not be moved aside: {err}"),
        };
        clanker_core::log_line!(
            "clankerd: {OAUTH_STORE_FILE} is damaged ({err}); {kept}. Connected agents have to sign in again"
        );
        OAuthStore::default()
    })
}

fn save_store_atomic(people_dir: &Path, store: &OAuthStore) -> io::Result<()> {
    fs::create_dir_all(people_dir)?;
    // What cannot be read was read as "no grants" a moment ago; writing that would delete them all.
    if let Err(err) = fs::read(store_path(people_dir)) {
        if err.kind() != io::ErrorKind::NotFound {
            return Err(err);
        }
    }
    let data = serde_json::to_vec_pretty(store)
        .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;
    let suffix = random_hex(8).unwrap_or_else(|_| format!("{:x}", now_ms()));
    let tmp_path = people_dir.join(format!(".{OAUTH_STORE_FILE}.{suffix}.tmp"));
    let final_path = store_path(people_dir);

    let mut opts = OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }

    let write_res = (|| -> io::Result<()> {
        let mut file = opts.open(&tmp_path)?;
        file.write_all(&data)?;
        file.sync_all()?;
        Ok(())
    })();
    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(err);
    }

    if let Err(err) = fs::rename(&tmp_path, &final_path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(err);
    }
    Ok(())
}

// ---------------------------------------------------------------------------------------------
// HTML rendering (self-contained, strict CSP, dark/light prefers-color-scheme)
// ---------------------------------------------------------------------------------------------

const BASE_CSS: &str = "\
:root{color-scheme:light dark;--bg:#f5f6f8;--card:#ffffff;--fg:#111318;--muted:#5b6270;\
--border:#dde1e8;--accent:#2563eb;--accent-hover:#1d4ed8;--err-bg:#fef2f2;--err-fg:#b91c1c;\
--err-border:#fecaca;--input-bg:#ffffff}\
@media(prefers-color-scheme:dark){:root{--bg:#0e1014;--card:#171a21;--fg:#f1f3f7;--muted:#9aa3b2;\
--border:#2a303d;--accent:#3b82f6;--accent-hover:#2563eb;--err-bg:#2d1417;--err-fg:#fca5a5;\
--err-border:#7f1d1d;--input-bg:#11141a}}\
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;\
padding:24px;background:var(--bg);color:var(--fg);\
font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;\
line-height:1.5}\
main{width:100%;max-width:420px;background:var(--card);border:1px solid var(--border);\
border-radius:14px;padding:28px;box-shadow:0 8px 30px rgba(0,0,0,.08)}\
h1{margin:0 0 8px;font-size:1.25rem;font-weight:600;letter-spacing:-.01em}\
p{margin:0 0 18px;color:var(--muted);font-size:.9375rem}\
.client{font-size:.8125rem;color:var(--muted);margin-bottom:16px}\
.error{margin:0 0 16px;padding:10px 12px;border-radius:8px;background:var(--err-bg);\
color:var(--err-fg);border:1px solid var(--err-border);font-size:.875rem}\
label{display:block;font-size:.8125rem;font-weight:600;margin-bottom:6px}\
input[type=text]{width:100%;padding:12px 14px;border-radius:10px;border:1px solid var(--border);\
background:var(--input-bg);color:var(--fg);font-size:1.125rem;letter-spacing:.12em;\
text-transform:uppercase;text-align:center;\
font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;margin-bottom:16px}\
input[type=text]:focus{outline:2px solid var(--accent);outline-offset:1px;border-color:transparent}\
button{width:100%;padding:11px 16px;border:0;border-radius:10px;background:var(--accent);\
color:#fff;font-size:.9375rem;font-weight:600;cursor:pointer}\
button:hover{background:var(--accent-hover)}";

fn render_authorize_page(auth: &AuthorizeParams, error: Option<&str>) -> String {
    let mut hidden = String::new();
    let mut push_hidden = |name: &str, value: &str| {
        let _ = write!(
            hidden,
            r#"<input type="hidden" name="{}" value="{}">"#,
            html_escape(name),
            html_escape(value),
        );
    };
    push_hidden("response_type", "code");
    push_hidden("client_id", &auth.client_id);
    push_hidden("redirect_uri", &auth.redirect_uri);
    push_hidden("code_challenge", &auth.code_challenge);
    push_hidden("code_challenge_method", "S256");
    push_hidden("state", &auth.state);
    if let Some(scope) = &auth.scope {
        push_hidden("scope", scope);
    }
    if let Some(resource) = &auth.resource {
        push_hidden("resource", resource);
    }

    let client_line = auth
        .client_name
        .as_deref()
        .map(|name| format!(r#"<div class="client">Client: {}</div>"#, html_escape(name)))
        .unwrap_or_default();

    let error_banner = error
        .map(|msg| {
            format!(
                r#"<div class="error" role="alert">{}</div>"#,
                html_escape(msg)
            )
        })
        .unwrap_or_default();

    format!(
        r#"<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Connect to Clanker Controller</title>
<style>{BASE_CSS}</style>
</head>
<body>
<main>
<h1>Connect to Clanker Controller</h1>
<p>Enter the pairing code shown in Clanker → People → your agent.</p>
{client_line}{error_banner}<form method="post" action="/oauth/authorize">
{hidden}<label for="code">Pairing code</label>
<input id="code" name="code" type="text" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="16" placeholder="XXXX-XXXX" required autofocus>
<button type="submit">Approve</button>
</form>
</main>
</body>
</html>"#
    )
}

fn render_error_page(title: &str, message: &str) -> String {
    format!(
        r#"<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>{}</title>
<style>{BASE_CSS}</style>
</head>
<body>
<main>
<h1>{}</h1>
<div class="error" role="alert">{}</div>
</main>
</body>
</html>"#,
        html_escape(title),
        html_escape(title),
        html_escape(message),
    )
}

fn html_escape(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(ch),
        }
    }
    out
}

// ---------------------------------------------------------------------------------------------
// Validation helpers
// ---------------------------------------------------------------------------------------------

fn is_valid_redirect_uri(uri: &str) -> bool {
    if uri.is_empty() || uri.len() > MAX_REDIRECT_URI_LEN {
        return false;
    }
    if uri
        .bytes()
        .any(|b| b <= 0x20 || b == 0x7f || b == b'#' || !b.is_ascii())
    {
        return false;
    }

    if let Some(rest) = uri.strip_prefix("https://") {
        let authority = rest.split(['/', '?']).next().unwrap_or("");
        if authority.is_empty() || authority.contains('@') {
            return false;
        }
        let host = match authority.split_once(':') {
            Some((h, port)) => {
                if !is_valid_port(port) {
                    return false;
                }
                h
            }
            None => authority,
        };
        return !host.is_empty()
            && host
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.'));
    }

    for prefix in ["http://localhost", "http://127.0.0.1"] {
        if let Some(rest) = uri.strip_prefix(prefix) {
            if rest.is_empty() || rest.starts_with('/') || rest.starts_with('?') {
                return true;
            }
            if let Some(after_colon) = rest.strip_prefix(':') {
                let port = after_colon.split(['/', '?']).next().unwrap_or("");
                return is_valid_port(port);
            }
            return false;
        }
    }

    false
}

fn is_valid_port(port: &str) -> bool {
    !port.is_empty()
        && port.len() <= 5
        && port.bytes().all(|b| b.is_ascii_digit())
        && port.parse::<u16>().is_ok_and(|p| p > 0)
}

fn is_valid_code_challenge(challenge: &str) -> bool {
    (43..=128).contains(&challenge.len())
        && challenge
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn is_valid_code_verifier(verifier: &str) -> bool {
    (43..=128).contains(&verifier.len())
        && verifier
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.' | b'_' | b'~'))
}

fn content_type_matches(header: &str, expected: &str) -> bool {
    header
        .split(';')
        .next()
        .map(str::trim)
        .is_some_and(|media| media.eq_ignore_ascii_case(expected))
}

// ---------------------------------------------------------------------------------------------
// Response builders
// ---------------------------------------------------------------------------------------------

fn json_response(status: u16, reason: &'static str, value: &Value) -> OAuthResponse {
    OAuthResponse {
        status,
        reason,
        content_type: "application/json; charset=utf-8",
        body: serde_json::to_vec(value).unwrap_or_else(|_| b"{}".to_vec()),
        location: None,
        extra_headers: Vec::new(),
    }
}

fn oauth_json_error(status: u16, error: &str, description: &str) -> OAuthResponse {
    let reason = match status {
        400 => "Bad Request",
        401 => "Unauthorized",
        405 => "Method Not Allowed",
        429 => "Too Many Requests",
        500 => "Internal Server Error",
        _ => "Error",
    };
    json_response(
        status,
        reason,
        &json!({
            "error": error,
            "error_description": description,
        }),
    )
}

fn html_response(status: u16, reason: &'static str, html: String) -> OAuthResponse {
    OAuthResponse {
        status,
        reason,
        content_type: "text/html; charset=utf-8",
        body: html.into_bytes(),
        location: None,
        extra_headers: vec![
            ("Content-Security-Policy".into(), AUTHORIZE_CSP.into()),
            ("Cache-Control".into(), "no-store".into()),
        ],
    }
}

fn html_error_response(status: u16, reason: &'static str, message: &str) -> OAuthResponse {
    html_response(
        status,
        reason,
        render_error_page("Connect to Clanker Controller", message),
    )
}

fn method_not_allowed(allow: &str) -> OAuthResponse {
    let mut res = oauth_json_error(405, "invalid_request", "Method not allowed");
    res.extra_headers.push(("Allow".into(), allow.into()));
    res
}

fn cors_preflight(origin: &str, methods: &str) -> OAuthResponse {
    let mut extra_headers = vec![
        ("Access-Control-Allow-Origin".into(), origin.into()),
        ("Access-Control-Allow-Methods".into(), methods.into()),
        (
            "Access-Control-Allow-Headers".into(),
            "Content-Type, Authorization".into(),
        ),
        ("Access-Control-Max-Age".into(), "600".into()),
    ];
    if origin != "*" {
        extra_headers.push(("Vary".into(), "Origin".into()));
    }
    OAuthResponse {
        status: 204,
        reason: "No Content",
        content_type: "text/plain; charset=utf-8",
        body: Vec::new(),
        location: None,
        extra_headers,
    }
}

fn add_token_cors(res: &mut OAuthResponse) {
    res.extra_headers
        .push(("Access-Control-Allow-Origin".into(), CHATGPT_ORIGIN.into()));
    res.extra_headers.push(("Vary".into(), "Origin".into()));
}

// ---------------------------------------------------------------------------------------------
// Crypto, encoding, and form/query parsing helpers
// ---------------------------------------------------------------------------------------------

fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut out = String::with_capacity(64);
    for b in digest {
        let _ = write!(out, "{b:02x}");
    }
    out
}

fn ct_eq_str(a: &str, b: &str) -> bool {
    a.len() == b.len() && bool::from(a.as_bytes().ct_eq(b.as_bytes()))
}

fn base64url_no_pad(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    let mut chunks = bytes.chunks_exact(3);
    for chunk in chunks.by_ref() {
        let n = ((chunk[0] as u32) << 16) | ((chunk[1] as u32) << 8) | (chunk[2] as u32);
        out.push(TABLE[((n >> 18) & 0x3f) as usize] as char);
        out.push(TABLE[((n >> 12) & 0x3f) as usize] as char);
        out.push(TABLE[((n >> 6) & 0x3f) as usize] as char);
        out.push(TABLE[(n & 0x3f) as usize] as char);
    }
    match chunks.remainder() {
        [a] => {
            let n = (*a as u32) << 16;
            out.push(TABLE[((n >> 18) & 0x3f) as usize] as char);
            out.push(TABLE[((n >> 12) & 0x3f) as usize] as char);
        }
        [a, b] => {
            let n = ((*a as u32) << 16) | ((*b as u32) << 8);
            out.push(TABLE[((n >> 18) & 0x3f) as usize] as char);
            out.push(TABLE[((n >> 12) & 0x3f) as usize] as char);
            out.push(TABLE[((n >> 6) & 0x3f) as usize] as char);
        }
        _ => {}
    }
    out
}

fn percent_decode_form(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'+' => {
                out.push(b' ');
                i += 1;
            }
            b'%' if i + 2 < bytes.len() => {
                if let (Some(hi), Some(lo)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2])) {
                    out.push((hi << 4) | lo);
                    i += 3;
                } else {
                    out.push(b'%');
                    i += 1;
                }
            }
            b => {
                out.push(b);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn percent_encode(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for &b in input.as_bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            let _ = write!(out, "%{b:02X}");
        }
    }
    out
}

fn parse_form_urlencoded_strict(input: &str) -> Result<HashMap<String, String>, ()> {
    let mut map = HashMap::new();
    for part in input.split('&') {
        if part.is_empty() {
            continue;
        }
        let (k, v) = part.split_once('=').unwrap_or((part, ""));
        let key = percent_decode_form(k);
        let val = percent_decode_form(v);
        if map.insert(key, val).is_some() {
            return Err(());
        }
    }
    Ok(map)
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
}

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    const TEST_ISSUER: &str = "https://clanker-box.tail1234.ts.net";
    const TEST_REDIRECT: &str = "https://chatgpt.com/connector_platform_oauth_redirect";
    const TEST_CONTACT: &str = "dots-agent-0001";
    const TEST_VERIFIER: &str = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
    // RFC 7636 Appendix B expected S256 challenge for TEST_VERIFIER:
    const TEST_CHALLENGE: &str = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";

    struct TempPeopleDir(PathBuf);

    impl TempPeopleDir {
        fn new() -> Self {
            let suffix = random_hex(8).unwrap();
            let path = std::env::temp_dir().join(format!("clanker-oauth-test-{suffix}"));
            fs::create_dir_all(&path).unwrap();
            Self(path)
        }

        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TempPeopleDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn write_pairing_code(people_dir: &Path, raw_code: &str, contact_id: &str, expires_at: i64) {
        let normalized = normalize_pairing_code(raw_code);
        let digest = sha256_hex(normalized.as_bytes());
        let doc = json!({
            "codes": [{
                "codeSha256": digest,
                "contactId": contact_id,
                "expiresAt": expires_at,
            }]
        });
        fs::write(
            people_dir.join(PAIRING_FILE),
            serde_json::to_vec_pretty(&doc).unwrap(),
        )
        .unwrap();
    }

    fn register_client(people_dir: &Path, redirect_uri: &str, now: i64) -> String {
        let body = serde_json::to_vec(&json!({
            "redirect_uris": [redirect_uri],
            "client_name": "ChatGPT",
        }))
        .unwrap();
        let req = OAuthRequest {
            method: "POST",
            path: "/oauth/register",
            query: "",
            body: &body,
            content_type: Some("application/json"),
        };
        let res = handle_at(&req, people_dir, TEST_ISSUER, now).unwrap();
        assert_eq!(res.status, 201);
        let parsed: Value = serde_json::from_slice(&res.body).unwrap();
        assert_eq!(parsed["token_endpoint_auth_method"], "none");
        assert_eq!(parsed["client_name"], "ChatGPT");
        let client_id = parsed["client_id"].as_str().unwrap().to_owned();
        assert!(client_id.starts_with("cc_"));
        client_id
    }

    fn authorize_query(
        client_id: &str,
        redirect_uri: &str,
        challenge: &str,
        state: &str,
        resource: Option<&str>,
    ) -> String {
        let mut q = format!(
            "response_type=code&client_id={}&redirect_uri={}&code_challenge={}&code_challenge_method=S256&state={}&scope=clanker",
            percent_encode(client_id),
            percent_encode(redirect_uri),
            percent_encode(challenge),
            percent_encode(state),
        );
        if let Some(r) = resource {
            let _ = write!(q, "&resource={}", percent_encode(r));
        }
        q
    }

    fn extract_header<'a>(res: &'a OAuthResponse, name: &str) -> Option<&'a str> {
        res.extra_headers
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.as_str())
    }

    fn extract_redirect_query(location: &str) -> HashMap<String, String> {
        let (_, query) = location.split_once('?').expect("redirect has query");
        parse_form_urlencoded_strict(query).unwrap()
    }

    #[test]
    fn helpers_rfc7636_and_percent_decode() {
        let challenge = base64url_no_pad(&Sha256::digest(TEST_VERIFIER.as_bytes()));
        assert_eq!(challenge, TEST_CHALLENGE);
        assert_eq!(
            percent_decode_form("hello+world%21%20%2Ftest"),
            "hello world! /test"
        );
        assert_eq!(
            www_authenticate(TEST_ISSUER),
            format!(
                r#"Bearer resource_metadata="{TEST_ISSUER}/.well-known/oauth-protected-resource""#
            )
        );
    }

    #[test]
    fn non_oauth_paths_return_none() {
        let dir = TempPeopleDir::new();
        for path in ["/mcp", "/health", "/unknown", "/oauth/other"] {
            let req = OAuthRequest {
                method: "GET",
                path,
                query: "",
                body: b"",
                content_type: None,
            };
            assert!(handle(&req, dir.path(), TEST_ISSUER).is_none());
        }
    }

    #[test]
    fn metadata_shapes_and_no_cimd() {
        let dir = TempPeopleDir::new();

        for path in [
            "/.well-known/oauth-protected-resource",
            "/.well-known/oauth-protected-resource/mcp",
        ] {
            let req = OAuthRequest {
                method: "GET",
                path,
                query: "",
                body: b"",
                content_type: None,
            };
            let res = handle(&req, dir.path(), TEST_ISSUER).unwrap();
            assert_eq!(res.status, 200);
            let json: Value = serde_json::from_slice(&res.body).unwrap();
            assert_eq!(json["resource"], format!("{TEST_ISSUER}/mcp"));
            assert_eq!(json["authorization_servers"], json!([TEST_ISSUER]));
            assert_eq!(json["scopes_supported"], json!(["clanker"]));
            assert_eq!(json["bearer_methods_supported"], json!(["header"]));
        }

        for path in [
            "/.well-known/oauth-authorization-server",
            "/.well-known/openid-configuration",
        ] {
            let req = OAuthRequest {
                method: "GET",
                path,
                query: "",
                body: b"",
                content_type: None,
            };
            let res = handle(&req, dir.path(), TEST_ISSUER).unwrap();
            assert_eq!(res.status, 200);
            let json: Value = serde_json::from_slice(&res.body).unwrap();
            assert_eq!(json["issuer"], TEST_ISSUER);
            assert_eq!(
                json["authorization_endpoint"],
                format!("{TEST_ISSUER}/oauth/authorize")
            );
            assert_eq!(json["token_endpoint"], format!("{TEST_ISSUER}/oauth/token"));
            assert_eq!(
                json["registration_endpoint"],
                format!("{TEST_ISSUER}/oauth/register")
            );
            assert_eq!(json["response_types_supported"], json!(["code"]));
            assert_eq!(
                json["grant_types_supported"],
                json!(["authorization_code", "refresh_token"])
            );
            assert_eq!(json["code_challenge_methods_supported"], json!(["S256"]));
            assert_eq!(
                json["token_endpoint_auth_methods_supported"],
                json!(["none"])
            );
            assert_eq!(
                json["scopes_supported"],
                json!(["clanker", "offline_access", "openid", "email", "profile"])
            );
            assert_eq!(json["authorization_response_iss_parameter_supported"], true);
            assert!(json.get("client_id_metadata_document_supported").is_none());
        }
    }

    #[test]
    fn a_damaged_store_is_kept_and_an_unreadable_one_is_not_written_over() {
        let dir = TempPeopleDir::new();
        let path = store_path(dir.path());
        fs::create_dir_all(dir.path()).unwrap();
        fs::write(&path, b"{\"clients\": [").unwrap();
        assert!(load_store(dir.path()).access_tokens.is_empty());
        save_store_atomic(dir.path(), &OAuthStore::default()).unwrap();
        let kept: Vec<_> = fs::read_dir(dir.path())
            .unwrap()
            .filter_map(|e| Some(e.ok()?.path()))
            .filter(|p| p.to_string_lossy().contains("oauth.corrupt."))
            .collect();
        assert_eq!(kept.len(), 1);
        assert_eq!(fs::read(&kept[0]).unwrap(), b"{\"clients\": [");

        // A folder in its place cannot be read as a file, on every system.
        fs::remove_file(&path).unwrap();
        fs::create_dir(&path).unwrap();
        assert!(load_store(dir.path()).access_tokens.is_empty());
        assert!(save_store_atomic(dir.path(), &OAuthStore::default()).is_err());
        assert!(path.is_dir());
    }

    #[test]
    fn registration_validation_and_client_cap() {
        let dir = TempPeopleDir::new();
        let now = 1_750_000_000_000;

        // Invalid redirect URIs rejected.
        for bad in [
            "http://example.com/cb",
            "http://localhost.evil.com/cb",
            "http://127.0.0.1.evil.com/cb",
            "https://chatgpt.com/cb#frag",
            "javascript:alert(1)",
            &format!("https://example.com/{}", "a".repeat(520)),
        ] {
            let body = serde_json::to_vec(&json!({ "redirect_uris": [bad] })).unwrap();
            let req = OAuthRequest {
                method: "POST",
                path: "/oauth/register",
                query: "",
                body: &body,
                content_type: Some("application/json"),
            };
            let res = handle_at(&req, dir.path(), TEST_ISSUER, now).unwrap();
            assert_eq!(res.status, 400, "should reject {bad}");
        }

        // Valid localhost and 127.0.0.1 accepted.
        let _ = register_client(dir.path(), "http://localhost:8080/cb", now);
        let _ = register_client(dir.path(), "http://127.0.0.1/cb", now);

        // Cap at 50 clients (drop oldest).
        let mut ids = Vec::new();
        for i in 0..55 {
            ids.push(register_client(
                dir.path(),
                TEST_REDIRECT,
                now + (i as i64) * 1000,
            ));
        }
        let store = load_store(dir.path());
        assert_eq!(store.clients.len(), 50);
        // The earliest client from the loop was evicted.
        assert!(!store.clients.iter().any(|c| c.client_id == ids[0]));
        assert!(store
            .clients
            .iter()
            .any(|c| c.client_id == *ids.last().unwrap()));
    }

    #[test]
    fn full_oauth_flow_pkce_reuse_and_no_raw_secrets_on_disk() {
        let dir = TempPeopleDir::new();
        let t0 = 1_750_000_000_000;
        let resource = format!("{TEST_ISSUER}/mcp");

        // 1. Register client
        let client_id = register_client(dir.path(), TEST_REDIRECT, t0);

        // 2. Bad redirect_uri on GET /oauth/authorize -> 400 HTML (never redirect)
        let bad_q = authorize_query(
            &client_id,
            "https://evil.example/cb",
            TEST_CHALLENGE,
            "st-1",
            Some(&resource),
        );
        let bad_res = handle_at(
            &OAuthRequest {
                method: "GET",
                path: "/oauth/authorize",
                query: &bad_q,
                body: b"",
                content_type: None,
            },
            dir.path(),
            TEST_ISSUER,
            t0,
        )
        .unwrap();
        assert_eq!(bad_res.status, 400);
        assert!(bad_res.location.is_none());
        assert!(bad_res.content_type.starts_with("text/html"));

        // 3. Valid GET /oauth/authorize -> 200 HTML with strict CSP and form fields
        let q = authorize_query(
            &client_id,
            TEST_REDIRECT,
            TEST_CHALLENGE,
            "state+with space",
            Some(&resource),
        );
        let get_res = handle_at(
            &OAuthRequest {
                method: "GET",
                path: "/oauth/authorize",
                query: &q,
                body: b"",
                content_type: None,
            },
            dir.path(),
            TEST_ISSUER,
            t0,
        )
        .unwrap();
        assert_eq!(get_res.status, 200);
        assert_eq!(
            extract_header(&get_res, "Content-Security-Policy"),
            Some(AUTHORIZE_CSP)
        );
        let html = String::from_utf8(get_res.body).unwrap();
        assert!(html.contains("Connect to Clanker Controller"));
        assert!(html.contains("Enter the pairing code shown in Clanker → People → your agent."));
        assert!(html.contains(r#"autocomplete="off""#));
        assert!(html.contains(r#"action="/oauth/authorize""#));
        assert!(html.contains(&client_id));

        // 4. Write pairing code (extension side) and approve via POST /oauth/authorize
        // User types lowercase with dash; extension hashed uppercase without dash.
        let pairing_code = "ab12-cd34";
        write_pairing_code(dir.path(), "AB12CD34", TEST_CONTACT, t0 + 300_000);

        let form_body = format!("{q}&code={}", percent_encode(pairing_code));
        let post_res = handle_at(
            &OAuthRequest {
                method: "POST",
                path: "/oauth/authorize",
                query: "",
                body: form_body.as_bytes(),
                content_type: Some("application/x-www-form-urlencoded"),
            },
            dir.path(),
            TEST_ISSUER,
            t0 + 1000,
        )
        .unwrap();
        assert_eq!(post_res.status, 302);
        let loc = post_res.location.expect("302 must carry Location");
        assert!(loc.starts_with(&format!("{TEST_REDIRECT}?")));
        let redir_params = extract_redirect_query(&loc);
        assert_eq!(
            redir_params.get("state").map(String::as_str),
            Some("state+with space")
        );
        assert_eq!(
            redir_params.get("iss").map(String::as_str),
            Some(TEST_ISSUER)
        );
        let auth_code = redir_params.get("code").unwrap().clone();
        assert_eq!(auth_code.len(), 64);

        // Reusing the same pairing code must fail (single-use).
        let replay_pairing = handle_at(
            &OAuthRequest {
                method: "POST",
                path: "/oauth/authorize",
                query: "",
                body: form_body.as_bytes(),
                content_type: Some("application/x-www-form-urlencoded"),
            },
            dir.path(),
            TEST_ISSUER,
            t0 + 2000,
        )
        .unwrap();
        assert_eq!(replay_pairing.status, 400);
        assert!(replay_pairing.location.is_none());

        // 5. Wrong PKCE verifier fails
        let wrong_verifier_body = format!(
            "grant_type=authorization_code&code={}&redirect_uri={}&client_id={}&code_verifier={}&resource={}",
            auth_code,
            percent_encode(TEST_REDIRECT),
            percent_encode(&client_id),
            "wrong_verifier_that_is_at_least_43_characters_long_0000",
            percent_encode(&resource),
        );
        let wrong_pkce = handle_at(
            &OAuthRequest {
                method: "POST",
                path: "/oauth/token",
                query: "",
                body: wrong_verifier_body.as_bytes(),
                content_type: Some("application/x-www-form-urlencoded"),
            },
            dir.path(),
            TEST_ISSUER,
            t0 + 3000,
        )
        .unwrap();
        assert_eq!(wrong_pkce.status, 400);
        assert_eq!(
            extract_header(&wrong_pkce, "Access-Control-Allow-Origin"),
            Some(CHATGPT_ORIGIN)
        );
        let err_json: Value = serde_json::from_slice(&wrong_pkce.body).unwrap();
        assert_eq!(err_json["error"], "invalid_grant");

        // 6. Correct PKCE verifier succeeds
        let token_body = format!(
            "grant_type=authorization_code&code={}&redirect_uri={}&client_id={}&code_verifier={}&resource={}",
            auth_code,
            percent_encode(TEST_REDIRECT),
            percent_encode(&client_id),
            TEST_VERIFIER,
            percent_encode(&resource),
        );
        let tok_res = handle_at(
            &OAuthRequest {
                method: "POST",
                path: "/oauth/token",
                query: "",
                body: token_body.as_bytes(),
                content_type: Some("application/x-www-form-urlencoded"),
            },
            dir.path(),
            TEST_ISSUER,
            t0 + 4000,
        )
        .unwrap();
        assert_eq!(tok_res.status, 200);
        assert_eq!(extract_header(&tok_res, "Cache-Control"), Some("no-store"));
        assert_eq!(
            extract_header(&tok_res, "Access-Control-Allow-Origin"),
            Some(CHATGPT_ORIGIN)
        );
        let tok_json: Value = serde_json::from_slice(&tok_res.body).unwrap();
        let access_token = tok_json["access_token"].as_str().unwrap().to_owned();
        let refresh_token = tok_json["refresh_token"].as_str().unwrap().to_owned();
        assert_eq!(tok_json["token_type"], "Bearer");
        assert_eq!(tok_json["expires_in"], 2_592_000);
        assert_eq!(tok_json["scope"], "clanker");

        // 7. authenticate_access_token returns contactId while valid, None after expiry
        assert_eq!(
            authenticate_access_token_at(dir.path(), &access_token, t0 + 5000).as_deref(),
            Some(TEST_CONTACT)
        );
        assert_eq!(
            authenticate_access_token_at(
                dir.path(),
                &access_token,
                t0 + 4000 + ACCESS_TOKEN_TTL_MS + 1
            ),
            None
        );

        // 8. Authorization code reuse fails
        let reuse_res = handle_at(
            &OAuthRequest {
                method: "POST",
                path: "/oauth/token",
                query: "",
                body: token_body.as_bytes(),
                content_type: Some("application/x-www-form-urlencoded"),
            },
            dir.path(),
            TEST_ISSUER,
            t0 + 5000,
        )
        .unwrap();
        assert_eq!(reuse_res.status, 400);
        let reuse_json: Value = serde_json::from_slice(&reuse_res.body).unwrap();
        assert_eq!(reuse_json["error"], "invalid_grant");

        // 9. Verify oauth.json never stores raw secrets (and has 0600 permissions on Unix)
        let raw_store = fs::read_to_string(store_path(dir.path())).unwrap();
        assert!(!raw_store.contains("AB12CD34"));
        assert!(!raw_store.contains(pairing_code));
        assert!(!raw_store.contains(&auth_code));
        assert!(!raw_store.contains(&access_token));
        assert!(!raw_store.contains(&refresh_token));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(store_path(dir.path()))
                .unwrap()
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(mode, 0o600);
        }
    }

    #[test]
    fn refresh_rotation_and_60s_grace_window() {
        let dir = TempPeopleDir::new();
        let t0 = 1_750_000_000_000;

        let client_id = register_client(dir.path(), TEST_REDIRECT, t0);
        write_pairing_code(dir.path(), "WXYZ-1234", TEST_CONTACT, t0 + 300_000);

        let q = authorize_query(&client_id, TEST_REDIRECT, TEST_CHALLENGE, "s1", None);
        let form = format!("{q}&code=wxyz1234");
        let auth_res = handle_at(
            &OAuthRequest {
                method: "POST",
                path: "/oauth/authorize",
                query: "",
                body: form.as_bytes(),
                content_type: Some("application/x-www-form-urlencoded"),
            },
            dir.path(),
            TEST_ISSUER,
            t0 + 1000,
        )
        .unwrap();
        let code = extract_redirect_query(auth_res.location.as_deref().unwrap())
            .remove("code")
            .unwrap();

        let ex_body = format!(
            "grant_type=authorization_code&code={code}&redirect_uri={}&client_id={}&code_verifier={TEST_VERIFIER}",
            percent_encode(TEST_REDIRECT),
            percent_encode(&client_id),
        );
        let tok1 = handle_at(
            &OAuthRequest {
                method: "POST",
                path: "/oauth/token",
                query: "",
                body: ex_body.as_bytes(),
                content_type: Some("application/x-www-form-urlencoded"),
            },
            dir.path(),
            TEST_ISSUER,
            t0 + 2000,
        )
        .unwrap();
        assert_eq!(tok1.status, 200);
        let tok1_json: Value = serde_json::from_slice(&tok1.body).unwrap();
        let rt1 = tok1_json["refresh_token"].as_str().unwrap().to_owned();

        // First refresh at t0 + 10_000 rotates to rt2 and starts a 60s grace window on rt1.
        let r1_body = format!(
            "grant_type=refresh_token&refresh_token={}&client_id={}",
            percent_encode(&rt1),
            percent_encode(&client_id),
        );
        let tok2 = handle_at(
            &OAuthRequest {
                method: "POST",
                path: "/oauth/token",
                query: "",
                body: r1_body.as_bytes(),
                content_type: Some("application/x-www-form-urlencoded"),
            },
            dir.path(),
            TEST_ISSUER,
            t0 + 10_000,
        )
        .unwrap();
        assert_eq!(tok2.status, 200);
        let tok2_json: Value = serde_json::from_slice(&tok2.body).unwrap();
        let at2 = tok2_json["access_token"].as_str().unwrap().to_owned();
        let rt2 = tok2_json["refresh_token"].as_str().unwrap().to_owned();
        assert_ne!(rt1, rt2);
        assert_eq!(
            authenticate_access_token_at(dir.path(), &at2, t0 + 11_000).as_deref(),
            Some(TEST_CONTACT)
        );

        // Concurrent refresh with old rt1 30s later (inside 60s grace) still succeeds.
        let tok_grace = handle_at(
            &OAuthRequest {
                method: "POST",
                path: "/oauth/token",
                query: "",
                body: r1_body.as_bytes(),
                content_type: Some("application/x-www-form-urlencoded"),
            },
            dir.path(),
            TEST_ISSUER,
            t0 + 40_000,
        )
        .unwrap();
        assert_eq!(tok_grace.status, 200);

        // Using old rt1 at +61s (past grace window, even though a grace call happened at +30s) fails.
        let tok_expired = handle_at(
            &OAuthRequest {
                method: "POST",
                path: "/oauth/token",
                query: "",
                body: r1_body.as_bytes(),
                content_type: Some("application/x-www-form-urlencoded"),
            },
            dir.path(),
            TEST_ISSUER,
            t0 + 71_000,
        )
        .unwrap();
        assert_eq!(tok_expired.status, 400);
        let err: Value = serde_json::from_slice(&tok_expired.body).unwrap();
        assert_eq!(err["error"], "invalid_grant");

        // The rotated rt2 still works cleanly.
        let r2_body = format!(
            "grant_type=refresh_token&refresh_token={}&client_id={}",
            percent_encode(&rt2),
            percent_encode(&client_id),
        );
        let tok3 = handle_at(
            &OAuthRequest {
                method: "POST",
                path: "/oauth/token",
                query: "",
                body: r2_body.as_bytes(),
                content_type: Some("application/x-www-form-urlencoded"),
            },
            dir.path(),
            TEST_ISSUER,
            t0 + 72_000,
        )
        .unwrap();
        assert_eq!(tok3.status, 200);
    }

    #[test]
    fn pairing_code_rate_limit_and_window_reset() {
        let dir = TempPeopleDir::new();
        let t0 = 1_750_000_000_000;
        let client_id = register_client(dir.path(), TEST_REDIRECT, t0);
        write_pairing_code(dir.path(), "GOOD-CODE", TEST_CONTACT, t0 + 900_000);

        let q = authorize_query(&client_id, TEST_REDIRECT, TEST_CHALLENGE, "s-rl", None);
        let wrong_form = format!("{q}&code=BAD0-0000");

        // 5 wrong attempts re-render the form with an error.
        for i in 0..5 {
            let res = handle_at(
                &OAuthRequest {
                    method: "POST",
                    path: "/oauth/authorize",
                    query: "",
                    body: wrong_form.as_bytes(),
                    content_type: Some("application/x-www-form-urlencoded"),
                },
                dir.path(),
                TEST_ISSUER,
                t0 + i * 1000,
            )
            .unwrap();
            assert_eq!(res.status, 400);
            let html = String::from_utf8(res.body).unwrap();
            assert!(html.contains("Invalid or expired pairing code"));
        }

        // 6th attempt within 10 minutes is refused with 429 even with the right code.
        let good_form = format!("{q}&code=GOOD-CODE");
        let limited = handle_at(
            &OAuthRequest {
                method: "POST",
                path: "/oauth/authorize",
                query: "",
                body: good_form.as_bytes(),
                content_type: Some("application/x-www-form-urlencoded"),
            },
            dir.path(),
            TEST_ISSUER,
            t0 + 10_000,
        )
        .unwrap();
        assert_eq!(limited.status, 429);

        // After 10 minutes, the client can pair again.
        let allowed = handle_at(
            &OAuthRequest {
                method: "POST",
                path: "/oauth/authorize",
                query: "",
                body: good_form.as_bytes(),
                content_type: Some("application/x-www-form-urlencoded"),
            },
            dir.path(),
            TEST_ISSUER,
            t0 + PAIRING_RATE_LIMIT_WINDOW_MS + 10_000,
        )
        .unwrap();
        assert_eq!(allowed.status, 302);
    }

    #[test]
    fn revoke_contact_drops_all_grants_only_for_that_contact() {
        let dir = TempPeopleDir::new();
        let t0 = 1_750_000_000_000;
        let redirect_with_query = "https://chatgpt.com/cb?existing=1";
        let client_id = register_client(dir.path(), redirect_with_query, t0);

        let issue_for = |contact: &str, pairing: &str, now: i64| -> (String, String) {
            write_pairing_code(dir.path(), pairing, contact, now + 300_000);
            let q = authorize_query(&client_id, redirect_with_query, TEST_CHALLENGE, "s", None);
            let form = format!("{q}&code={pairing}");
            let auth = handle_at(
                &OAuthRequest {
                    method: "POST",
                    path: "/oauth/authorize",
                    query: "",
                    body: form.as_bytes(),
                    content_type: Some("application/x-www-form-urlencoded"),
                },
                dir.path(),
                TEST_ISSUER,
                now,
            )
            .unwrap();
            assert_eq!(auth.status, 302);
            let loc = auth.location.unwrap();
            // Existing query param preserved with '&' separator.
            assert!(loc.starts_with("https://chatgpt.com/cb?existing=1&code="));
            let code = extract_redirect_query(&loc).remove("code").unwrap();
            let ex = format!(
                "grant_type=authorization_code&code={code}&redirect_uri={}&client_id={}&code_verifier={TEST_VERIFIER}",
                percent_encode(redirect_with_query),
                percent_encode(&client_id),
            );
            let tok = handle_at(
                &OAuthRequest {
                    method: "POST",
                    path: "/oauth/token",
                    query: "",
                    body: ex.as_bytes(),
                    content_type: Some("application/x-www-form-urlencoded"),
                },
                dir.path(),
                TEST_ISSUER,
                now + 1000,
            )
            .unwrap();
            assert_eq!(tok.status, 200);
            let v: Value = serde_json::from_slice(&tok.body).unwrap();
            (
                v["access_token"].as_str().unwrap().to_owned(),
                v["refresh_token"].as_str().unwrap().to_owned(),
            )
        };

        let (at_a, rt_a) = issue_for("contact-alpha", "AAAA-1111", t0 + 1000);
        let (at_b, _rt_b) = issue_for("contact-beta", "BBBB-2222", t0 + 5000);

        assert_eq!(
            authenticate_access_token_at(dir.path(), &at_a, t0 + 10_000).as_deref(),
            Some("contact-alpha")
        );
        assert_eq!(
            authenticate_access_token_at(dir.path(), &at_b, t0 + 10_000).as_deref(),
            Some("contact-beta")
        );

        revoke_contact_at(dir.path(), "contact-alpha", t0 + 11_000);

        // contact-alpha's access token AND refresh token are revoked.
        assert_eq!(
            authenticate_access_token_at(dir.path(), &at_a, t0 + 12_000),
            None
        );
        let r_body = format!(
            "grant_type=refresh_token&refresh_token={}&client_id={}",
            percent_encode(&rt_a),
            percent_encode(&client_id),
        );
        let r_res = handle_at(
            &OAuthRequest {
                method: "POST",
                path: "/oauth/token",
                query: "",
                body: r_body.as_bytes(),
                content_type: Some("application/x-www-form-urlencoded"),
            },
            dir.path(),
            TEST_ISSUER,
            t0 + 12_000,
        )
        .unwrap();
        assert_eq!(r_res.status, 400);

        // contact-beta is unaffected.
        assert_eq!(
            authenticate_access_token_at(dir.path(), &at_b, t0 + 12_000).as_deref(),
            Some("contact-beta")
        );
    }
}
