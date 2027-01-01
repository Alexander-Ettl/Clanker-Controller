//! Read individual files without changing either checkout. The editor chooses the local
//! project root, and the hub chooses the worktree and attachment directory for its chat.
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::Duration;

use clanker_core::chat_store::is_valid_chat_id;
use clanker_core::code_transfer as code;
use clanker_protocol::RpcError;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::agent_bridge_events::b64_encode;
use crate::hub_code::{code_err, HubCode, CHUNK};
use crate::hub_home::HubHome;

pub const READ: &str = "clanker/code.readFile";
pub const REQUEST: &str = "clanker/hub.requestFile";
pub const ANSWER: &str = "clanker/hub.fileAnswer";
pub const SEND: &str = "clanker/nodes.sendProjectFile";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadFile {
    chat_id: String,
    path: String,
    #[serde(default)]
    offset: u64,
    #[serde(default)]
    have_revision: Option<String>,
}

pub fn relative(raw: &str) -> Result<String, RpcError> {
    let path = raw.replace('\\', "/");
    let path = path.strip_prefix("./").unwrap_or(&path);
    if path.len() > 4096
        || path.contains(':')
        || path.chars().any(char::is_control)
        || crate::agent_bridge_files::is_denied_path(path)
        || path.split('/').any(|p| {
            p.is_empty()
                || p == "."
                || p == ".."
                || p.eq_ignore_ascii_case(".git")
                || p.ends_with([' ', '.'])
                || code::looks_secret(p)
        })
    {
        return Err(code_err("Choose a non-secret project-relative file."));
    }
    Ok(path.to_owned())
}

fn checked(root: &Path, rel: &str) -> Result<PathBuf, RpcError> {
    let root = root.canonicalize().map_err(code_err)?;
    let mut path = root.clone();
    for part in relative(rel)?.split('/') {
        path.push(part);
        let info = path.symlink_metadata().map_err(code_err)?;
        if info.is_symlink() || (info.is_dir() && path.join(".git").exists()) {
            return Err(code_err("Links and nested repositories are not shared."));
        }
    }
    let path = path.canonicalize().map_err(code_err)?;
    let meta = path.metadata().map_err(code_err)?;
    if !path.starts_with(&root) || !meta.is_file() || meta.len() > 100 * 1024 * 1024 {
        return Err(code_err("Expected a project file of at most 100 MiB."));
    }
    Ok(path)
}

pub fn source(
    dir: &Path,
    project: &str,
    origin: Option<&str>,
    raw: &str,
) -> Result<PathBuf, RpcError> {
    if !dir.is_absolute() {
        return Err(code_err("Missing workspace root."));
    }
    let rel = relative(raw)?;
    let root = code::repo_root(dir).map_err(code_err)?;
    if code::project_key(&root).map_err(code_err)? != project {
        return Err(code_err("This computer has a different project."));
    }
    if let (Some(expected), Some(url)) = (origin, code::read_identity(&root).origin) {
        if code::origin_key(&url) != expected {
            return Err(code_err("This checkout has a different origin."));
        }
    }
    let file = checked(dir, &rel)?;
    // The usual code transfer omits ignored outputs. Only allow recognized artifacts
    // through that boundary, never arbitrary ignored databases, logs or configuration.
    if !code::included_in_workspace(dir, &rel)
        && !code::temporary_media(&rel)
        && !matches!(
            file.extension()
                .and_then(|s| s.to_str())
                .unwrap_or_default()
                .to_ascii_lowercase()
                .as_str(),
            "png"
                | "jpg"
                | "jpeg"
                | "gif"
                | "webp"
                | "svg"
                | "avif"
                | "mp4"
                | "webm"
                | "mov"
                | "mp3"
                | "wav"
                | "pdf"
                | "glb"
                | "stl"
                | "step"
                | "stp"
                | "3mf"
                | "dxf"
                | "gcode"
                | "pptx"
                | "docx"
                | "xlsx"
                | "html"
        )
    {
        return Err(code_err(
            "Ignored non-artifact file. Attach it explicitly to share it.",
        ));
    }
    Ok(file)
}

