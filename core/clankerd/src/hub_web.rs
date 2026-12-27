//! The hub's own web page: which devices may use it, and what each of them may do.
//!
//! Off until the owner turns it on over the SSH link. A device is added with a code that works once.
//! It then holds a key of its own, of which the hub keeps only a hash, so one lost phone is removed
//! without touching the others. The page itself is served by `hub_web_http`.

use std::collections::{BTreeSet, HashMap};
use std::net::{IpAddr, Ipv4Addr, SocketAddr, UdpSocket};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use clanker_core::chat_store::{is_valid_chat_id, write_json_atomic};
use clanker_protocol::RpcError;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;

use crate::auth::random_hex;
use crate::frames::ERR_INVALID_PARAMS;
use crate::hub::lock;
use crate::hub_care::read_or_put_aside;
use crate::hub_channels::HubChannels;
use crate::hub_chats::HubChats;
use crate::hub_code::HubCode;
use crate::hub_web_http::WebServer;
use crate::node_info::ToolCache;
use crate::state::now_unix_ms;

pub const METHOD_HUB_WEB: &str = "clanker/hub.web";
pub const DEFAULT_PORT: u16 = 8377;
const MINUTE: u64 = 60_000;
const OWN_DEVICE_CODE: u64 = 10 * MINUTE;
const GUEST_CODE: u64 = 24 * 60 * MINUTE;
const SEEN_STEP: u64 = 5 * MINUTE;
/// Wrong codes per minute, from everybody together. A code has 50 bits.
const MAX_TRIES: u32 = 20;
const MAX_TRIES_ALL: u32 = 200;
/// Names that only a home network, a company's own or Tailscale gives out.
const LOCAL_NAMES: [&str; 8] = [
    ".ts.net",
    ".local",
    ".lan",
    ".home",
    ".home.arpa",
    ".internal",
    ".localhost",
    ".fritz.box",
];
const MAX_DEVICES: usize = 100;
const TAILSCALE_LIMIT: Duration = Duration::from_secs(4);
const TAILSCALE_ASK_AGAIN: Duration = Duration::from_secs(60);
/// Without 0, 1, I, L, O and U, which people mix up when they type.
const CODE_ALPHABET: &[u8; 30] = b"23456789ABCDEFGHJKMNPQRSTVWXYZ";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Role {
    /// A device of the hub's owner.
    Owner,
    /// Reads along, for example a screen on the wall.
    Viewer,
    /// Another person: reads the chats that were shared and suggests messages.
    Guest,
}

/// Which network can reach the page.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Reach {
    /// The computer's Tailscale address: encrypted, and only the owner's own network.
    #[default]
    Tailscale,
    /// This computer only, for `tailscale serve` or a proxy with a certificate in front.
    Local,
    /// Every network the computer is in, without encryption.
    Lan,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Device {
    pub id: String,
    pub name: String,
    pub role: Role,
    key_hash: String,
    /// `None`: every chat.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chats: Option<BTreeSet<String>>,
    #[serde(default)]
    pub created_at: u64,
    #[serde(default)]
    pub last_seen: u64,
}

