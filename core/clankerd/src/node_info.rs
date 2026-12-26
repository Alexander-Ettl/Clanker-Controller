//! What a hub tells other computers about itself: system, tools and whether each tool is signed in.
//!
//! The sign-in state comes from the vendor's own status command. Only yes, no or unknown leaves the
//! machine: no name, address, plan or key.

use std::io::Read;
use std::process::{Command, Stdio};
use std::sync::{mpsc, Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};

use clanker_core::process::locate;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::hub::lock;

const COMMAND_LIMIT: Duration = Duration::from_secs(12);
const FRESH: Duration = Duration::from_secs(60);

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolInfo {
    pub agent: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    /// `None` when the tool has no command that tells.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub signed_in: Option<bool>,
    /// The model ids the tool offers there, when it can list them. Versions and accounts differ.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub models: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HubInfo {
    pub host: String,
    pub platform: String,
    pub version: String,
    pub home: String,
    pub session_dir: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub git: Option<String>,
    pub tools: Vec<ToolInfo>,
}

/// `linux-x64`, `win32-arm64`: the names the extension uses for its own binaries.
pub fn platform() -> String {
    let os = match std::env::consts::OS {
        "windows" => "win32",
        "macos" => "darwin",
        other => other,
    };
    let arch = match std::env::consts::ARCH {
        "x86_64" => "x64",
        "aarch64" => "arm64",
        other => other,
    };
    format!("{os}-{arch}")
}

pub fn host_name() -> String {
    #[cfg(unix)]
    {
        let mut buf = [0u8; 256];
        // SAFETY: the buffer outlives the call and its real length is passed.
        if unsafe { libc::gethostname(buf.as_mut_ptr().cast(), buf.len()) } == 0 {
            let end = buf.iter().position(|b| *b == 0).unwrap_or(buf.len());
            return String::from_utf8_lossy(&buf[..end]).into_owned();
        }
        String::new()
    }
    #[cfg(windows)]
    {
        std::env::var("COMPUTERNAME").unwrap_or_default()
    }
}

/// Runs a short status command and gives up on one that hangs.
fn ask(program: &std::path::Path, args: &[&str]) -> Option<(bool, String)> {
    let mut cmd = Command::new(program);
    cmd.args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = cmd.spawn().ok()?;
    let read = |pipe: Option<Box<dyn Read + Send>>| {
        let (tx, rx) = mpsc::channel();
        thread::spawn(move || {
            let mut text = Vec::new();
            if let Some(pipe) = pipe {
                let _ = pipe.take(64 * 1024).read_to_end(&mut text);
            }
            let _ = tx.send(String::from_utf8_lossy(&text).into_owned());
        });
        rx
    };
    let out = read(
        child
            .stdout
            .take()
            .map(|p| Box::new(p) as Box<dyn Read + Send>),
    );
    let err = read(
        child
            .stderr
            .take()
            .map(|p| Box::new(p) as Box<dyn Read + Send>),
    );
    let deadline = Instant::now() + COMMAND_LIMIT;
    let remaining = || deadline.saturating_duration_since(Instant::now());
    let Ok(out_text) = out.recv_timeout(remaining()) else {
        let _ = child.kill();
        let _ = child.wait();
        return None;
    };
    let Ok(err_text) = err.recv_timeout(remaining()) else {
        let _ = child.kill();
        let _ = child.wait();
        return None;
    };
    let mut pause = Duration::from_millis(1);
    let ok = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status.success(),
            Ok(None) if Instant::now() < deadline => {
                thread::sleep(pause);
                pause = (pause * 2).min(Duration::from_millis(20));
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    };
    Some((ok, format!("{out_text}{err_text}")))
}

fn version_in(text: &str) -> Option<String> {
    text.split(|c: char| c.is_whitespace() || c == ',')
        .map(|w| w.trim_start_matches('v').trim_end_matches('.'))
        .find(|w| w.contains('.') && w.starts_with(|c: char| c.is_ascii_digit()))
        .map(str::to_owned)
}

fn signed_in(agent: &str, program: &std::path::Path) -> Option<bool> {
    match agent {
        "claude" => {
            let (_, text) = ask(program, &["auth", "status"])?;
            let start = text.find('{')?;
            let end = text.rfind('}')?;
            serde_json::from_str::<Value>(text.get(start..=end)?)
                .ok()?
                .get("loggedIn")?
                .as_bool()
        }
        "codex" => ask(program, &["login", "status"]).map(|(ok, _)| ok),
        "gh" => ask(program, &["auth", "status"]).map(|(ok, _)| ok),
        _ => None,
    }
}

