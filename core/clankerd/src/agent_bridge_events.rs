//! MCP Events for the agent bridge: wakes a subscribed agent (an OpenAI Dot) within seconds when Clanker
//! leaves it something, instead of waiting for its hourly check.
//!
//! Follows OpenAI's MCP Events profile (developers.openai.com/plugins/build/mcp-events, read 2026-12-16):
//! `events` capability, `events/list|subscribe|unsubscribe`, a signed verification POST to the subscriber's
//! callback before a subscription is saved, then one Standard Webhooks–signed POST per event
//! (`webhook-id`, `webhook-timestamp`, `webhook-signature: v1,<base64 HMAC-SHA256(id.ts.body)>`,
//! `X-MCP-Subscription-Id`). Bodies carry only a pointer; the agent reads the items with
//! `clanker_check_messages`, so a lost or empty event costs nothing.
//!
//! Outbound HTTPS goes through `curl` (bundled with Windows 10+ and every Linux distribution) so clankerd
//! keeps no TLS stack of its own. Callback hosts must resolve to public addresses; the resolved address is
//! pinned with `--resolve`, and redirects are refused.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Write;
use std::net::{IpAddr, ToSocketAddrs};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;
use std::time::Duration;

use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;

use crate::agent_bridge::{now_ms, read_events};
use crate::agent_bridge_work::outbox;
use crate::auth::random_hex;

pub(crate) const EVENT_NAME: &str = "clanker.inbox";
const DEFAULT_TTL_MS: i64 = 24 * 3600 * 1000;
const MAX_TTL_MS: i64 = 7 * 24 * 3600 * 1000;
const MIN_TTL_MS: i64 = 3600 * 1000;
const MAX_SUBS_PER_AGENT: usize = 10;
const MAX_NOTIFIED: usize = 1000;
const POST_TIMEOUT_S: &str = "10";
const RETRY_DELAYS_MS: [i64; 6] = [5_000, 15_000, 45_000, 120_000, 300_000, 900_000];
/// JSON-RPC error for a failed callback check (OpenAI: `CallbackEndpointError`).
pub(crate) const CALLBACK_ERROR: i64 = -32015;

static STORE_LOCK: Mutex<()> = Mutex::new(());

// ---------------------------------------------------------------------------------------------
// base64, HMAC-SHA256, time
// ---------------------------------------------------------------------------------------------

const B64: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

pub(crate) fn b64_encode(data: &[u8]) -> String {
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    for chunk in data.chunks(3) {
        let n = (u32::from(chunk[0]) << 16)
            | (u32::from(*chunk.get(1).unwrap_or(&0)) << 8)
            | u32::from(*chunk.get(2).unwrap_or(&0));
        for i in 0..4 {
            if i <= chunk.len() {
                out.push(B64[((n >> (18 - 6 * i)) & 63) as usize] as char);
            } else {
                out.push('=');
            }
        }
    }
    out
}

pub(crate) fn b64_decode(text: &str) -> Option<Vec<u8>> {
    let text = text.trim_end_matches('=');
    let mut out = Vec::with_capacity(text.len() * 3 / 4);
    let (mut acc, mut bits) = (0u32, 0u32);
    for c in text.bytes() {
        let v = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' | b'-' => 62,
            b'/' | b'_' => 63,
            _ => return None,
        };
        acc = (acc << 6) | u32::from(v);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
            acc &= (1 << bits) - 1;
        }
    }
    Some(out)
}

pub(crate) fn hmac_sha256(key: &[u8], msg: &[u8]) -> [u8; 32] {
    let mut k = [0u8; 64];
    if key.len() > 64 {
        k[..32].copy_from_slice(&Sha256::digest(key));
    } else {
        k[..key.len()].copy_from_slice(key);
    }
    let mut inner = Sha256::new();
    inner.update(k.map(|b| b ^ 0x36));
    inner.update(msg);
    let mut outer = Sha256::new();
    outer.update(k.map(|b| b ^ 0x5c));
    outer.update(inner.finalize());
    outer.finalize().into()
}