impl Device {
    pub fn sees(&self, chat_id: &str) -> bool {
        self.chats
            .as_ref()
            .map_or(self.role != Role::Guest, |c| c.contains(chat_id))
    }
    pub fn is_owner(&self) -> bool {
        self.role == Role::Owner
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Invite {
    id: String,
    code_hash: String,
    role: Role,
    #[serde(default)]
    name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    chats: Option<BTreeSet<String>>,
    expires_at: u64,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Saved {
    enabled: bool,
    reach: Reach,
    port: Option<u16>,
    /// The address people use when it is not the computer's own: a proxy, a container's host.
    #[serde(skip_serializing_if = "Option::is_none")]
    public_url: Option<String>,
    devices: Vec<Device>,
    invites: Vec<Invite>,
}

#[derive(Debug, Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum Request {
    Status,
    Set {
        #[serde(default)]
        enabled: Option<bool>,
        #[serde(default)]
        reach: Option<Reach>,
        #[serde(default)]
        port: Option<u16>,
        /// Empty: back to the computer's own address.
        #[serde(default)]
        public_url: Option<String>,
    },
    Invite {
        role: Role,
        #[serde(default)]
        name: String,
        #[serde(default)]
        chats: Option<BTreeSet<String>>,
    },
    /// Removes a device or an unused invitation.
    Remove {
        id: String,
    },
    /// What a device may see from now on.
    Change {
        id: String,
        #[serde(default)]
        name: Option<String>,
        #[serde(default)]
        chats: Option<BTreeSet<String>>,
    },
}

pub struct HubWeb {
    pub chats: Arc<HubChats>,
    pub code: Arc<HubCode>,
    pub tools: Arc<ToolCache>,
    saved: Mutex<Saved>,
    server: Mutex<Option<WebServer>>,
    tries: Mutex<HashMap<IpAddr, u32>>,
    tries_since: Mutex<Instant>,
    /// Slack and Teams, which know this page and are known to it.
    pub channels: OnceLock<Arc<HubChannels>>,
    pub since: Instant,
}

fn bad(message: &str) -> RpcError {
    RpcError::new(ERR_INVALID_PARAMS, message)
}

fn hash(text: &str) -> String {
    Sha256::digest(text.as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

fn same(a: &str, b: &str) -> bool {
    bool::from(a.as_bytes().ct_eq(b.as_bytes()))
}

fn clean_name(name: &str, fallback: &str) -> String {
    let name: String = name.chars().filter(|c| !c.is_control()).take(40).collect();
    match name.trim() {
        "" => fallback.to_owned(),
        name => name.to_owned(),
    }
}

/// What people type may have spaces, dashes and small letters.
fn clean_code(code: &str) -> String {
    code.chars()
        .filter(char::is_ascii_alphanumeric)
        .map(|c| c.to_ascii_uppercase())
        .take(32)
        .collect()
}

fn new_code() -> std::io::Result<String> {
    let mut code = String::new();
    while code.len() < 10 {
        let hex = random_hex(16)?;
        for pair in hex.as_bytes().chunks(2) {
            let byte = u8::from_str_radix(std::str::from_utf8(pair).unwrap_or("ff"), 16)
                .unwrap_or(u8::MAX);
            // 240 = 8 * 30: every letter stays equally likely.
            if byte < 240 && code.len() < 10 {
                code.push(char::from(CODE_ALPHABET[usize::from(byte % 30)]));
            }
        }
    }
    Ok(code)
}

/// The address this computer uses towards `target`. Nothing is sent.
fn address_towards(target: Ipv4Addr) -> Option<Ipv4Addr> {
    let socket = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)).ok()?;
    socket.connect((target, 9)).ok()?;
    match socket.local_addr().ok()?.ip() {
        IpAddr::V4(ip) if !ip.is_unspecified() && !ip.is_loopback() => Some(ip),
        _ => None,
    }
}

/// Tailscale gives every computer an address in 100.64.0.0/10 and answers itself on 100.100.100.100. Some mobile
/// and cable networks use the same range for their customers, and there nothing would be encrypted. So the address
/// must also belong to Tailscale's own network card, or Tailscale must say that it is its own.
pub fn tailscale_address() -> Option<Ipv4Addr> {
    let ip = address_towards(Ipv4Addr::new(100, 100, 100, 100))
        .filter(|ip| ip.octets()[0] == 100 && (64..128).contains(&ip.octets()[1]))?;
    if card_with(ip).is_some_and(|name| name.starts_with("tailscale")) {
        return Some(ip);
    }
    static ASKED: Mutex<Option<(Instant, Ipv4Addr, bool)>> = Mutex::new(None);
    let mut asked = lock(&ASKED);
    match *asked {
        Some((at, about, own)) if about == ip && at.elapsed() < TAILSCALE_ASK_AGAIN => {
            own.then_some(ip)
        }
        _ => {
            let own = tailscale_says(ip);
            *asked = Some((Instant::now(), ip, own));
            own.then_some(ip)
        }
    }
}

/// The name of the network card that has this address.
#[cfg(unix)]
fn card_with(ip: Ipv4Addr) -> Option<String> {
    let mut all: *mut libc::ifaddrs = std::ptr::null_mut();
    // SAFETY: a valid place for the list, which is freed below.
    if unsafe { libc::getifaddrs(&mut all) } != 0 {
        return None;
    }
    let mut found = None;
    let mut at = all;
    while !at.is_null() {
        // SAFETY: the list is valid until it is freed; an address of the family AF_INET is a sockaddr_in.
        unsafe {
            let card = &*at;
            if !card.ifa_addr.is_null()
                && i32::from((*card.ifa_addr).sa_family) == libc::AF_INET
                && u32::from_be(
                    std::ptr::read_unaligned(card.ifa_addr.cast::<libc::sockaddr_in>())
                        .sin_addr
                        .s_addr,
                ) == u32::from(ip)
            {
                let name = std::ffi::CStr::from_ptr(card.ifa_name);
                found = Some(name.to_string_lossy().into_owned());
                break;
            }
            at = card.ifa_next;
        }
    }
    // SAFETY: made by getifaddrs above, and nothing refers to it any more.
    unsafe { libc::freeifaddrs(all) };
    found
}

#[cfg(windows)]
fn card_with(_: Ipv4Addr) -> Option<String> {
    None
}

fn tailscale_says(ip: Ipv4Addr) -> bool {
    let mut places = vec!["tailscale".to_owned()];
    if cfg!(windows) {
        places.push(r"C:\Program Files\Tailscale\tailscale.exe".into());
    } else if cfg!(target_os = "macos") {
        places.push("/Applications/Tailscale.app/Contents/MacOS/Tailscale".into());
    }
    places.iter().any(|program| {
        let mut ask = std::process::Command::new(program);
        ask.args(["ip", "-4"]).stdin(std::process::Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            ask.creation_flags(0x0800_0000);
        }
        ask.stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::null());
        let Ok(mut child) = ask.spawn() else {
            return false;
        };
        let until = Instant::now() + TAILSCALE_LIMIT;
        while matches!(child.try_wait(), Ok(None)) {
            if Instant::now() > until {
                let _ = child.kill();
                let _ = child.wait();
                return false;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        child.wait_with_output().is_ok_and(|out| {
            String::from_utf8_lossy(&out.stdout)
                .lines()
                .any(|line| line.trim() == ip.to_string())
        })
    })
}

fn lan_address() -> Option<Ipv4Addr> {
    // A documentation address: only the default route counts.
    address_towards(Ipv4Addr::new(192, 0, 2, 1))
}

fn check_url(url: &str) -> Result<String, RpcError> {
    let url = url.trim().trim_end_matches('/');
    let host = url
        .strip_prefix("https://")
        .or_else(|| url.strip_prefix("http://"))
        .unwrap_or("");
    let fits = !host.is_empty()
        && url.len() <= 200
        && url
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "-._~:/[]".contains(c))
        && !host.contains('/');
    if fits {
        Ok(url.to_owned())
    } else {
        Err(bad(
            "The address must look like https://name.example or http://192.168.1.10:8377.",
        ))
    }
}

impl HubWeb {
    pub fn new(code: Arc<HubCode>, chats: Arc<HubChats>, tools: Arc<ToolCache>) -> Arc<Self> {
        let saved = read_or_put_aside(&code.home().web_file()).unwrap_or_else(|e| {
            clanker_core::log_line!("clankerd: web.json cannot be read: {e}");
            Saved::default()
        });
        Arc::new(Self {
            chats,
            code,
            tools,
            saved: Mutex::new(saved),
            server: Mutex::new(None),
            tries: Mutex::default(),
            tries_since: Mutex::new(Instant::now()),
            channels: OnceLock::new(),
            since: Instant::now(),
        })
    }

    /// Starts the page when the owner turned it on earlier.
    pub fn resume(self: &Arc<Self>) {
        if lock(&self.saved).enabled {
            self.start();
        }
    }

    fn start(self: &Arc<Self>) {
        let mut server = lock(&self.server);
        *server = None;
        *server = WebServer::start(Arc::clone(self))
            .map_err(|e| clanker_core::log_line!("clankerd: the web page cannot start: {e}"))
            .ok();
    }

    pub fn stop(&self) {
        let server = lock(&self.server).take();
        drop(server);
    }

    /// Where the server should listen now. `Err` says why that is not possible yet.
    pub fn listen_address(&self) -> Result<SocketAddr, String> {
        // Asking Tailscale takes a moment, and every request of a phone needs `saved`.
        let (port, reach) = {
            let saved = lock(&self.saved);
            (saved.port.unwrap_or(DEFAULT_PORT), saved.reach)
        };
        let ip = match reach {
            Reach::Local => Ipv4Addr::LOCALHOST,
            Reach::Lan => Ipv4Addr::UNSPECIFIED,
            Reach::Tailscale => tailscale_address()
                .ok_or("Tailscale is not running on this computer, or not signed in.")?,
        };
        Ok(SocketAddr::from((ip, port)))
    }

    fn url(&self, saved: &Saved) -> Option<String> {
        if let Some(url) = &saved.public_url {
            return Some(url.clone());
        }
        let ip = match saved.reach {
            Reach::Tailscale => tailscale_address()?,
            Reach::Local => Ipv4Addr::LOCALHOST,
            Reach::Lan => lan_address()?,
        };
        let port = match lock(&self.server).as_ref().and_then(WebServer::port) {
            Some(port) => port,
            None => saved.port.unwrap_or(DEFAULT_PORT),
        };
        Some(format!("http://{ip}:{port}"))
    }

    /// The address under which services on the internet reach this page, when there is one.
    pub fn public_https(&self) -> Option<String> {
        lock(&self.saved)
            .public_url
            .clone()
            .filter(|url| url.starts_with("https://"))
    }

    /// Where a device of the owner opens this chat. Nothing while the page is off.
    pub fn link_to(&self, chat_id: &str) -> Option<String> {
        let saved = lock(&self.saved).clone();
        let reachable =
            saved.enabled && (saved.public_url.is_some() || saved.reach != Reach::Local);
        self.url(&saved)
            .filter(|_| reachable)
            .map(|url| format!("{url}/#/c/{chat_id}"))
    }

    /// Gives a chat its own folder of a project that is on this hub, as the project was last sent here.
    fn save(&self, saved: &mut Saved) -> Result<(), RpcError> {
        let now = now_unix_ms();
        saved.invites.retain(|i| i.expires_at > now);
        let value = serde_json::to_value(&*saved).map_err(|e| bad(&e.to_string()))?;
        write_json_atomic(&self.code.home().web_file(), &value)
            .map_err(|e| RpcError::new("CHAT_IO", format!("The settings could not be saved: {e}")))
    }

    fn status(&self) -> Value {
        let saved = lock(&self.saved).clone();
        let (running, problem) = lock(&self.server)
            .as_ref()
            .map_or((false, None), |s| (s.port().is_some(), s.problem()));
        let devices: Vec<Value> = saved
            .devices
            .iter()
            .map(|d| {
                json!({ "id": d.id, "name": d.name, "role": d.role, "chats": d.chats,
                        "createdAt": d.created_at, "lastSeen": d.last_seen })
            })
            .collect();
        let now = now_unix_ms();
        let invites: Vec<Value> = saved
            .invites
            .iter()
            .filter(|i| i.expires_at > now)
            .map(|i| {
                json!({ "id": i.id, "name": i.name, "role": i.role, "chats": i.chats, "expiresAt": i.expires_at })
            })
            .collect();
        json!({
            "enabled": saved.enabled,
            "reach": saved.reach,
            "port": saved.port.unwrap_or(DEFAULT_PORT),
            "publicUrl": saved.public_url,
            "running": running,
            "problem": problem,
            "url": self.url(&saved),
            "tailscale": tailscale_address(),
            "devices": devices,
            "invites": invites,
        })
    }

    /// `clanker/hub.web`. Only reachable over the authenticated link, never from the page itself.
    pub fn handle(self: &Arc<Self>, params: Value) -> Result<Value, RpcError> {
        match serde_json::from_value(params).map_err(|e| bad(&e.to_string()))? {
            Request::Status => {}
            Request::Set {
                enabled,
                reach,
                port,
                public_url,
            } => {
                {
                    let mut saved = lock(&self.saved);
                    let mut next = saved.clone();
                    next.enabled = enabled.unwrap_or(next.enabled);
                    next.reach = reach.unwrap_or(next.reach);
                    next.port = port.or(next.port);
                    match public_url.as_deref().map(str::trim) {
                        Some("") => next.public_url = None,
                        Some(url) => next.public_url = Some(check_url(url)?),
                        None => {}
                    }
                    self.save(&mut next)?;
                    *saved = next;
                }
                self.stop();
                if lock(&self.saved).enabled {
                    self.start();
                    if let Some(server) = lock(&self.server).as_ref() {
                        server.wait_settled(Duration::from_secs(3));
                    }
                }
            }
            Request::Invite { role, name, chats } => return self.invite(role, &name, chats),
            Request::Remove { id } => {
                let mut saved = lock(&self.saved);
                let mut next = saved.clone();
                next.devices.retain(|d| d.id != id);
                next.invites.retain(|i| i.id != id);
                self.save(&mut next)?;
                *saved = next;
                drop(saved);
                self.code
                    .record
                    .add("device.remove", json!({ "device": id }));
                self.poke();
            }
            Request::Change { id, name, chats } => {
                let mut saved = lock(&self.saved);
                let mut next = saved.clone();
                let device = next
                    .devices
                    .iter_mut()
                    .find(|d| d.id == id)
                    .ok_or_else(|| bad("This device is no longer paired."))?;
                if let Some(name) = name {
                    device.name = clean_name(&name, &device.name);
                }
                if chats.is_some() && device.role != Role::Owner {
                    device.chats = chats;
                }
                self.save(&mut next)?;
                *saved = next;
                drop(saved);
                self.poke();
            }
        }
        Ok(self.status())
    }

    /// Lets open pages check at once whether they may still look.
    fn poke(&self) {
        if let Some(server) = lock(&self.server).as_ref() {
            server.poke();
        }
    }

    fn invite(
        &self,
        role: Role,
        name: &str,
        chats: Option<BTreeSet<String>>,
    ) -> Result<Value, RpcError> {
        let chats = chats.filter(|_| role != Role::Owner);
        if let Some(chats) = &chats {
            if chats.is_empty() || chats.len() > 200 || !chats.iter().all(|c| is_valid_chat_id(c)) {
                return Err(bad("Choose the chats to share."));
            }
        } else if role == Role::Guest {
            return Err(bad("Choose the chats to share."));
        }
        let io = |e: std::io::Error| RpcError::new("CHAT_IO", e.to_string());
        let code = new_code().map_err(io)?;
        let invite = Invite {
            id: random_hex(8).map_err(io)?,
            code_hash: hash(&code),
            role,
            name: clean_name(name, ""),
            chats,
            expires_at: now_unix_ms()
                + if role == Role::Guest {
                    GUEST_CODE
                } else {
                    OWN_DEVICE_CODE
                },
        };
        let mut saved = lock(&self.saved);
        if saved.devices.len() + saved.invites.len() >= MAX_DEVICES {
            return Err(bad("Too many devices. Remove one first."));
        }
        let mut next = saved.clone();
        let (id, expires_at) = (invite.id.clone(), invite.expires_at);
        next.invites.push(invite);
        self.save(&mut next)?;
        *saved = next.clone();
        drop(saved);
        let url = self
            .url(&next)
            // After `#`, so the code never appears in a request or a log of a proxy.
            .map(|url| format!("{url}/#pair={code}"));
        Ok(
            json!({ "id": id, "code": format!("{}-{}", &code[..5], &code[5..]), "url": url, "expiresAt": expires_at }),
        )
    }

    // --- Called by the page's server -------------------------------------------------------------

    /// Name of the cookie. Browsers send a cookie to every port of a computer, so two hubs need two names.
    pub fn cookie_name(&self) -> String {
        let home = hash(&self.code.home().dir().to_string_lossy());
        format!("clanker_{}", &home[..8])
    }

    /// Counted per address, so that one that keeps guessing does not lock out the others.
    fn may_try(&self, from: IpAddr) -> bool {
        let mut since = lock(&self.tries_since);
        let mut tries = lock(&self.tries);
        if since.elapsed() > Duration::from_secs(60) {
            *since = Instant::now();
            tries.clear();
        }
        if tries.values().sum::<u32>() >= MAX_TRIES_ALL {
            return false;
        }
        let count = tries.entry(from).or_default();
        *count += 1;
        *count <= MAX_TRIES
    }

    /// Whether a page under this name can be ours. A web page of somebody else can make its own name point
    /// to this computer, but it cannot use an address, a name of the local network or the owner's own name.
    pub fn is_our_name(&self, host: &str) -> bool {
        let name = |text: &str| {
            let text = text.to_ascii_lowercase();
            match text.strip_prefix('[') {
                Some(v6) => v6.split(']').next().unwrap_or("").to_owned(),
                None => text.split([':', '/']).next().unwrap_or("").to_owned(),
            }
        };
        let host = name(host);
        if host.is_empty() {
            return false;
        }
        if host.parse::<IpAddr>().is_ok() || !host.contains('.') {
            return true;
        }
        // A dot at the end only says that the name is complete.
        let host = host.trim_end_matches('.');
        LOCAL_NAMES.iter().any(|end| host.ends_with(end))
            || lock(&self.saved)
                .public_url
                .as_deref()
                .and_then(|url| url.split_once("://"))
                .is_some_and(|(_, rest)| name(rest).trim_end_matches('.') == host)
    }

    /// Redeems a code. Returns what the device keeps: `<id>.<key>`.
    pub fn pair(&self, from: IpAddr, code: &str, name: &str) -> Result<(Device, String), RpcError> {
        if !self.may_try(from) {
            return Err(RpcError::new(
                "TOO_MANY",
                "Too many wrong codes. Wait a minute.",
            ));
        }
        let wanted = hash(&clean_code(code));
        let now = now_unix_ms();
        let io = |e: std::io::Error| RpcError::new("CHAT_IO", e.to_string());
        let mut saved = lock(&self.saved);
        let mut next = saved.clone();
        let at = next
            .invites
            .iter()
            .position(|i| i.expires_at > now && same(&i.code_hash, &wanted))
            .ok_or_else(|| {
                RpcError::new(
                    "CODE_UNKNOWN",
                    "This code does not work. It may have expired, or it was used already.",
                )
            })?;
        let invite = next.invites.remove(at);
        let key = random_hex(32).map_err(io)?;
        let device = Device {
            id: random_hex(8).map_err(io)?,
            name: if invite.name.is_empty() {
                clean_name(name, "Browser")
            } else {
                invite.name
            },
            role: invite.role,
            key_hash: hash(&key),
            chats: invite.chats,
            created_at: now,
            last_seen: now,
        };
        next.devices.push(device.clone());
        self.save(&mut next)?;
        *saved = next;
        drop(saved);
        self.code.record.add(
            "device.add",
            json!({ "device": device.id, "name": device.name, "role": device.role, "from": from }),
        );
        lock(&self.tries).remove(&from);
        let cookie = format!("{}.{key}", device.id);
        Ok((device, cookie))
    }

    pub fn device(self: &Arc<Self>, cookie: &str) -> Option<Device> {
        let (id, key) = cookie.split_once('.')?;
        let wanted = hash(key);
        let mut saved = lock(&self.saved);
        let device = saved
            .devices
            .iter_mut()
            .find(|d| d.id == id && same(&d.key_hash, &wanted))?;
        let now = now_unix_ms();
        let stale = now.saturating_sub(device.last_seen) > SEEN_STEP;
        if stale {
            device.last_seen = now;
        }
        let found = device.clone();
        drop(saved);
        if stale {
            // The page's server must not wait for the disk.
            let web = Arc::clone(self);
            std::thread::spawn(move || {
                let mut saved = lock(&web.saved);
                let _ = web.save(&mut saved);
            });
        }
        Some(found)
    }

    /// The device as it is now, for a page that stays open.
    pub fn still_there(&self, id: &str) -> Option<Device> {
        lock(&self.saved)
            .devices
            .iter()
            .find(|d| d.id == id)
            .cloned()
    }

    /// A chat left this hub. A later chat with the same id must not be open to its old guests.
    pub fn chat_gone(&self, chat_id: &str) -> Result<(), RpcError> {
        let mut saved = lock(&self.saved);
        let mut next = saved.clone();
        let forget = |chats: &mut Option<BTreeSet<String>>| {
            let Some(chats) = chats else { return true };
            !chats.remove(chat_id) || !chats.is_empty()
        };
        next.devices.retain_mut(|d| forget(&mut d.chats));
        next.invites.retain_mut(|i| forget(&mut i.chats));
        if next != *saved {
            self.save(&mut next)?;
            *saved = next;
        }
        Ok(())
    }

    /// A device signs itself out.
    pub fn forget(&self, id: &str) -> Result<(), RpcError> {
        let mut saved = lock(&self.saved);
        let mut next = saved.clone();
        next.devices.retain(|d| d.id != id);
        self.save(&mut next)?;
        *saved = next;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codes_survive_how_people_type_them() {
        let code = new_code().unwrap();
        assert_eq!(code.len(), 10);
        let typed = format!(" {}-{} ", code[..5].to_lowercase(), &code[5..]);
        assert_eq!(clean_code(&typed), code);
    }

    #[test]
    fn a_guest_sees_only_what_was_shared() {
        let mut device = Device {
            id: "a".into(),
            name: "Sam".into(),
            role: Role::Guest,
            key_hash: String::new(),
            chats: None,
            created_at: 0,
            last_seen: 0,
        };
        assert!(!device.sees("one"), "no list means nothing for a guest");
        device.chats = Some(BTreeSet::from(["one".to_owned()]));
        assert!(device.sees("one") && !device.sees("two"));
        device.role = Role::Owner;
        device.chats = None;
        assert!(device.sees("two"));
    }

    #[test]
    fn only_plain_web_addresses_are_taken() {
        assert_eq!(
            check_url("https://hub.example.ts.net/").unwrap(),
            "https://hub.example.ts.net"
        );
        assert!(check_url("http://192.168.1.4:8377").is_ok());
        for wrong in [
            "",
            "javascript:alert(1)",
            "https://",
            "https://a/b",
            "https://a b",
            "https://a\"x",
        ] {
            assert!(check_url(wrong).is_err(), "{wrong}");
        }
    }
}
