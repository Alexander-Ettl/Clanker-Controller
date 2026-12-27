//! `clankerd sign-in <tool>`: starts a tool's own sign-in in the terminal it was called from.
//!
//! Every computer signs in once by itself. The tool talks to its provider directly and keeps the
//! result where it always does; nothing here sees, copies or passes on a login.

use std::path::PathBuf;
use std::process::Command;

use clanker_core::process::locate;

/// A computer that is only reached over SSH has no browser, so tools that offer a code to type in
/// elsewhere get asked for it. `None`: this tool has no sign-in command and asks when it starts.
fn arguments(agent: &str) -> Option<&'static [&'static str]> {
    match agent {
        "claude" => Some(&["auth", "login"]),
        "codex" => Some(&["login", "--device-auth"]),
        "copilot" => Some(&["login"]),
        "gemini" => Some(&["login"]),
        "grok" => Some(&["login", "--oauth"]),
        "gh" => Some(&["auth", "login"]),
        _ => None,
    }
}

fn program(agent: &str) -> Option<PathBuf> {
    if agent == "gh" {
        locate::find_command("gh")
    } else {
        locate::locate(agent)
    }
}

fn has_login(program: &std::path::Path) -> bool {
    Command::new(program)
        .arg("--help")
        .output()
        .is_ok_and(|out| {
            let text = [out.stdout, out.stderr].concat();
            String::from_utf8_lossy(&text)
                .lines()
                .any(|line| line.trim_start().starts_with("login "))
        })
}

// Runs in a terminal in front of a person, not in the daemon.
#[allow(clippy::print_stderr)]
pub fn run(agent: &str) -> i32 {
    if agent != "gh" && locate::command_name(agent).is_none() {
        eprintln!("clankerd: unknown tool `{agent}`");
        return 2;
    }
    let Some(program) = program(agent) else {
        eprintln!(
            "{} is not installed on this computer.",
            locate::command_name(agent).unwrap_or(agent)
        );
        return 3;
    };
    let mut command = Command::new(&program);
    // Older versions of agy have no `login`; started plainly they ask how to sign in.
    let plain = agent == "gemini" && !has_login(&program);
    if !plain {
        command.args(arguments(agent).unwrap_or_default());
    }
    command.env("PATH", locate::full_path());
    match command.status() {
        Ok(status) => status.code().unwrap_or(1),
        Err(err) => {
            eprintln!("{} does not start: {err}", program.display());
            1
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_known_tools_start_and_none_gets_a_credential() {
        assert_eq!(run("sh"), 2);
        assert_eq!(run("../claude"), 2);
        for (agent, _) in locate::AGENTS {
            for argument in arguments(agent).unwrap_or_default() {
                assert!(
                    !argument.contains("token") && !argument.contains("key"),
                    "{agent} {argument}"
                );
            }
        }
    }
}