/// `v1,<base64>` over `{id}.{timestamp}.{body}` (Standard Webhooks).
pub(crate) fn sign(secret: &[u8], id: &str, ts: i64, body: &[u8]) -> String {
    let mut msg = format!("{id}.{ts}.").into_bytes();
    msg.extend_from_slice(body);
    format!("v1,{}", b64_encode(&hmac_sha256(secret, &msg)))
}

/// RFC 3339 UTC from milliseconds since the epoch.
pub(crate) fn iso(ms: i64) -> String {
    let secs = ms.div_euclid(1000);
    let (days, rem) = (secs.div_euclid(86_400), secs.rem_euclid(86_400));
    // Howard Hinnant's civil_from_days.
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!(
        "{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z",
        rem / 3600,
        rem % 3600 / 60,
        rem % 60
    )
}

// ---------------------------------------------------------------------------------------------
// Store: <people>/events/<contactId>.json (daemon-owned, 0600: it holds the signing secrets)
// ---------------------------------------------------------------------------------------------

fn store_path(dir: &Path, contact: &str) -> PathBuf {
    dir.join("events").join(format!("{contact}.json"))
}

fn load(dir: &Path, contact: &str) -> Value {
    fs::read(store_path(dir, contact))
        .ok()
        .and_then(|raw| serde_json::from_slice::<Value>(&raw).ok())
        .filter(Value::is_object)
        .unwrap_or_else(|| json!({ "subscriptions": [], "notified": [] }))
}

