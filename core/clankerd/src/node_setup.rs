//! Puts `clankerd` on another machine over SSH.
//!
//! Everything goes into `~/.clanker/bin` of the account the user signs in with: no administrator
//! rights, no service, no change to the shell. Removing that folder removes it again.

use std::collections::BTreeMap;
use std::io::{Read, Write};
use std::process::Stdio;
use std::sync::mpsc;
use std::thread;
use std::time::Duration;

use clanker_protocol::RpcError;
use flate2::write::GzEncoder;
use flate2::Compression;
use serde_json::{json, Value};

use crate::nodes::{explain_ssh_failure, NodeRecord, ERR_LINK, ERR_UNREACHABLE};

pub const ERR_NO_BINARY: &str = "NODE_NO_BINARY";
const SHORT: Duration = Duration::from_secs(40);
const UPLOAD: Duration = Duration::from_secs(600);

struct Output {
    ok: bool,
    code: Option<i32>,
    stdout: String,
    stderr: String,
}

fn ssh_run(
    node: &NodeRecord,
    command: &str,
    input: Vec<u8>,
    limit: Duration,
) -> Result<Output, RpcError> {
    let mut child = node
        .ssh()
        .arg(command)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| RpcError::new(ERR_LINK, format!("SSH could not start: {e}")))?;
    if let Some(mut stdin) = child.stdin.take() {
        thread::spawn(move || {
            let _ = stdin.write_all(&input);
        });
    }
    let drain = |pipe: Option<Box<dyn Read + Send>>| {
        let (tx, rx) = mpsc::channel();
        thread::spawn(move || {
            let mut bytes = Vec::new();
            if let Some(pipe) = pipe {
                let _ = pipe.take(1024 * 1024).read_to_end(&mut bytes);
            }
            let _ = tx.send(String::from_utf8_lossy(&bytes).into_owned());
        });
        rx
    };
    let out = drain(
        child
            .stdout
            .take()
            .map(|p| Box::new(p) as Box<dyn Read + Send>),
    );
    let err = drain(
        child
            .stderr
            .take()
            .map(|p| Box::new(p) as Box<dyn Read + Send>),
    );
    let Ok(stdout) = out.recv_timeout(limit) else {
        let _ = child.kill();
        let _ = child.wait();
        return Err(RpcError::new(
            ERR_UNREACHABLE,
            format!("{} took too long to answer.", node.host),
        ));
    };
    let status = child
        .wait()
        .map_err(|e| RpcError::new(ERR_LINK, e.to_string()))?;
    Ok(Output {
        ok: status.success(),
        code: status.code(),
        stdout,
        stderr: err.recv_timeout(Duration::from_secs(5)).unwrap_or_default(),
    })
}

fn unix_platform(text: &str) -> Option<String> {
    let line = text.lines().rev().find(|l| !l.trim().is_empty())?;
    let mut words = line.split_whitespace();
    let os = match words.next()? {
        "Linux" => "linux",
        "Darwin" => "darwin",
        _ => return None,
    };
    let arch = match words.next()? {
        "x86_64" | "amd64" => "x64",
        "aarch64" | "arm64" => "arm64",
        _ => return None,
    };
    Some(format!("{os}-{arch}"))
}

/// Learns the system of the other machine without assuming a shell.
pub fn detect(node: &NodeRecord) -> Result<String, RpcError> {
    node.validate()?;
    let first = ssh_run(node, "uname -sm", Vec::new(), SHORT)?;
    if let Some(found) = unix_platform(&first.stdout) {
        return Ok(found);
    }
    if first.code == Some(255) {
        return Err(explain_ssh_failure(&first.stderr, first.code, node));
    }
    // Works from cmd.exe and from PowerShell.
    let second = ssh_run(
        node,
        "cmd /c echo %PROCESSOR_ARCHITECTURE%",
        Vec::new(),
        SHORT,
    )?;
    // cmd.exe as the login shell adds a quote at the end.
    match second
        .stdout
        .trim()
        .trim_matches('"')
        .to_ascii_uppercase()
        .as_str()
    {
        "AMD64" => Ok("win32-x64".to_owned()),
        "ARM64" => Ok("win32-arm64".to_owned()),
        _ => Err(RpcError::new(
            ERR_NO_BINARY,
            format!("Clanker does not run on the system of {}.", node.host),
        )),
    }
}

/// A tar archive with one executable file. Windows and Unix both unpack it from standard input.
fn tar_with(name: &str, data: &[u8]) -> Vec<u8> {
    let mut head = [0u8; 512];
    let mut put = |at: usize, text: &[u8]| head[at..at + text.len()].copy_from_slice(text);
    put(0, name.as_bytes());
    put(100, b"0000755\0");
    put(108, b"0000000\0");
    put(116, b"0000000\0");
    put(124, format!("{:011o}\0", data.len()).as_bytes());
    put(136, b"00000000000\0");
    put(148, b"        ");
    put(156, b"0");
    put(257, b"ustar\x0000");
    let sum: u32 = head.iter().map(|b| u32::from(*b)).sum();
    head[148..156].copy_from_slice(format!("{sum:06o}\0 ").as_bytes());
    let mut out = Vec::with_capacity(data.len() + 2048);
    out.extend_from_slice(&head);
    out.extend_from_slice(data);
    out.resize(out.len().div_ceil(512) * 512 + 1024, 0);
    out
}

