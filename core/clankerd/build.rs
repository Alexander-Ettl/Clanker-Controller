//! Puts the hub's web page into the program.
//!
//! The page is TypeScript in `apps/hub-web`. Node removes the types (`scripts/build-hub-web.mts`). Without Node the
//! program still builds and its page says what is missing; a release checks that it is there (`"web"` in `--version`).

use std::path::{Path, PathBuf};
use std::process::Command;
use std::{env, fs};

use sha2::{Digest, Sha256};

const FILES: &[(&str, &str)] = &[
    ("index.html", "text/html; charset=utf-8"),
    ("app.js", "text/javascript; charset=utf-8"),
    ("dom.js", "text/javascript; charset=utf-8"),
    ("markdown.js", "text/javascript; charset=utf-8"),
    ("overview.js", "text/javascript; charset=utf-8"),
    ("view.js", "text/javascript; charset=utf-8"),
    ("style.css", "text/css; charset=utf-8"),
    ("icon.svg", "image/svg+xml"),
    ("icon.png", "image/png"),
    ("agent-claude.svg", "image/svg+xml"),
    ("agent-codex.svg", "image/svg+xml"),
    ("agent-gemini.svg", "image/svg+xml"),
    ("agent-copilot.svg", "image/svg+xml"),
    ("agent-grok.svg", "image/svg+xml"),
    ("manifest.webmanifest", "application/manifest+json"),
];

fn build_page(root: &Path, out: &Path) -> Result<(), String> {
    let done = Command::new(env::var_os("NODE").unwrap_or_else(|| "node".into()))
        .arg(root.join("scripts/build-hub-web.mts"))
        .arg(out)
        .output()
        .map_err(|e| format!("node: {e}"))?;
    if done.status.success() {
        Ok(())
    } else {
        Err(String::from_utf8_lossy(&done.stderr)
            .lines()
            .filter(|l| !l.trim().is_empty())
            .take(3)
            .collect::<Vec<_>>()
            .join(" | "))
    }
}

fn main() {
    let root = PathBuf::from(env::var("CARGO_MANIFEST_DIR").unwrap()).join("../..");
    let out = PathBuf::from(env::var("OUT_DIR").unwrap());
    let page = out.join("hub-web");
    for path in [
        "apps/hub-web",
        "scripts/build-hub-web.mts",
        "extensions/chat/webview-src/scripts/agent-icons.ts",
        "extensions/chat/lib/acp-catalog.ts",
        "extensions/chat/media/icon.png",
        "extensions/chat/media/clanker-dark.svg",
    ] {
        println!("cargo:rerun-if-changed={}", root.join(path).display());
    }
    println!("cargo:rerun-if-env-changed=NODE");
    let _ = fs::remove_dir_all(&page);
    fs::create_dir_all(&page).unwrap();
    let built = build_page(&root, &page);
    if let Err(why) = &built {
        println!("cargo:warning=built without the hub's web page (needs Node 24): {why}");
        fs::write(
            page.join("index.html"),
            "<!doctype html><title>Clanker</title><p>This build of clankerd has no web page.",
        )
        .unwrap();
    }
    let mut code = format!("pub const PAGE_BUILT: bool = {};\n", built.is_ok());
    code.push_str(
        "type WebAsset = (&'static str, &'static str, &'static str, &'static [u8], Option<&'static [u8]>);\n",
    );
    code.push_str("const ASSETS: &[WebAsset] = &[\n");
    for (name, mime) in FILES {
        let path = page.join(name);
        let Ok(bytes) = fs::read(&path) else { continue };
        let tag: String = Sha256::digest(&bytes)
            .iter()
            .take(8)
            .map(|b| format!("{b:02x}"))
            .collect();
        let gz_path = page.join(format!("{name}.gz"));
        let gz_expr = if gz_path.is_file() {
            format!("Some(include_bytes!({:?}))", gz_path.display().to_string())
        } else {
            "None".to_owned()
        };
        code.push_str(&format!(
            "    ({:?}, {mime:?}, {tag:?}, include_bytes!({:?}), {gz_expr}),\n",
            format!("/{name}"),
            path.display().to_string()
        ));
    }
    code.push_str("];\n");
    fs::write(out.join("web_assets.rs"), code).unwrap();
}