/// `agy models` prints `<id>\t<name>` lines, or asks to sign in first. Anything else (no network) says nothing.
fn agy_state(ok: bool, text: &str) -> (Option<bool>, Vec<String>) {
    let models: Vec<String> = text
        .lines()
        .filter_map(|line| line.split_once('\t'))
        .map(|(id, _)| id.trim().to_owned())
        .filter(|id| !id.is_empty())
        .collect();
    if ok && !models.is_empty() {
        return (Some(true), models);
    }
    let asks = text.to_ascii_lowercase().contains("sign in");
    (asks.then_some(false), Vec::new())
}

fn tool(agent: &str) -> Option<ToolInfo> {
    let program = if agent == "gh" {
        locate::find_command("gh")?
    } else {
        locate::locate(agent)?
    };
    let (version, (signed_in, models)) = thread::scope(|scope| {
        let ver = scope.spawn(|| {
            ask(&program, &["--version"]).and_then(|(_, text)| version_in(&text))
        });
        let auth = if agent == "gemini" {
            ask(&program, &["models"])
                .map_or((None, Vec::new()), |(ok, text)| agy_state(ok, &text))
        } else {
            (signed_in(agent, &program), Vec::new())
        };
        (ver.join().ok().flatten(), auth)
    });
    Some(ToolInfo {
        agent: agent.to_owned(),
        version,
        signed_in,
        models,
    })
}

#[derive(Default)]
pub struct ToolCache(Mutex<Option<(Instant, Vec<ToolInfo>)>>);

impl ToolCache {
    pub fn get(&self, refresh: bool) -> Vec<ToolInfo> {
        let mut slot = lock(&self.0);
        if let Some((at, tools)) = slot.as_ref() {
            if !refresh && at.elapsed() < FRESH {
                return tools.clone();
            }
        }
        let asked: Vec<_> = locate::AGENTS
            .iter()
            .map(|(agent, _)| *agent)
            .chain(["gh"])
            .map(|agent| thread::spawn(move || tool(agent)))
            .collect();
        let tools: Vec<ToolInfo> = asked
            .into_iter()
            .filter_map(|t| t.join().ok().flatten())
            .collect();
        *slot = Some((Instant::now(), tools.clone()));
        tools
    }
}

pub fn hub_info(home: &crate::hub_home::HubHome, tools: Vec<ToolInfo>) -> HubInfo {
    static GIT_VERSION: OnceLock<Option<String>> = OnceLock::new();
    let git = GIT_VERSION
        .get_or_init(|| {
            locate::find_command("git")
                .and_then(|p| ask(&p, &["--version"]))
                .and_then(|(_, text)| version_in(&text))
        })
        .clone();
    HubInfo {
        host: host_name(),
        platform: platform(),
        version: env!("CARGO_PKG_VERSION").to_owned(),
        home: home.dir().to_string_lossy().into_owned(),
        session_dir: home.chats().to_string_lossy().into_owned(),
        git,
        tools,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn agy_tells_through_its_model_list() {
        assert_eq!(
            agy_state(
                true,
                "Fetching available models...\na-high\tA (High)\nb\tB\n"
            ),
            (Some(true), vec!["a-high".to_owned(), "b".to_owned()])
        );
        let asks = "Error: Please sign in to view available models. Launch the CLI";
        assert_eq!(agy_state(false, asks), (Some(false), Vec::new()));
        assert_eq!(agy_state(false, "dial tcp: timeout"), (None, Vec::new()));
    }

    #[test]
    fn versions_are_read_from_each_tool() {
        for (text, wanted) in [
            ("2.1.358 (Claude Code)", "2.1.358"),
            ("codex-cli 0.180.0", "0.180.0"),
            ("git version 2.47.3", "2.47.3"),
            ("gh version 2.62.0 (2026-01-01)", "2.62.0"),
            ("GitHub Copilot CLI 1.0.2.", "1.0.2"),
        ] {
            assert_eq!(version_in(text).as_deref(), Some(wanted), "{text}");
        }
        assert_eq!(version_in("unknown"), None);
    }
}