fn save(dir: &Path, contact: &str, value: &Value) -> Result<(), String> {
    let path = store_path(dir, contact);
    let parent = path.parent().ok_or("bad store path")?;
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let tmp = parent.join(format!(".{contact}.{}.tmp", std::process::id()));
    let mut opts = fs::OpenOptions::new();
    opts.create(true).write(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut f = opts.open(&tmp).map_err(|e| e.to_string())?;
    f.write_all(&serde_json::to_vec_pretty(value).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())?;
    drop(f);
    fs::rename(&tmp, &path).map_err(|e| e.to_string())
}

fn subs(store: &Value) -> Vec<Value> {
    store
        .get("subscriptions")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
}

// ---------------------------------------------------------------------------------------------
// JSON-RPC methods
// ---------------------------------------------------------------------------------------------

pub(crate) fn list() -> Value {
    json!({ "events": [{
        "name": EVENT_NAME,
        "description": "Fires when the developer leaves you something in Clanker: a new task, steering or a cancel for a task, or a message. The payload only says what kind of item is waiting; call clanker_check_messages to read it, then clanker_ack.",
        "delivery": ["webhook"],
        "inputSchema": { "type": "object", "properties": {}, "additionalProperties": false },
        "payloadSchema": {
            "type": "object",
            "properties": {
                "count": { "type": "integer", "description": "Unacknowledged items waiting." },
                "kinds": { "type": "array", "items": { "type": "string", "enum": ["task", "steer", "cancel", "message"] } },
                "taskIds": { "type": "array", "items": { "type": "string" } },
                "next": { "type": "string" },
            },
            "required": ["count", "next"],
        },
    }] })
}

pub(crate) struct RpcFailure {
    pub code: i64,
    pub message: String,
    pub data: Option<Value>,
}

fn invalid(message: &str) -> RpcFailure {
    RpcFailure {
        code: -32602,
        message: message.into(),
        data: None,
    }
}

/// The host, port and resolved public address of an `https://` callback, or why it is refused.
fn check_callback(url: &str) -> Result<(String, u16, Option<IpAddr>), String> {
    let allow_loopback =
        std::env::var("CLANKER_BRIDGE_EVENTS_ALLOW_LOOPBACK").is_ok_and(|v| v == "1");
    let (scheme, rest) = url.split_once("://").ok_or("not a URL")?;
    let https = scheme.eq_ignore_ascii_case("https");
    if !https && !(allow_loopback && scheme.eq_ignore_ascii_case("http")) {
        return Err("the callback must use https".into());
    }
    if url.contains('#') || url.len() > 2048 || url.chars().any(char::is_whitespace) {
        return Err("the callback URL may not contain a fragment or spaces".into());
    }
    let authority = rest.split(['/', '?']).next().unwrap_or("");
    if authority.contains('@') {
        return Err("the callback URL may not contain credentials".into());
    }
    let (host, port) = match authority.rsplit_once(':') {
        Some((h, p)) if !h.ends_with(']') || authority.starts_with('[') => match p.parse::<u16>() {
            Ok(p) => (h.trim_matches(['[', ']']).to_owned(), p),
            Err(_) => (
                authority.trim_matches(['[', ']']).to_owned(),
                if https { 443 } else { 80 },
            ),
        },
        _ => (
            authority.trim_matches(['[', ']']).to_owned(),
            if https { 443 } else { 80 },
        ),
    };
    if host.is_empty() {
        return Err("the callback URL has no host".into());
    }
    if allow_loopback && (host == "127.0.0.1" || host == "localhost") {
        return Ok((host, port, None));
    }
    let addrs: Vec<IpAddr> = (host.as_str(), port)
        .to_socket_addrs()
        .map_err(|_| "the callback host does not resolve")?
        .map(|a| a.ip())
        .collect();
    let public = addrs
        .iter()
        .copied()
        .find(|ip| is_public(*ip))
        .ok_or("the callback host is not a public address")?;
    if addrs.iter().any(|ip| !is_public(*ip)) {
        return Err("the callback host resolves to a non-public address".into());
    }
    Ok((host, port, Some(public)))
}

fn is_public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let o = v4.octets();
            !(v4.is_private()
                || v4.is_loopback()
                || v4.is_link_local()
                || v4.is_unspecified()
                || v4.is_broadcast()
                || v4.is_multicast()
                || v4.is_documentation()
                || o[0] == 0
                || (o[0] == 100 && (64..128).contains(&o[1])) // CGNAT, incl. Tailscale
                || (o[0] == 192 && o[1] == 0 && o[2] == 0)
                || (o[0] == 198 && (18..20).contains(&o[1]))
                || o[0] >= 240)
        }
        IpAddr::V6(v6) => {
            let s = v6.segments();
            if let Some(v4) = v6.to_ipv4_mapped() {
                return is_public(IpAddr::V4(v4));
            }
            !(v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                || (s[0] & 0xfe00) == 0xfc00
                || (s[0] & 0xffc0) == 0xfe80
                || s[0] == 0x2001 && s[1] == 0xdb8)
        }
    }
}

/// POSTs `body` signed with `secret`. Returns the HTTP status and response body.
fn post_signed(
    url: &str,
    secret: &[u8],
    msg_id: &str,
    body: &[u8],
    sub_id: &str,
) -> Result<(u16, String), String> {
    let (host, port, pin) = check_callback(url)?;
    let ts = now_ms() / 1000;
    let signature = sign(secret, msg_id, ts, body);
    let mut cmd = Command::new(if cfg!(windows) { "curl.exe" } else { "curl" });
    cmd.args([
        "-sS",
        "--max-time",
        POST_TIMEOUT_S,
        "--max-redirs",
        "0",
        "--proto",
        "=https,http",
        "-X",
        "POST",
        "--data-binary",
        "@-",
        "-o",
        "-",
        "-w",
        "\n__clanker_status__%{http_code}",
    ])
    .args(["-H", "Content-Type: application/json"])
    .args(["-H", &format!("webhook-id: {msg_id}")])
    .args(["-H", &format!("webhook-timestamp: {ts}")])
    .args(["-H", &format!("webhook-signature: {signature}")])
    .args(["-H", &format!("X-MCP-Subscription-Id: {sub_id}")]);
    if let Some(ip) = pin {
        let ip_text = match ip {
            IpAddr::V6(v6) => format!("[{v6}]"),
            IpAddr::V4(v4) => v4.to_string(),
        };
        cmd.args(["--resolve", &format!("{host}:{port}:{ip_text}")]);
    }
    cmd.arg("--")
        .arg(url)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let mut child = cmd
        .spawn()
        .map_err(|_| "curl is not available".to_owned())?;
    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(body);
    }
    let out = child.wait_with_output().map_err(|e| e.to_string())?;
    let text = String::from_utf8_lossy(&out.stdout).into_owned();
    let (resp, status) = text.rsplit_once("\n__clanker_status__").ok_or_else(|| {
        let err = String::from_utf8_lossy(&out.stderr);
        format!(
            "request failed: {}",
            err.trim().chars().take(200).collect::<String>()
        )
    })?;
    let status: u16 = status.trim().parse().unwrap_or(0);
    if status == 0 {
        return Err("no response".into());
    }
    Ok((status, resp.to_owned()))
}

