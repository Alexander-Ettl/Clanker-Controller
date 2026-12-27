//! What whoever runs a hub allows on it. The file belongs to them and not to the people who use the hub:
//! no request changes it. Without a file only the usual limits count.
//!
//! `~/.clanker/hub/rules.json`, or the path in `CLANKER_HUB_RULES`, for example a read-only file of a
//! hosted machine.

use std::fs;
use std::io::{Read as _, Write as _};
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::{mpsc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime};

use clanker_protocol::{PermissionMode, RpcError};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::hub::lock;
use crate::hub_home::HubHome;

pub const RULES_ENV: &str = "CLANKER_HUB_RULES";
pub const ERR_RULES: &str = "HUB_RULES";
const CHECK_EVERY: Duration = Duration::from_secs(2);
/// An agent with its tools needs memory of its own. More than this at once is a mistake on most computers.
const USUAL_RUNNING: usize = 16;
const USUAL_FREE_MB: u64 = 500;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub struct Rules {
    /// Agents that work at the same time. Further messages wait for their turn.
    pub max_running: usize,
    /// What the hub's folder may take up. `None`: as much as there is.
    pub max_disk_mb: Option<u64>,
    /// Nothing new starts when the disk has less left than this.
    pub min_free_mb: u64,
    /// `None`: every agent that is installed.
    pub agents: Option<Vec<String>>,
    /// The most an agent may do without asking. A message that wants more gets this.
    pub max_permission: Option<PermissionMode>,
    /// Agents work only in folders of the hub.
    pub only_hub_folders: bool,
    /// Gets every message as JSON before an agent does. Any end but success refuses the message.
    pub prompt_check: Option<String>,
    /// How long what is left of deleted chats can be brought back by hand.
    pub keep_deleted_days: u64,
    /// How long the record of who did what is kept.
    pub keep_record_days: u64,
}

impl Default for Rules {
    fn default() -> Self {
        Self {
            max_running: USUAL_RUNNING,
            max_disk_mb: None,
            min_free_mb: USUAL_FREE_MB,
            agents: None,
            max_permission: None,
            only_hub_folders: false,
            prompt_check: None,
            keep_deleted_days: 30,
            keep_record_days: 365,
        }
    }
}

/// From the strictest to the widest.
fn width(mode: PermissionMode) -> u8 {
    match mode {
        PermissionMode::Ask => 0,
        PermissionMode::Auto => 1,
        PermissionMode::FullAccess => 2,
    }
}

impl Rules {
    pub fn allows_agent(&self, agent: &str) -> Result<(), RpcError> {
        match &self.agents {
            Some(list) if !list.iter().any(|a| a == agent) => Err(refuse(format!(
                "{agent} is not allowed on this computer by the rules of whoever runs it."
            ))),
            _ => Ok(()),
        }
    }

    pub fn permission(&self, wanted: PermissionMode) -> PermissionMode {
        match self.max_permission {
            Some(most) if width(most) < width(wanted) => most,
            _ => wanted,
        }
    }
}

pub fn refuse(message: impl Into<String>) -> RpcError {
    RpcError::new(ERR_RULES, message)
}

const ASK_LIMIT: Duration = Duration::from_secs(10);

/// Gives a message to the check of whoever runs the hub, as the editor does with its own policy command: JSON on
/// stdin, and any end but success refuses. An answer `{"block": true, "reason": "…"}` refuses as well.
pub fn ask(command: &str, message: &Value) -> Result<(), RpcError> {
    let no = |why: &str| {
        refuse(format!(
            "The check of this computer refused the message: {why}"
        ))
    };
    #[cfg(windows)]
    let mut shell = {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let mut shell =
            Command::new(std::env::var("COMSPEC").unwrap_or_else(|_| "cmd.exe".to_owned()));
        // The line as it is: quotes in it must reach the command.
        shell
            .raw_arg(format!("/d /s /c \"{command}\""))
            .creation_flags(CREATE_NO_WINDOW);
        shell
    };
    #[cfg(not(windows))]
    let mut shell = {
        let mut shell = Command::new("/bin/sh");
        shell.args(["-c", command]);
        shell
    };
    let mut child = shell
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| no(&format!("it could not start ({e}).")))?;
    if let Some(mut stdin) = child.stdin.take() {
        let line = format!("{message}\n");
        thread::spawn(move || {
            let _ = stdin.write_all(line.as_bytes());
        });
    }
    let (tx, rx) = mpsc::channel();
    let (out, err) = (child.stdout.take(), child.stderr.take());
    thread::spawn(move || {
        let mut said = (String::new(), String::new());
        // One after the other is enough for a few lines; more than a pipe holds runs into the time limit.
        let _ = out.map(|p| p.take(64 * 1024).read_to_string(&mut said.0));
        let _ = err.map(|p| p.take(64 * 1024).read_to_string(&mut said.1));
        let _ = tx.send(said);
    });
    let until = Instant::now() + ASK_LIMIT;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() < until => thread::sleep(Duration::from_millis(5)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(no("it did not answer in time."));
            }
        }
    };
    // Something it left behind may still hold the pipe. What cannot be read whole may have been a refusal.
    let (out, err) = rx
        .recv_timeout(Duration::from_secs(1))
        .map_err(|_| no("its answer did not end. Does it leave a program running?"))?;
    let first = |text: &str| {
        text.lines()
            .map(str::trim)
            .find(|l| !l.is_empty())
            .map(|l| l.chars().take(320).collect::<String>())
    };
    if !status.success() {
        let why = first(&err).or_else(|| first(&out));
        return Err(no(why.as_deref().unwrap_or("it gave no reason.")));
    }
    if out.trim_start().starts_with('{') {
        // An answer in JSON that cannot be read may have been a refusal.
        let answer: Value =
            serde_json::from_str(out.trim()).map_err(|_| no("its answer cannot be read."))?;
        if answer["block"] == true || answer["allow"] == false || answer["decision"] == "block" {
            let why = answer["reason"].as_str().unwrap_or("it gave no reason.");
            return Err(no(why));
        }
    }
    Ok(())
}

