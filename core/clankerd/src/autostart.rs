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

#[cfg(target_os = "macos")]
pub use system::start_in_login_session;

/// macOS keeps sign-ins (Keychain) in the session of the logged-in user, where an SSH session cannot read them, so launchd
/// starts the hub there: from a file the login reads when it is to come back, otherwise from one in the hub's own folder.
#[cfg(target_os = "macos")]
mod system {
    use std::ffi::{CStr, OsStr};
    use std::path::{Path, PathBuf};
    use std::process::{Command, Stdio};

    use clanker_core::process::locate;

    use super::Autostart;

    const LABEL: &str = "dev.clanker.hub";

    fn agent_file() -> PathBuf {
        locate::home()
            .join("Library/LaunchAgents")
            .join(format!("{LABEL}.plist"))
    }

    /// A test with a home of its own must not reach the real login session.
    fn at_home() -> bool {
        // SAFETY: the entry is read before anything else asks for one.
        let real = unsafe {
            let entry = libc::getpwuid(libc::getuid());
            if entry.is_null() || (*entry).pw_dir.is_null() {
                return false;
            }
            CStr::from_ptr((*entry).pw_dir).to_owned()
        };
        real.to_str()
            .is_ok_and(|dir| Path::new(dir) == locate::home())
    }

    fn launchctl(args: &[&OsStr]) -> bool {
        Command::new("/bin/launchctl")
            .args(args)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|s| s.success())
    }

    fn domain() -> String {
        // SAFETY: only reads the user's number.
        format!("gui/{}", unsafe { libc::getuid() })
    }

    /// `false` as well when nobody is logged in at the Mac.
    fn start(file: &Path) -> bool {
        let service = format!("{}/{LABEL}", domain());
        launchctl(&[
            "bootstrap".as_ref(),
            domain().as_ref(),
            file.as_os_str(),
        ])
            // It is known there already, from the login or an earlier start.
            || launchctl(&["kickstart".as_ref(), service.as_ref()])
    }

    pub fn start_service() -> bool {
        let file = agent_file();
        file.is_file() && at_home() && start(&file)
    }

    pub fn start_in_login_session(exe: &Path, dir: &Path) -> bool {
        if !at_home() {
            return false;
        }
        let file = dir.join("launchd.plist");
        let text = plist(&exe.to_string_lossy(), &dir.to_string_lossy(), false);
        if std::fs::read_to_string(&file).ok().as_deref() != Some(text.as_str()) {
            // launchd would go on with the old program.
            let service = format!("{}/{LABEL}", domain());
            launchctl(&["bootout".as_ref(), service.as_ref()]);
            if std::fs::write(&file, text).is_err() {
                return false;
            }
        }
        start(&file)
    }

    fn plist(exe: &str, dir: &str, stays: bool) -> String {
        let text = |raw: &str| {
            raw.replace('&', "&amp;")
                .replace('<', "&lt;")
                .replace('>', "&gt;")
        };
        let (exe, dir) = (text(exe), text(dir));
        let again = if stays {
            "  <key>KeepAlive</key>\n  <dict><key>SuccessfulExit</key><false/></dict>\n"
        } else {
            ""
        };
        format!(
            r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>{LABEL}</string>
  <key>ProgramArguments</key>
  <array><string>{exe}</string><string>hub</string><string>run</string></array>
  <key>RunAtLoad</key><true/>
{again}  <key>ProcessType</key><string>Interactive</string>
  <key>WorkingDirectory</key><string>{dir}</string>
  <key>StandardErrorPath</key><string>{dir}/hub.log</string>
</dict>
</plist>
"#
        )
    }

    pub fn autostart(on: Option<bool>) -> Result<Autostart, String> {
        let file = agent_file();
        match on {
            Some(true) => {
                let exe = std::env::current_exe().map_err(|e| e.to_string())?;
                if let Some(dir) = file.parent() {
                    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
                }
                let home = crate::hub_home::HubHome::standard();
                home.create().map_err(|e| e.to_string())?;
                let text = plist(&exe.to_string_lossy(), &home.dir().to_string_lossy(), true);
                std::fs::write(&file, text).map_err(|e| e.to_string())?;
            }
            // A hub that runs now goes on until the next login.
            Some(false) if file.exists() => {
                std::fs::remove_file(&file).map_err(|e| e.to_string())?;
            }
            _ => {}
        }
        Ok(Autostart {
            on: file.is_file(),
            possible: true,
            note: "Starts when you log in to the Mac, because tools keep their sign-ins there."
                .into(),
        })
    }

    #[cfg(test)]
    mod tests {
        #[test]
        fn macos_reads_the_file_it_is_given() {
            let dir = std::env::temp_dir().join(format!("clanker-plist-{}", std::process::id()));
            std::fs::create_dir_all(&dir).unwrap();
            for stays in [true, false] {
                let file = dir.join("a.plist");
                std::fs::write(
                    &file,
                    super::plist("/Users/a & b/<x>/clankerd", "/tmp/h", stays),
                )
                .unwrap();
                let read = std::process::Command::new("/usr/bin/plutil")
                    .args(["-extract", "ProgramArguments.0", "raw", "-o", "-"])
                    .arg(&file)
                    .output()
                    .unwrap();
                assert_eq!(
                    String::from_utf8_lossy(&read.stdout).trim(),
                    "/Users/a & b/<x>/clankerd"
                );
            }
            std::fs::remove_dir_all(dir).unwrap();
        }
    }
}

#[cfg(not(any(target_os = "linux", target_os = "macos", windows)))]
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