fn canonical(v: &Value) -> String {
    // serde_json's default map is sorted, so serialisation is canonical for objects.
    serde_json::to_string(v).unwrap_or_default()
}

/// `events/subscribe`: verifies the callback, then saves (or refreshes) the subscription.
pub(crate) fn subscribe(dir: &Path, contact: &str, params: &Value) -> Result<Value, RpcFailure> {
    let name = params.get("name").and_then(Value::as_str).unwrap_or("");
    if name != EVENT_NAME {
        return Err(invalid(&format!("Unknown event: {name}")));
    }
    let arguments = params
        .get("arguments")
        .cloned()
        .filter(|a| !a.is_null())
        .unwrap_or_else(|| json!({}));
    if arguments.as_object().is_none_or(|o| !o.is_empty()) {
        return Err(invalid("clanker.inbox takes no arguments."));
    }
    let delivery = params.get("delivery").cloned().unwrap_or(Value::Null);
    if delivery.get("mode").and_then(Value::as_str) != Some("webhook") {
        return Err(invalid("Only webhook delivery is supported."));
    }
    let url = delivery
        .get("url")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    if let Err(reason) = check_callback(&url) {
        return Err(RpcFailure {
            code: CALLBACK_ERROR,
            message: format!("Callback rejected: {reason}"),
            data: Some(json!({ "reason": "invalid_url" })),
        });
    }
    let secret_text = delivery.get("secret").and_then(Value::as_str).unwrap_or("");
    let secret = secret_text
        .strip_prefix("whsec_")
        .and_then(b64_decode)
        .filter(|k| (24..=64).contains(&k.len()));
    let Some(secret) = secret else {
        return Err(invalid(
            "delivery.secret must be whsec_ followed by base64 of 24 to 64 bytes.",
        ));
    };
    let ttl = match params.get("ttlMs") {
        Some(Value::Null) => MAX_TTL_MS,
        Some(v) => v
            .as_i64()
            .unwrap_or(DEFAULT_TTL_MS)
            .clamp(MIN_TTL_MS, MAX_TTL_MS),
        None => DEFAULT_TTL_MS,
    };
    let digest =
        Sha256::digest(format!("{contact}\0{url}\0{name}\0{}", canonical(&arguments)).as_bytes());
    let id = format!("sub_{}", &crate::agent_bridge::hex(&digest)[..24]);

    let _guard = STORE_LOCK
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let mut store = load(dir, contact);
    let mut list = subs(&store);
    let now = now_ms();
    let existing = list.iter().position(|s| s["id"] == id.as_str());
    let verified_recently = existing.is_some_and(|i| {
        list[i]["secret"].as_str() == Some(secret_text)
            && list[i]["verifiedAt"]
                .as_i64()
                .is_some_and(|t| now - t < 3600 * 1000)
    });
    if !verified_recently {
        let challenge = random_hex(24).map_err(|_| invalid("Could not create a challenge."))?;
        let body = serde_json::to_vec(&json!({ "type": "verification", "challenge": challenge }))
            .unwrap_or_default();
        let msg_id = format!("msg_verification_{}", random_hex(12).unwrap_or_default());
        let failure = |reason: &str| RpcFailure {
            code: CALLBACK_ERROR,
            message: "Callback verification failed".into(),
            data: Some(json!({ "reason": reason })),
        };
        let (status, resp) = post_signed(&url, &secret, &msg_id, &body, &id).map_err(|e| {
            failure(if e.contains("timed out") || e.contains("no response") {
                "timeout"
            } else {
                "unreachable"
            })
        })?;
        if !(200..300).contains(&status) {
            return Err(failure("challenge_failed"));
        }
        let echoed = serde_json::from_str::<Value>(&resp)
            .ok()
            .and_then(|v| {
                v.get("challenge")
                    .and_then(Value::as_str)
                    .map(ToOwned::to_owned)
            })
            .unwrap_or_default();
        if !(echoed.len() == challenge.len()
            && bool::from(echoed.as_bytes().ct_eq(challenge.as_bytes())))
        {
            return Err(failure("challenge_failed"));
        }
    }
    let refresh_before = now + ttl;
    let entry = json!({
        "id": id, "name": name, "arguments": arguments, "url": url, "secret": secret_text,
        "createdAt": existing.map_or(json!(now), |i| list[i]["createdAt"].clone()),
        "verifiedAt": if verified_recently { existing.map_or(json!(now), |i| list[i]["verifiedAt"].clone()) } else { json!(now) },
        "refreshBefore": refresh_before,
    });
    match existing {
        Some(i) => list[i] = entry,
        None => {
            list.push(entry);
            while list.len() > MAX_SUBS_PER_AGENT {
                list.remove(0);
            }
        }
    }
    if existing.is_none() {
        // Items already waiting count as notified: the subscription is for what comes next.
        let events = read_events(dir, contact);
        let pending: Vec<Value> = outbox(&events, &[])
            .iter()
            .map(|i| i["eventId"].clone())
            .collect();
        let mut notified = store
            .get("notified")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        notified.extend(pending);
        store["notified"] = json!(notified);
    }
    store["subscriptions"] = json!(list);
    save(dir, contact, &store).map_err(|_| invalid("Could not save the subscription."))?;
    Ok(
        json!({ "id": id, "refreshBefore": iso(refresh_before), "cursor": null, "truncated": false }),
    )
}

