//! Finds the agent tools installed on this machine (port of `extensions/chat/lib/binary-locator.ts`).
//!
//! A machine that runs work for another one resolves its own tools: a path from the sending computer
//! means nothing here, and each tool must run with the login that belongs to this machine.

use std::cmp::Ordering;
use std::collections::BTreeMap;
use std::env;
use std::ffi::OsString;
use std::fs;
use std::path::{Path, PathBuf};

/// Agents the daemon can start on its own, with the name of their command.
pub const AGENTS: [(&str, &str); 5] = [
    ("claude", "claude"),
    ("codex", "codex"),
    ("gemini", "agy"),
    ("copilot", "copilot"),
    ("grok", "grok"),
];

pub fn command_name(agent: &str) -> Option<&'static str> {
    AGENTS
        .iter()
        .find(|(id, _)| *id == agent)
        .map(|(_, command)| *command)
}

pub fn home() -> PathBuf {
    let keys: [&str; 2] = if cfg!(windows) {
        ["USERPROFILE", "HOME"]
    } else {
        ["HOME", "USERPROFILE"]
    };
    keys.iter()
        .find_map(|k| env::var_os(k).filter(|v| !v.is_empty()))
        .map_or_else(|| PathBuf::from("."), PathBuf::from)
}

#[cfg(unix)]
fn usable(file: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    fs::metadata(file).is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
}

#[cfg(not(unix))]
fn usable(file: &Path) -> bool {
    file.is_file()
}

/// `2.1.358` sorts after `2.1.99`.
fn natural_cmp(a: &str, b: &str) -> Ordering {
    let split = |s: &str| -> Vec<(bool, String)> {
        let mut out: Vec<(bool, String)> = Vec::new();
        for ch in s.chars() {
            let digit = ch.is_ascii_digit();
            match out.last_mut() {
                Some((d, text)) if *d == digit => text.push(ch),
                _ => out.push((digit, ch.to_string())),
            }
        }
        out
    };
    let (a, b) = (split(a), split(b));
    for (x, y) in a.iter().zip(&b) {
        let order = if x.0 && y.0 {
            let (m, n) = (x.1.trim_start_matches('0'), y.1.trim_start_matches('0'));
            m.len().cmp(&n.len()).then_with(|| m.cmp(n))
        } else {
            x.1.cmp(&y.1)
        };
        if order != Ordering::Equal {
            return order;
        }
    }
    a.len().cmp(&b.len())
}

fn newest_first(dir: &Path, prefix: &str) -> Vec<(String, PathBuf)> {
    let mut found: Vec<(String, PathBuf)> = fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| e.file_name().into_string().ok().map(|n| (n, e.path())))
        .filter(|(name, _)| name.starts_with(prefix))
        .collect();
    found.sort_by(|a, b| natural_cmp(&b.0, &a.0));
    found
}

fn in_extensions(home: &Path, prefix: &str, rel: &[&str]) -> Vec<PathBuf> {
    let mut found: Vec<(String, PathBuf)> = [".antigravity-ide", ".antigravity", ".vscode"]
        .iter()
        .flat_map(|root| newest_first(&home.join(root).join("extensions"), prefix))
        .collect();
    found.sort_by(|a, b| natural_cmp(&b.0, &a.0));
    found
        .into_iter()
        .map(|(_, dir)| rel.iter().fold(dir, |p, part| p.join(part)))
        .collect()
}

/// Folders install scripts and `npm install -g` use, besides PATH.
pub fn extra_bin_dirs(home: &Path) -> Vec<PathBuf> {
    if cfg!(windows) {
        let roaming = env::var_os("APPDATA")
            .map_or_else(|| home.join("AppData").join("Roaming"), PathBuf::from);
        let local = env::var_os("LOCALAPPDATA")
            .map_or_else(|| home.join("AppData").join("Local"), PathBuf::from);
        return vec![
            home.join(".local").join("bin"),
            roaming.join("npm"),
            local.join("agy").join("bin"),
            home.join(".grok").join("bin"),
            local.join("Programs").join("copilot"),
            local.join("Programs").join("Claude"),
        ];
    }
    let mut dirs = vec![
        home.join(".local/bin"),
        home.join(".npm-global/bin"),
        home.join(".grok/bin"),
    ];
    if let Some(prefix) = env::var_os("NPM_CONFIG_PREFIX") {
        dirs.push(PathBuf::from(prefix).join("bin"));
    }
    dirs.extend([home.join(".volta/bin"), home.join(".bun/bin")]);
    let nvm = env::var_os("NVM_DIR").map_or_else(|| home.join(".nvm"), PathBuf::from);
    dirs.extend(
        newest_first(&nvm.join("versions/node"), "")
            .into_iter()
            .map(|(_, dir)| dir.join("bin")),
    );
    dirs.extend(
        [
            "/usr/local/bin",
            "/opt/homebrew/bin",
            "/usr/bin",
            "/bin",
            "/snap/bin",
        ]
        .map(PathBuf::from),
    );
    dirs
}

