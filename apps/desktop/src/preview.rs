//! Hybrid 3D / CAD preview contract (`PreviewSurface`) for Clanker Desktop.
//!
//! Per `docs/architecture-v1-gpui.md` (Option C — Hybrid), v1.0 reuses our
//! battle-tested 14k-LOC WebGPU/WebGL2 + OCCT WASM + Blender Cycles pipeline
//! (`extensions/chat/lib/clanker-preview.js` & `media/cad-viewer.js`) behind
//! this trait:
//! - Instant cached PNG raster cards render inside GPUI without Wayland
//!   child-webview clipping bugs.
//! - Interactive inspection (camera, 6 render modes, section, explode, measure,
//!   3D markup) opens in a dedicated inspector window.
//! - In v1.1, a pure-Rust `wgpu` STL/OBJ/GLB turntable fast path plugs into
//!   this exact same trait with zero UI churn.

use std::path::{Path, PathBuf};
use std::process::Command;

use serde::{Deserialize, Serialize};
use thiserror::Error;

#[derive(Debug, Error)]
pub enum PreviewError {
    #[error("unsupported 3D/2D preview format: {0}")]
    UnsupportedFormat(String),
    #[error("preview launcher not found (expected ~/.clanker/clanker-preview.js or extensions/chat/lib/clanker-preview.js)")]
    LauncherMissing,
    #[error("preview command failed: {0}")]
    CommandFailed(String),
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum PreviewKind {
    Cad3d,
    Cad2d,
    Blender,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum ThumbnailState {
    Cached(PathBuf),
    Pending,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetMetadata {
    pub path: PathBuf,
    pub kind: PreviewKind,
    pub triangles: Option<u64>,
    pub parts: Option<u64>,
    pub watertight: Option<bool>,
    pub bounds_mm: Option<[f64; 3]>,
}

/// Strategy-agnostic 3D/2D preview surface used by the GPUI desktop UI.
pub trait PreviewSurface: Send + Sync {
    /// Returns a cached PNG card path if already rendered, or `Pending`.
    fn thumbnail(&self, asset_path: &Path) -> Result<ThumbnailState, PreviewError>;

    /// Renders (or refreshes) the thumbnail PNG into the cache and returns its path.
    fn render_thumbnail(
        &self,
        asset_path: &Path,
        view: &str,
        mode: &str,
    ) -> Result<PathBuf, PreviewError>;

    /// Queries geometry/drawing metadata via `clanker-preview inspect --json`.
    fn inspect_metadata(&self, asset_path: &Path) -> Result<AssetMetadata, PreviewError>;

    /// Launches the interactive inspector for `asset_path`.
    fn open_inspector(&self, asset_path: &Path) -> Result<(), PreviewError>;
}

/// Classifies a file extension into our supported 3D/2D/Blender preview pipeline.
pub fn classify_asset(path: &Path) -> Option<PreviewKind> {
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    match ext.as_str() {
        "stl" | "obj" | "step" | "stp" | "igs" | "iges" | "3mf" | "ply" | "glb" | "gltf"
        | "off" | "amf" => Some(PreviewKind::Cad3d),
        "dxf" | "dwg" | "svg" | "gbr" | "gtl" | "gbl" | "gts" | "gbs" | "gto" | "gbo" | "gko"
        | "drl" | "xln" => Some(PreviewKind::Cad2d),
        "blend" => Some(PreviewKind::Blender),
        _ => None,
    }
}

/// Default v1.0 Hybrid `PreviewSurface` backed by `clanker-preview.js` + cached PNG cards.
#[derive(Debug, Clone)]
pub struct HybridPreviewSurface {
    pub cache_dir: PathBuf,
    pub launcher_script: Option<PathBuf>,
    pub node_bin: String,
}

impl HybridPreviewSurface {
    pub fn new(cache_dir: PathBuf, repo_root: Option<&Path>) -> Self {
        let launcher_script = find_preview_launcher(repo_root);
        Self {
            cache_dir,
            launcher_script,
            node_bin: std::env::var("CLANKER_NODE_BIN").unwrap_or_else(|_| "node".to_owned()),
        }
    }

    pub fn cache_path_for(&self, asset_path: &Path, view: &str, mode: &str) -> PathBuf {
        let stem = asset_path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("asset")
            .chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                    c
                } else {
                    '_'
                }
            })
            .collect::<String>();
        let hash = fnv1a_hex(&asset_path.to_string_lossy());
        self.cache_dir
            .join(format!("{stem}-{hash}-{view}-{mode}.png"))
    }
}

impl PreviewSurface for HybridPreviewSurface {
    fn thumbnail(&self, asset_path: &Path) -> Result<ThumbnailState, PreviewError> {
        let _ = classify_asset(asset_path)
            .ok_or_else(|| PreviewError::UnsupportedFormat(asset_path.display().to_string()))?;
        let candidate = self.cache_path_for(asset_path, "iso", "studio");
        if candidate.is_file() {
            Ok(ThumbnailState::Cached(candidate))
        } else {
            Ok(ThumbnailState::Pending)
        }
    }