/// `events/unsubscribe`: idempotent; matches by name, arguments and URL (or by `id`).
pub(crate) fn unsubscribe(dir: &Path, contact: &str, params: &Value) -> Value {
    let url = params.pointer("/delivery/url").and_then(Value::as_str);
    let id = params
        .get("id")
        .or_else(|| params.get("subscriptionId"))
        .and_then(Value::as_str);
    let _guard = STORE_LOCK
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let mut store = load(dir, contact);
    let before = subs(&store);
    let kept: Vec<Value> = before
        .iter()
        .filter(|s| {
            !(id.is_some_and(|i| s["id"] == i)
                || url.is_some_and(|u| {
                    s["url"] == u && s["name"] == params.get("name").cloned().unwrap_or(Value::Null)
                }))
        })
        .cloned()
        .collect();
    if kept.len() != before.len() {
        store["subscriptions"] = json!(kept);
        let _ = save(dir, contact, &store);
    }
    json!({})
}

/// Drop every subscription of a contact (disconnect).
/// Removes the subscription stores of contacts not in `keep`.
pub fn retain_contacts(dir: &Path, keep: &[String]) {
    let Ok(entries) = fs::read_dir(dir.join("events")) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(contact) = name.to_str().and_then(|n| n.strip_suffix(".json")) else {
            continue;
        };
        if !keep.iter().any(|k| k == contact) {
            forget(dir, contact);
        }
    }
}