struct Read {
    at: Option<Instant>,
    stamp: Option<(SystemTime, u64)>,
    rules: Result<Rules, String>,
}

/// The rules as they are in the file now.
pub struct RuleBook {
    file: PathBuf,
    /// The file was named on purpose, so it has to be there.
    named: bool,
    read: Mutex<Read>,
}

impl RuleBook {
    pub fn new(home: &HubHome) -> Self {
        match std::env::var_os(RULES_ENV).filter(|v| !v.is_empty()) {
            // Somebody wrote rules there. When the file is gone, they are not to be lifted.
            Some(file) => Self {
                named: true,
                ..Self::at(file.into())
            },
            None => Self::at(home.dir().join("rules.json")),
        }
    }

    pub fn at(file: PathBuf) -> Self {
        Self {
            file,
            named: false,
            read: Mutex::new(Read {
                at: None,
                stamp: None,
                rules: Ok(Rules::default()),
            }),
        }
    }

    /// A file that cannot be understood stops new work: guessing would lift a limit somebody set on purpose.
    pub fn now(&self) -> Result<Rules, RpcError> {
        let mut read = lock(&self.read);
        if read.at.is_none_or(|at| at.elapsed() >= CHECK_EVERY) {
            let stamp = fs::metadata(&self.file)
                .ok()
                .and_then(|m| Some((m.modified().ok()?, m.len())));
            if read.at.is_none() || stamp != read.stamp {
                read.rules = match fs::read(&self.file) {
                    Ok(raw) => serde_json::from_slice(&raw).map_err(|e| e.to_string()),
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound && !self.named => {
                        Ok(Rules::default())
                    }
                    Err(e) => Err(e.to_string()),
                };
                read.stamp = stamp;
            }
            read.at = Some(Instant::now());
        }
        read.rules.clone().map_err(|e| {
            refuse(format!(
                "The rules of this computer cannot be read, so nothing new starts: {e} ({})",
                self.file.to_string_lossy()
            ))
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rules_only_narrow_and_a_damaged_file_stops_new_work() {
        let dir = std::env::temp_dir().join(format!("clanker-rules-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("rules.json");
        assert_eq!(RuleBook::at(file.clone()).now().unwrap(), Rules::default());
        let named = RuleBook {
            named: true,
            ..RuleBook::at(file.clone())
        };
        assert_eq!(named.now().unwrap_err().code, ERR_RULES);

        fs::write(
            &file,
            r#"{ "maxRunning": 2, "agents": ["claude"], "maxPermission": "auto" }"#,
        )
        .unwrap();
        let rules = RuleBook::at(file.clone()).now().unwrap();
        assert_eq!((rules.max_running, rules.min_free_mb), (2, USUAL_FREE_MB));
        assert!(rules.allows_agent("claude").is_ok());
        assert_eq!(rules.allows_agent("codex").unwrap_err().code, ERR_RULES);
        assert_eq!(
            rules.permission(PermissionMode::FullAccess),
            PermissionMode::Auto
        );
        assert_eq!(rules.permission(PermissionMode::Ask), PermissionMode::Ask);

        // A slip in a name must not silently mean "no limit".
        for broken in [r#"{ "maxRuning": 2 }"#, "{"] {
            fs::write(&file, broken).unwrap();
            assert_eq!(
                RuleBook::at(file.clone()).now().unwrap_err().code,
                ERR_RULES
            );
        }
        fs::remove_dir_all(&dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn a_check_refuses_by_its_end_or_its_answer_and_never_by_accident_allows() {
        let message = serde_json::json!({ "prompt": "the secret word" });
        for allowed in ["cat >/dev/null", "echo fine", r#"echo '{"block": false}'"#] {
            assert!(ask(allowed, &message).is_ok(), "{allowed}");
        }
        for (refused, why) in [
            (
                "! grep -q secret || { echo 'no secrets' >&2; exit 1; }",
                "no secrets",
            ),
            (
                r#"echo '{"block": true, "reason": "not here"}'"#,
                "not here",
            ),
            ("echo '{\"block\": tru'", "cannot be read"),
            // Each shell has its own words for it.
            ("/no/such/program", "/no/such/program:"),
        ] {
            let error = ask(refused, &message).unwrap_err();
            assert_eq!(error.code, ERR_RULES);
            assert!(error.message.contains(why), "{refused}: {}", error.message);
        }
    }
}