/// Installs or updates `clankerd` and returns the record with the platform filled in.
///
/// `binaries` maps a platform to a file on this computer. A running hub keeps working: its file is
/// moved aside, and [`crate::link`] replaces the process as soon as nothing runs in it.
pub fn install(
    node: &NodeRecord,
    binaries: &BTreeMap<String, String>,
) -> Result<NodeRecord, RpcError> {
    let platform = detect(node)?;
    let own = (platform == crate::node_info::platform())
        .then(std::env::current_exe)
        .and_then(Result::ok);
    let file = binaries
        .get(&platform)
        .map(std::path::PathBuf::from)
        .or(own)
        .ok_or_else(|| {
            // The editor can fetch the build and try again; the platform tells it which one.
            RpcError {
                data: Some(json!({ "platform": platform })),
                ..RpcError::new(
                    ERR_NO_BINARY,
                    format!("This computer has no Clanker build for {platform}."),
                )
            }
        })?;
    let bytes = std::fs::read(&file).map_err(|e| {
        RpcError::new(
            ERR_NO_BINARY,
            format!("Cannot read {}: {e}", file.display()),
        )
    })?;
    let mut installed = node.clone();
    installed.platform = Some(platform.clone());
    installed.command = None;
    let mut version_stdout = String::new();
    let done = if platform.starts_with("win32") {
        // A running program can be renamed but not replaced.
        let stamp = crate::state::now_unix_ms();
        let archive = tar_with(".clanker/bin/clankerd-new.exe", &bytes);
        let sent = ssh_run(node, "tar -xf -", archive, UPLOAD)?;
        if !sent.ok {
            return Err(explain_ssh_failure(&sent.stderr, sent.code, node));
        }
        ssh_run(
            node,
            &format!(
                "cmd /c \"cd .clanker\\bin & del /q clankerd-old-*.exe 2>nul & ren clankerd.exe clankerd-old-{stamp}.exe 2>nul & ren clankerd-new.exe clankerd.exe\""
            ),
            Vec::new(),
            SHORT,
        )?
    } else {
        let archive = tar_with(".clanker/bin/clankerd-new", &bytes);
        let plain_cmd = "sh -c 'umask 077 && mkdir -p .clanker/bin && tar -xf - && chmod 755 .clanker/bin/clankerd-new && mv -f .clanker/bin/clankerd-new .clanker/bin/clankerd && .clanker/bin/clankerd --version'";
        let gz_cmd = "sh -c 'umask 077 && mkdir -p .clanker/bin && tar -xzf - && chmod 755 .clanker/bin/clankerd-new && mv -f .clanker/bin/clankerd-new .clanker/bin/clankerd && .clanker/bin/clankerd --version'";
        let mut gz = GzEncoder::new(Vec::with_capacity(archive.len() / 2), Compression::fast());
        let compressed = gz
            .write_all(&archive)
            .and_then(|()| gz.finish())
            .ok();
        let out = match compressed {
            Some(gz_bytes) => {
                let first = ssh_run(node, gz_cmd, gz_bytes, UPLOAD)?;
                // Minimal containers without `gzip` fail `tar -xzf`; fall back once to plain tar.
                if !first.ok
                    && first.code != Some(255)
                    && first.stderr.to_ascii_lowercase().contains("gzip")
                {
                    ssh_run(node, plain_cmd, archive, UPLOAD)?
                } else {
                    first
                }
            }
            None => ssh_run(node, plain_cmd, archive, UPLOAD)?,
        };
        if out.ok {
            version_stdout.clone_from(&out.stdout);
        }
        out
    };
    if !done.ok {
        return Err(explain_ssh_failure(&done.stderr, done.code, node));
    }
    let has_version = |text: &str| {
        text.lines()
            .find_map(|l| serde_json::from_str::<Value>(l).ok())
            .and_then(|v| v["version"].as_str().map(str::to_owned))
    };
    let version = has_version(&version_stdout).or_else(|| {
        ssh_run(
            &installed,
            &format!("{} --version", installed.remote_command()),
            Vec::new(),
            SHORT,
        )
        .ok()
        .and_then(|check| has_version(&check.stdout))
    });
    if version.is_none() {
        return Err(RpcError::new(
            ERR_LINK,
            format!(
                "Clanker was copied to {} but does not start there: {}",
                node.host,
                done.stderr.trim().chars().take(300).collect::<String>()
            ),
        ));
    }
    Ok(installed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn systems_are_recognised() {
        assert_eq!(
            unix_platform("Linux x86_64\n").as_deref(),
            Some("linux-x64")
        );
        assert_eq!(
            unix_platform("welcome\nDarwin arm64\n").as_deref(),
            Some("darwin-arm64")
        );
        assert_eq!(unix_platform("FreeBSD amd64"), None);
        assert_eq!(unix_platform(""), None);
    }

    #[test]
    fn the_archive_is_one_that_tar_reads() {
        let dir = std::env::temp_dir().join(format!("clanker-tar-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let mut child = std::process::Command::new("tar")
            .args(["-xf", "-"])
            .current_dir(&dir)
            .stdin(Stdio::piped())
            .spawn()
            .unwrap();
        let data = vec![7u8; 1500];
        child
            .stdin
            .take()
            .unwrap()
            .write_all(&tar_with(".clanker/bin/x", &data))
            .unwrap();
        assert!(child.wait().unwrap().success());
        assert_eq!(std::fs::read(dir.join(".clanker/bin/x")).unwrap(), data);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