pub fn forget(dir: &Path, contact: &str) {
    let _guard = STORE_LOCK
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let _ = fs::remove_file(store_path(dir, contact));
}

// ---------------------------------------------------------------------------------------------
// Delivery
// ---------------------------------------------------------------------------------------------

/// Retry bookkeeping kept in memory: (contact, subscription) -> (attempts, next try at).
#[derive(Default)]
pub(crate) struct Deliveries {
    retry: HashMap<(String, String), (usize, i64)>,
}

/// One pass: for each agent with live subscriptions and unacknowledged items it was not told about yet,
/// send one event naming them all (coalesced: ChatGPT caps event-triggered runs per hour).
pub(crate) fn deliver_pending(
    dir: &Path,
    agents: &[(String, Vec<String>)],
    state: &mut Deliveries,
) {
    for (contact, visible) in agents {
        let store = {
            let _guard = STORE_LOCK
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            load(dir, contact)
        };
        let now = now_ms();
        let live: Vec<Value> = subs(&store)
            .into_iter()
            .filter(|s| s["refreshBefore"].as_i64().is_some_and(|t| t > now))
            .collect();
        if live.is_empty() {
            continue;
        }
        let notified: HashSet<String> = store
            .get("notified")
            .and_then(Value::as_array)
            .map(|a| {
                a.iter()
                    .filter_map(Value::as_str)
                    .map(ToOwned::to_owned)
                    .collect()
            })
            .unwrap_or_default();
        let events = read_events(dir, contact);
        let waiting = outbox(&events, visible);
        let fresh: Vec<&Value> = waiting
            .iter()
            .filter(|i| {
                i["eventId"]
                    .as_str()
                    .is_some_and(|id| !notified.contains(id))
            })
            .collect();
        if fresh.is_empty() {
            continue;
        }
        let newest = fresh
            .last()
            .and_then(|i| i["eventId"].as_str())
            .unwrap_or("x");
        let mut kinds: Vec<&str> = fresh.iter().filter_map(|i| i["kind"].as_str()).collect();
        kinds.dedup();
        let task_ids: Vec<&str> = fresh.iter().filter_map(|i| i["taskId"].as_str()).collect();
        let body = serde_json::to_vec(&json!({
            "eventId": format!("evt_{newest}"),
            "name": EVENT_NAME,
            "timestamp": iso(now),
            "data": { "count": waiting.len(), "kinds": kinds, "taskIds": task_ids,
                "next": "Call clanker_check_messages to read the waiting items, act on them, then clanker_ack their eventIds." },
            "cursor": null,
        }))
        .unwrap_or_default();
        let mut all_done = true;
        let mut gone: Vec<String> = Vec::new();
        for sub in &live {
            let sub_id = sub["id"].as_str().unwrap_or("").to_owned();
            let key = (contact.clone(), sub_id.clone());
            let (attempts, next_at) = state.retry.get(&key).copied().unwrap_or((0, 0));
            if next_at > now {
                all_done = false;
                continue;
            }
            let secret = sub["secret"]
                .as_str()
                .and_then(|s| s.strip_prefix("whsec_"))
                .and_then(b64_decode)
                .unwrap_or_default();
            let outcome = post_signed(
                sub["url"].as_str().unwrap_or(""),
                &secret,
                &format!("evt_{newest}"),
                &body,
                &sub_id,
            );
            match outcome {
                Ok((status, _)) if (200..300).contains(&status) || status == 413 => {
                    state.retry.remove(&key);
                }
                Ok((410, _)) => {
                    state.retry.remove(&key);
                    gone.push(sub_id);
                }
                _ if attempts + 1 >= RETRY_DELAYS_MS.len() => {
                    // Give up on this batch; the agent's scheduled check still finds the items.
                    state.retry.remove(&key);
                }
                _ => {
                    state
                        .retry
                        .insert(key, (attempts + 1, now + RETRY_DELAYS_MS[attempts]));
                    all_done = false;
                }
            }
        }
        if all_done || !gone.is_empty() {
            let _guard = STORE_LOCK
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let mut store = load(dir, contact);
            if all_done {
                let mut list: Vec<Value> = store
                    .get("notified")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();
                list.extend(fresh.iter().map(|i| i["eventId"].clone()));
                let skip = list.len().saturating_sub(MAX_NOTIFIED);
                store["notified"] = json!(list[skip..].to_vec());
            }
            if !gone.is_empty() {
                let kept: Vec<Value> = subs(&store)
                    .into_iter()
                    .filter(|s| !gone.iter().any(|g| s["id"] == g.as_str()))
                    .collect();
                store["subscriptions"] = json!(kept);
            }
            let _ = save(dir, contact, &store);
        }
    }
}