/// PATH plus the usual install folders. A service or an SSH command starts without the shell profile.
pub fn full_path() -> OsString {
    let current = env::var_os("PATH").unwrap_or_default();
    let mut dirs: Vec<PathBuf> = env::split_paths(&current)
        .filter(|p| !p.as_os_str().is_empty())
        .collect();
    for dir in extra_bin_dirs(&home()) {
        if !dirs.contains(&dir) && dir.is_dir() {
            dirs.push(dir);
        }
    }
    env::join_paths(dirs).unwrap_or(current)
}

fn on_path(name: &str) -> Vec<PathBuf> {
    let names: Vec<String> = if cfg!(windows) {
        vec![format!("{name}.exe"), format!("{name}.cmd")]
    } else {
        vec![name.to_owned()]
    };
    env::split_paths(&full_path())
        .flat_map(|dir| names.iter().map(move |n| dir.join(n)).collect::<Vec<_>>())
        .collect()
}

fn candidates(agent: &str) -> Vec<PathBuf> {
    let Some(command) = command_name(agent) else {
        return Vec::new();
    };
    let home = home();
    let mut found = on_path(command);
    match agent {
        "claude" => {
            let exe = if cfg!(windows) {
                "claude.exe"
            } else {
                "claude"
            };
            found.extend(in_extensions(
                &home,
                "anthropic.claude-code-",
                &["resources", "native-binary", exe],
            ));
        }
        "codex" => {
            let arch = if cfg!(target_arch = "aarch64") {
                "aarch64"
            } else {
                "x86_64"
            };
            let (os, exe) = if cfg!(windows) {
                ("windows", "codex.exe")
            } else if cfg!(target_os = "macos") {
                ("macos", "codex")
            } else {
                ("linux", "codex")
            };
            found.extend(in_extensions(
                &home,
                "openai.chatgpt-",
                &["bin", &format!("{os}-{arch}"), exe],
            ));
            #[cfg(target_os = "macos")]
            found.extend([
                PathBuf::from("/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex"),
                home.join("Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex"),
                PathBuf::from("/Applications/Codex.app/Contents/Resources/codex"),
                home.join("Applications/Codex.app/Contents/Resources/codex"),
                PathBuf::from("/Applications/Codex.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex"),
                home.join("Applications/Codex.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex"),
            ]);
        }
        "gemini" if cfg!(windows) => found.push(
            home.join(".gemini")
                .join("antigravity-ide")
                .join("bin")
                .join("agy.exe"),
        ),
        _ => {}
    }
    found
}

/// VS Code puts a `copilot` on PATH that only says the real one is missing.
fn is_shim(file: &Path) -> bool {
    fs::canonicalize(file).is_ok_and(|real| real.to_string_lossy().contains("copilot-shim"))
}

/// A program on PATH or in the usual install folders.
pub fn find_command(name: &str) -> Option<PathBuf> {
    on_path(name).into_iter().find(|file| usable(file))
}

/// The tool this machine would use for `agent`.
pub fn locate(agent: &str) -> Option<PathBuf> {
    candidates(agent)
        .into_iter()
        .find(|file| usable(file) && !(agent == "copilot" && is_shim(file)))
}

pub fn locate_all() -> BTreeMap<&'static str, PathBuf> {
    AGENTS
        .iter()
        .filter_map(|(agent, _)| locate(agent).map(|path| (*agent, path)))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn versions_sort_by_number() {
        let mut names = ["v9.1.0", "v24.2.0", "v24.10.0", "v24.10"];
        names.sort_by(|a, b| natural_cmp(b, a));
        assert_eq!(names, ["v24.10.0", "v24.10", "v24.2.0", "v9.1.0"]);
    }

    #[test]
    fn only_known_agents_are_looked_up() {
        assert_eq!(command_name("gemini"), Some("agy"));
        assert!(locate("sh").is_none() && locate("../bin/sh").is_none());
    }
}
