//! Lets a hub come back by itself when its computer restarts, with the means a user has without administrator rights.

use clanker_protocol::RpcError;
use serde::Serialize;

use crate::hub_home::HubHome;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Autostart {
    pub on: bool,
    pub possible: bool,
    /// What to know about it, or what to do instead.
    pub note: String,
}

/// `None` only reads.
pub fn autostart(home: &HubHome, on: Option<bool>) -> Result<Autostart, RpcError> {
    if *home != HubHome::standard() {
        return Ok(Autostart {
            on: false,
            possible: false,
            note: "This hub uses a folder of its own and is started by hand.".into(),
        });
    }
    system::autostart(on).map_err(|text| RpcError::new("AUTOSTART", text))
}

/// Starts the hub as the service it was set up as. `false`: there is none.
pub fn start_service() -> bool {
    system::start_service()
}

#[cfg(target_os = "linux")]
mod system {
    use std::path::PathBuf;
    use std::process::{Command, Stdio};

    use clanker_core::process::locate;

    use super::Autostart;

    const UNIT: &str = "clanker-hub.service";

    fn unit_file() -> PathBuf {
        std::env::var_os("XDG_CONFIG_HOME")
            .filter(|v| !v.is_empty())
            .map_or_else(|| locate::home().join(".config"), PathBuf::from)
            .join("systemd/user")
            .join(UNIT)
    }

    fn run(program: &str, args: &[&str]) -> Result<(), String> {
        let mut cmd = Command::new(program);
        if std::env::var_os("XDG_RUNTIME_DIR").is_none() {
            // SAFETY: only reads the user's number.
            let uid = unsafe { libc::getuid() };
            cmd.env("XDG_RUNTIME_DIR", format!("/run/user/{uid}"));
        }
        let out = cmd
            .args(args)
            .stdin(Stdio::null())
            .output()
            .map_err(|e| format!("{program}: {e}"))?;
        if out.status.success() {
            Ok(())
        } else {
            Err(String::from_utf8_lossy(&out.stderr).trim().to_owned())
        }
    }

    pub fn start_service() -> bool {
        // The file first: most computers have none, and a test with a home of its own must not start the real one.
        unit_file().is_file()
            && run("systemctl", &["--user", "is-enabled", "--quiet", UNIT]).is_ok()
            && run("systemctl", &["--user", "start", UNIT]).is_ok()
    }

    pub fn unit(exe: &str) -> String {
        let exe = exe
            .replace('\\', "\\\\")
            .replace('"', "\\\"")
            .replace('%', "%%");
        format!(
            "[Unit]\nDescription=Clanker hub\n\n[Service]\nExecStart=\"{exe}\" hub run\nRestart=on-failure\nRestartSec=10\n\n[Install]\nWantedBy=default.target\n"
        )
    }

    pub fn autostart(on: Option<bool>) -> Result<Autostart, String> {
        if run("systemctl", &["--user", "show-environment"]).is_err() {
            return Ok(Autostart {
                on: false,
                possible: false,
                note: "This system has no systemd for users (a container, for example). Let it run `~/.clanker/bin/clankerd hub start` when it starts.".into(),
            });
        }
        let file = unit_file();
        match on {
            Some(true) => {
                let exe = std::env::current_exe().map_err(|e| e.to_string())?;
                if let Some(dir) = file.parent() {
                    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
                }
                std::fs::write(&file, unit(&exe.to_string_lossy())).map_err(|e| e.to_string())?;
                run("systemctl", &["--user", "daemon-reload"])?;
                run("systemctl", &["--user", "enable", UNIT])?;
                // Without this it only starts once somebody logs in.
                if run("loginctl", &["enable-linger"]).is_err() {
                    return Ok(Autostart {
                        on: true,
                        possible: true,
                        note: "Starts when you log in there. To start without a login, run `sudo loginctl enable-linger $USER` on that computer once.".into(),
                    });
                }
            }
            Some(false) if file.exists() => {
                run("systemctl", &["--user", "disable", UNIT])?;
                std::fs::remove_file(&file).map_err(|e| e.to_string())?;
                run("systemctl", &["--user", "daemon-reload"])?;
            }
            _ => {}
        }
        Ok(Autostart {
            on: run("systemctl", &["--user", "is-enabled", "--quiet", UNIT]).is_ok(),
            possible: true,
            note: String::new(),
        })
    }

    #[cfg(test)]
    mod tests {
        #[test]
        fn a_path_with_special_characters_stays_one_word() {
            assert!(super::unit("/home/a b/100%/clankerd")
                .contains("ExecStart=\"/home/a b/100%%/clankerd\" hub run\n"));
        }
    }
}

#[cfg(windows)]
mod system {
    use std::os::windows::process::CommandExt;
    use std::process::{Command, Stdio};

    use super::Autostart;

    const KEY: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
    const NAME: &str = "Clanker Hub";
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    pub fn start_service() -> bool {
        false // an entry that runs at login, nothing that watches the hub
    }

    fn reg(args: &[&str]) -> bool {
        Command::new("reg.exe")
            .args(args)
            .creation_flags(CREATE_NO_WINDOW)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|s| s.success())
    }

    pub fn autostart(on: Option<bool>) -> Result<Autostart, String> {
        match on {
            Some(true) => {
                let exe = std::env::current_exe().map_err(|e| e.to_string())?;
                let command = format!(
                    "conhost.exe --headless \"{}\" hub start",
                    exe.to_string_lossy()
                );
                if !reg(&["add", KEY, "/v", NAME, "/t", "REG_SZ", "/d", &command, "/f"]) {
                    return Err("Windows did not accept the entry.".into());
                }
            }
            Some(false) => {
                reg(&["delete", KEY, "/v", NAME, "/f"]);
            }
            None => {}
        }
        Ok(Autostart {
            on: reg(&["query", KEY, "/v", NAME]),
            possible: true,
            note: "Starts when you log in to Windows, because tools keep their sign-ins there."
                .into(),
        })
    }
}

#[cfg(not(any(target_os = "linux", windows)))]
mod system {
    use super::Autostart;

    pub fn start_service() -> bool {
        false
    }

    pub fn autostart(_on: Option<bool>) -> Result<Autostart, String> {
        Ok(Autostart {
            on: false,
            possible: false,
            note: "Not supported on this system yet.".into(),
        })
    }
}