/// How often the bridge looks for something to announce.
pub(crate) const DELIVERY_TICK: Duration = Duration::from_secs(3);

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hmac_matches_rfc4231_case_2() {
        let mac = hmac_sha256(b"Jefe", b"what do ya want for nothing?");
        assert_eq!(
            crate::agent_bridge::hex(&mac),
            "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843"
        );
    }

    #[test]
    fn base64_round_trips_and_standard_webhooks_vector() {
        for data in [&b""[..], b"f", b"fo", b"foo", b"foob", b"fooba", b"foobar"] {
            assert_eq!(b64_decode(&b64_encode(data)).unwrap(), data);
        }
        assert_eq!(b64_encode(b"foobar"), "Zm9vYmFy");
        // Standard Webhooks reference vector (standard-webhooks/standard-webhooks, spec tests).
        let secret = b64_decode(concat!("MfKQ9r8GKYqrTwjU", "PD8ILPZIo2LaLaSw")).unwrap();
        let sig = sign(
            &secret,
            concat!("msg_", "p5jXN8AQM9LWM0D4loKWxJek"),
            1614265330,
            br#"{"test": 2432232314}"#,
        );
        assert_eq!(sig, "v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=");
    }

    #[test]
    fn iso_formats_utc() {
        assert_eq!(iso(0), "1970-01-01T00:00:00Z");
        assert_eq!(iso(1_797_415_408_983), "2026-12-16T10:03:28Z");
    }

    #[test]
    fn callbacks_must_be_public_https() {
        assert!(check_callback("http://example.com/x").is_err());
        assert!(check_callback("https://user:pw@example.com/x").is_err());
        assert!(check_callback("https://example.com/x#frag").is_err());
        assert!(check_callback("https://127.0.0.1/x").is_err());
        assert!(check_callback("https://10.0.0.1/x").is_err());
        assert!(check_callback("https://100.64.0.1/x").is_err());
        assert!(check_callback("https://[::1]/x").is_err());
        assert!(check_callback("https://8.8.8.8/hook").is_ok());
    }

    #[test]
    fn subscribe_rejects_bad_params_without_network() {
        let dir = std::env::temp_dir().join(format!("clanker-events-{}", std::process::id()));
        let c = "00000000-0000-4000-8000-00000000d071";
        let base = json!({ "name": EVENT_NAME, "arguments": {}, "delivery": { "mode": "webhook", "url": "https://8.8.8.8/hook", "secret": "whsec_c2hvcnQ=" } });
        assert_eq!(subscribe(&dir, c, &base).err().unwrap().code, -32602); // secret too short
        let mut wrong = base.clone();
        wrong["name"] = json!("other");
        assert!(subscribe(&dir, c, &wrong).is_err());
        let mut private = base.clone();
        private["delivery"]["url"] = json!("https://192.168.1.2/hook");
        assert_eq!(
            subscribe(&dir, c, &private).err().unwrap().code,
            CALLBACK_ERROR
        );
        assert_eq!(unsubscribe(&dir, c, &json!({ "id": "sub_x" })), json!({}));
    }
}