fn strip_prefix_compat(path: &Path, base: &Path) -> Option<PathBuf> {
    if let Ok(rel) = path.strip_prefix(base) {
        return Some(rel.to_path_buf());
    }
    // VS Code URIs on Windows often lowercase drive letters (`c:/...`) while `place.dir` has `C:\...`.
    let norm = |p: &Path| {
        let s = p.to_string_lossy().replace('\\', "/");
        let s = s.trim_end_matches('/');
        let mut chars = s.chars();
        match (chars.next(), chars.next()) {
            (Some(drive), Some(':')) if drive.is_ascii_alphabetic() => {
                format!("{}:{}", drive.to_ascii_lowercase(), chars.as_str())
            }
            _ => s.to_owned(),
        }
    };
    let p_norm = norm(path);
    let b_norm = norm(base);
    p_norm
        .strip_prefix(&b_norm)
        .and_then(|rest| rest.strip_prefix('/'))
        .map(PathBuf::from)
}

pub fn read(code: &HubCode, p: ReadFile) -> Result<Value, RpcError> {
    if !is_valid_chat_id(&p.chat_id) {
        return Err(code_err("Invalid chat."));
    }
    let work = code.place(&p.chat_id).map_or_else(
        || code.home().loose().join(&p.chat_id),
        |place| PathBuf::from(place.dir),
    );
    let attachments = code.home().attachments().join(&p.chat_id);
    let path = Path::new(&p.path);
    let (root, rel) = if let Some(rel) = strip_prefix_compat(path, &attachments) {
        (&attachments, rel)
    } else if let Some(rel) = strip_prefix_compat(path, &work) {
        (&work, rel)
    } else {
        (&work, path.to_path_buf())
    };
    let extension = rel
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    if !matches!(
        extension.as_str(),
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "svg" | "bmp" | "avif"
    ) {
        return Err(code_err("Expected an image preview."));
    }
    let file = checked(root, &rel.to_string_lossy())?;
    let mut input = File::open(file).map_err(code_err)?;
    let meta = input.metadata().map_err(code_err)?;
    let size = meta.len();
    if p.offset > size || size > 25 * 1024 * 1024 {
        return Err(code_err("Invalid preview size or offset."));
    }
    let revision = format!("{}:{:?}", size, meta.modified().map_err(code_err)?);
    if p.offset == 0 && p.have_revision.as_deref() == Some(revision.as_str()) {
        return Ok(json!({"unchanged":true,"size":size,"revision":revision}));
    }
    input.seek(SeekFrom::Start(p.offset)).map_err(code_err)?;
    let mut data = vec![0; CHUNK.min((size - p.offset) as usize)];
    input.read_exact(&mut data).map_err(code_err)?;
    Ok(json!({"size":size,"revision":revision,"data":b64_encode(&data)}))
}

pub fn pull(args: &[String]) -> Result<String, String> {
    let [chat, turn, path, rest @ ..] = args else {
        return Err("Usage: clankerd pull-file CHAT TURN PROJECT_PATH [COMPUTER]".into());
    };
    if rest.len() > 1 {
        return Err("Quote project paths containing spaces.".into());
    }
    let reply = crate::link::ask(
        &HubHome::default_dir(),
        REQUEST,
        json!({"chatId":chat,"turnId":turn,"path":path,"computer":rest.first()}),
        Some(Duration::from_secs(50)),
    )?;
    Ok(reply.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_project_paths() {
        assert_eq!(
            relative(r"out\ui review\a.png").unwrap(),
            "out/ui review/a.png"
        );
        assert_eq!(
            relative(".github/workflows/ci.yml").unwrap(),
            ".github/workflows/ci.yml"
        );
        assert_eq!(
            strip_prefix_compat(
                Path::new("c:/work/chat/out/a.png"),
                Path::new(r"C:\work\chat")
            ),
            Some(PathBuf::from("out/a.png"))
        );
        for name in [
            "",
            "/",
            "../other.png",
            "out/../a.png",
            "C:/file.png",
            r"\\share\a.png",
            ".git/config",
            ".env",
            "credentials.json",
            "data/key.pem",
            "out/item:stream",
            "node_modules/file.png",
        ] {
            assert!(relative(name).is_err(), "{name}");
        }
    }
}