    fn render_thumbnail(
        &self,
        asset_path: &Path,
        view: &str,
        mode: &str,
    ) -> Result<PathBuf, PreviewError> {
        let _ = classify_asset(asset_path)
            .ok_or_else(|| PreviewError::UnsupportedFormat(asset_path.display().to_string()))?;
        let launcher = self
            .launcher_script
            .as_ref()
            .ok_or(PreviewError::LauncherMissing)?;
        std::fs::create_dir_all(&self.cache_dir)?;
        let out_path = self.cache_path_for(asset_path, view, mode);
        let output = Command::new(&self.node_bin)
            .arg(launcher)
            .arg("render")
            .arg(asset_path)
            .arg("--view")
            .arg(view)
            .arg("--mode")
            .arg(mode)
            .arg("--out")
            .arg(&out_path)
            .output()?;
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            return Err(PreviewError::CommandFailed(stderr.trim().to_owned()));
        }
        Ok(out_path)
    }

    fn inspect_metadata(&self, asset_path: &Path) -> Result<AssetMetadata, PreviewError> {
        let kind = classify_asset(asset_path)
            .ok_or_else(|| PreviewError::UnsupportedFormat(asset_path.display().to_string()))?;
        let launcher = self
            .launcher_script
            .as_ref()
            .ok_or(PreviewError::LauncherMissing)?;
        let output = Command::new(&self.node_bin)
            .arg(launcher)
            .arg("inspect")
            .arg(asset_path)
            .arg("--json")
            .output()?;
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            return Err(PreviewError::CommandFailed(stderr.trim().to_owned()));
        }
        let parsed: serde_json::Value = serde_json::from_slice(&output.stdout)
            .map_err(|e| PreviewError::CommandFailed(format!("invalid inspect JSON: {e}")))?;
        let bounds = parsed.get("size").and_then(|s| {
            Some([
                s.get("x")?.as_f64()?,
                s.get("y")?.as_f64()?,
                s.get("z")?.as_f64()?,
            ])
        });
        Ok(AssetMetadata {
            path: asset_path.to_path_buf(),
            kind,
            triangles: parsed.get("triangles").and_then(|v| v.as_u64()),
            parts: parsed.get("parts").and_then(|v| v.as_u64()),
            watertight: parsed.get("watertight").and_then(|v| v.as_bool()),
            bounds_mm: bounds,
        })
    }

    fn open_inspector(&self, asset_path: &Path) -> Result<(), PreviewError> {
        let _ = classify_asset(asset_path)
            .ok_or_else(|| PreviewError::UnsupportedFormat(asset_path.display().to_string()))?;
        // Opens the rendered card or hands off to the OS default viewer / browser inspector.
        let card = match self.thumbnail(asset_path)? {
            ThumbnailState::Cached(path) => path,
            ThumbnailState::Pending => self.render_thumbnail(asset_path, "iso", "studio")?,
        };
        #[cfg(target_os = "linux")]
        let mut cmd = {
            let mut c = Command::new("xdg-open");
            c.arg(&card);
            c
        };
        #[cfg(target_os = "macos")]
        let mut cmd = {
            let mut c = Command::new("open");
            c.arg(&card);
            c
        };
        #[cfg(target_os = "windows")]
        let mut cmd = {
            let mut c = Command::new("cmd");
            c.args(["/C", "start", ""]).arg(&card);
            c
        };
        cmd.spawn()?;
        Ok(())
    }
}

fn find_preview_launcher(repo_root: Option<&Path>) -> Option<PathBuf> {
    if let Some(root) = repo_root {
        for rel in [
            "extensions/chat/out/lib/clanker-preview.js",
            "extensions/chat/lib/clanker-preview.ts",
        ] {
            let local = root.join(rel);
            if local.is_file() {
                return Some(local);
            }
        }
    }
    if let Ok(home) = std::env::var("HOME").or_else(|_| std::env::var("USERPROFILE")) {
        let installed = PathBuf::from(home).join(".clanker/clanker-preview.js");
        if installed.is_file() {
            return Some(installed);
        }
    }
    None
}

fn fnv1a_hex(input: &str) -> String {
    let mut hash: u64 = 0xcbf29ce484222325;
    for byte in input.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("{hash:016x}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_supported_cad_and_blender_formats() {
        assert_eq!(
            classify_asset(Path::new("part.STEP")),
            Some(PreviewKind::Cad3d)
        );
        assert_eq!(
            classify_asset(Path::new("mesh.glb")),
            Some(PreviewKind::Cad3d)
        );
        assert_eq!(
            classify_asset(Path::new("board.gtl")),
            Some(PreviewKind::Cad2d)
        );
        assert_eq!(
            classify_asset(Path::new("drawing.dxf")),
            Some(PreviewKind::Cad2d)
        );
        assert_eq!(
            classify_asset(Path::new("scene.blend")),
            Some(PreviewKind::Blender)
        );
        assert_eq!(classify_asset(Path::new("notes.txt")), None);
    }

    #[test]
    fn hybrid_surface_reports_pending_then_cached() {
        let dir =
            std::env::temp_dir().join(format!("clanker-preview-surface-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let surface = HybridPreviewSurface::new(dir.clone(), None);
        let asset = Path::new("/tmp/bracket.step");

        assert_eq!(surface.thumbnail(asset).unwrap(), ThumbnailState::Pending);
        let target = surface.cache_path_for(asset, "iso", "studio");
        std::fs::write(&target, b"fake-png").unwrap();
        assert_eq!(
            surface.thumbnail(asset).unwrap(),
            ThumbnailState::Cached(target)
        );
        assert!(matches!(
            surface.thumbnail(Path::new("readme.md")),
            Err(PreviewError::UnsupportedFormat(_))
        ));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
