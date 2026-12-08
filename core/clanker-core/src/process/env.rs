//! Cross-platform CLI environment preparation and Windows `.cmd` shim resolution.
//!
//! Direct port of `ai-chat-panel/lib/git-env.js`, `ai-chat-panel/lib/cli-env.js`,
//! and `ai-chat-panel/lib/binary-locator.js` (`resolveShim`, `headlessEnv`).

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

/// Result of inspecting and repairing `GIT_CONFIG_COUNT` / `GIT_CONFIG_KEY_n` / `GIT_CONFIG_VALUE_n`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct GitConfigRepairResult {
    pub repaired: bool,
    pub dropped: bool,
    pub filled: usize,
}

fn is_ascii_digits(s: &str) -> bool {
    !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit())
}

fn is_git_config_indexed_var(name: &str) -> bool {
    if name == "GIT_CONFIG_COUNT" {
        return true;
    }
    if let Some(rest) = name.strip_prefix("GIT_CONFIG_KEY_") {
        return is_ascii_digits(rest);
    }
    if let Some(rest) = name.strip_prefix("GIT_CONFIG_VALUE_") {
        return is_ascii_digits(rest);
    }
    false
}

/// Repairs or drops broken `GIT_CONFIG_COUNT` / `GIT_CONFIG_KEY_n` / `GIT_CONFIG_VALUE_n` sets
/// inherited from parent shells (exact port of `ai-chat-panel/lib/git-env.js`).
pub fn repair_git_config_env(env: &mut BTreeMap<String, String>) -> GitConfigRepairResult {
    let Some(raw) = env.get("GIT_CONFIG_COUNT").cloned() else {
        return GitConfigRepairResult::default();
    };
    let count: Option<usize> = if is_ascii_digits(&raw) {
        raw.parse::<usize>().ok().filter(|&n| n <= 1000)
    } else {
        None
    };

    let mut broken = count.is_none();
    let mut filled = 0usize;
    if let Some(n) = count {
        for i in 0..n {
            let key_name = format!("GIT_CONFIG_KEY_{i}");
            let val_name = format!("GIT_CONFIG_VALUE_{i}");
            if !env.contains_key(&key_name) {
                broken = true;
                break;
            }
            if !env.contains_key(&val_name) {
                filled += 1;
            }
        }
    }

    if broken {
        let to_remove: Vec<String> = env
            .keys()
            .filter(|k| is_git_config_indexed_var(k))
            .cloned()
            .collect();
        for key in to_remove {
            env.remove(&key);
        }
        return GitConfigRepairResult {
            repaired: true,
            dropped: true,
            filled: 0,
        };
    }

    if filled == 0 {
        return GitConfigRepairResult::default();
    }

    let n = count.unwrap_or(0);
    for i in 0..n {
        let val_name = format!("GIT_CONFIG_VALUE_{i}");
        env.entry(val_name).or_default();
    }
    GitConfigRepairResult {
        repaired: true,
        dropped: false,
        filled,
    }
}

fn path_key_of(env: &BTreeMap<String, String>) -> &'static str {
    if env.contains_key("PATH") {
        "PATH"
    } else if cfg!(windows) && env.contains_key("Path") {
        "Path"
    } else {
        "PATH"
    }
}

fn path_delimiter() -> char {
    if cfg!(windows) {
        ';'
    } else {
        ':'
    }
}

fn path_entries(raw: Option<&str>) -> Vec<String> {
    raw.unwrap_or("")
        .split(path_delimiter())
        .map(|dir| dir.trim().trim_matches('"').to_owned())
        .filter(|dir| !dir.is_empty())
        .collect()
}

#[cfg(unix)]
fn is_usable_binary(file: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    let Ok(meta) = fs::metadata(file) else {
        return false;
    };
    meta.is_file() && (meta.permissions().mode() & 0o111) != 0
}

#[cfg(not(unix))]
fn is_usable_binary(file: &Path) -> bool {
    fs::metadata(file).is_ok_and(|m| m.is_file())
}

/// True when executable `name` is already available on `env`'s `PATH`.
pub fn has_on_path(name: &str, env: &BTreeMap<String, String>) -> bool {
    let key = path_key_of(env);
    let dirs = path_entries(env.get(key).map(String::as_str));
    let candidates: Vec<String> = if cfg!(windows) {
        vec![format!("{name}.exe"), format!("{name}.cmd")]
    } else {
        vec![name.to_owned()]
    };
    for dir in dirs {
        for bin in &candidates {
            if is_usable_binary(&PathBuf::from(&dir).join(bin)) {
                return true;
            }
        }
    }
    false
}

fn home_dir(env: &BTreeMap<String, String>) -> Option<PathBuf> {
    if cfg!(windows) {
        env.get("USERPROFILE")
            .or_else(|| env.get("HOME"))
            .map(PathBuf::from)
    } else {
        env.get("HOME").map(PathBuf::from)
    }
    .or_else(|| std::env::var_os("HOME").map(PathBuf::from))
    .or_else(|| std::env::var_os("USERPROFILE").map(PathBuf::from))
}

fn versioned_app_roots(base: &Path, prefix: &str) -> Vec<PathBuf> {
    let Ok(entries) = fs::read_dir(base) else {
        return Vec::new();
    };
    let mut names: Vec<String> = entries
        .flatten()
        .filter_map(|e| e.file_name().into_string().ok())
        .filter(|name| name.starts_with(prefix))
        .collect();
    names.sort_by(|a, b| b.cmp(a));
    names
        .into_iter()
        .map(|name| base.join(name).join("resources").join("app"))
        .collect()
}

fn fallback_app_roots(env: &BTreeMap<String, String>) -> Vec<PathBuf> {
    let home = home_dir(env).unwrap_or_else(|| PathBuf::from("."));
    if cfg!(target_os = "windows") {
        let local = env
            .get("LOCALAPPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join("AppData").join("Local"));
        let prog = env
            .get("ProgramFiles")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(r"C:\Program Files"));
        vec![
            local
                .join("Programs")
                .join("Microsoft VS Code")
                .join("resources")
                .join("app"),
            prog.join("Microsoft VS Code").join("resources").join("app"),
            local
                .join("Programs")
                .join("Antigravity")
                .join("resources")
                .join("app"),
        ]
    } else if cfg!(target_os = "macos") {
        vec![
            PathBuf::from("/Applications/Visual Studio Code.app/Contents/Resources/app"),
            PathBuf::from("/Applications/Visual Studio Code - Insiders.app/Contents/Resources/app"),
            PathBuf::from("/Applications/Antigravity.app/Contents/Resources/app"),
        ]
    } else {
        let local_opt = home.join(".local").join("opt");
        let mut out = Vec::new();
        out.extend(versioned_app_roots(&local_opt, "vscode-"));
        out.extend(versioned_app_roots(&local_opt, "antigravity-ide-"));
        out.push(PathBuf::from("/usr/share/code/resources/app"));
        out.push(PathBuf::from("/usr/share/code-insiders/resources/app"));
        out.push(PathBuf::from("/usr/share/antigravity/resources/app"));
        out
    }
}

fn ripgrep_subdirs() -> Vec<PathBuf> {
    let platform = if cfg!(target_os = "windows") {
        "win32"
    } else if cfg!(target_os = "macos") {
        "darwin"
    } else {
        "linux"
    };
    let arch = if cfg!(target_arch = "aarch64") {
        "arm64"
    } else {
        "x64"
    };
    let target = format!("{platform}-{arch}");
    vec![
        Path::new("node_modules.asar.unpacked")
            .join("@vscode")
            .join("ripgrep-universal")
            .join("bin")
            .join(&target),
        Path::new("node_modules")
            .join("@vscode")
            .join("ripgrep-universal")
            .join("bin")
            .join(&target),
        Path::new("node_modules.asar.unpacked")
            .join("@vscode")
            .join("ripgrep")
            .join("bin"),
        Path::new("node_modules")
            .join("@vscode")
            .join("ripgrep")
            .join("bin"),
    ]
}

/// Locates a directory containing VS Code / Antigravity's bundled `rg` binary.
pub fn find_bundled_ripgrep_dir(
    app_root: Option<&str>,
    env: &BTreeMap<String, String>,
) -> Option<PathBuf> {
    let bin_name = if cfg!(windows) { "rg.exe" } else { "rg" };
    let mut roots = Vec::new();
    if let Some(root) = app_root.map(str::trim).filter(|s| !s.is_empty()) {
        roots.push(PathBuf::from(root));
    }
    roots.extend(fallback_app_roots(env));

    let subdirs = ripgrep_subdirs();
    for root in roots {
        for rel in &subdirs {
            let dir = root.join(rel);
            if is_usable_binary(&dir.join(bin_name)) {
                return Some(dir);
            }
        }
    }
    None
}

/// Clones `base_env`, repairs/drops broken `GIT_CONFIG_*` variables, and appends a fallback `rg`
/// directory to the end of `PATH` if `rg` is not already available on `PATH`.
pub fn prepare_cli_env(
    base_env: &BTreeMap<String, String>,
    app_root: Option<&str>,
    rg_dir_override: Option<Option<&Path>>,
) -> BTreeMap<String, String> {
    let mut env = base_env.clone();
    repair_git_config_env(&mut env);

    if !has_on_path("rg", &env) {
        let dir_opt: Option<PathBuf> = match rg_dir_override {
            Some(explicit) => explicit.map(Path::to_path_buf),
            None => find_bundled_ripgrep_dir(app_root, &env),
        };
        if let Some(dir) = dir_opt {
            let dir_str = dir.to_string_lossy().into_owned();
            let key = path_key_of(&env).to_owned();
            let current = path_entries(env.get(&key).map(String::as_str));
            let exists = current.iter().any(|entry| {
                if cfg!(windows) {
                    entry.eq_ignore_ascii_case(&dir_str)
                } else {
                    entry == &dir_str
                }
            });
            if !exists {
                let updated = match env.get(&key).filter(|v| !v.is_empty()) {
                    Some(existing) => format!("{existing}{}{dir_str}", path_delimiter()),
                    None => dir_str,
                };
                env.insert(key, updated);
            }
        }
    }

    env
}

/// Builds a sanitized child environment starting from `std::env::vars()`, applying `overrides`.
pub fn current_cli_env(
    overrides: &BTreeMap<String, String>,
    app_root: Option<&str>,
) -> BTreeMap<String, String> {
    let mut base: BTreeMap<String, String> = std::env::vars().collect();
    for (k, v) in overrides {
        base.insert(k.clone(), v.clone());
    }
    prepare_cli_env(&base, app_root, None)
}

/// Extra environment overrides required for headless CLI runs (`headlessEnv` in `binary-locator.js`).
pub fn headless_env(
    binary_path: &str,
    current_env: &BTreeMap<String, String>,
) -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    let p = Path::new(binary_path);

    // Prepend sibling `node` directory on Unix when launched from a desktop environment without nvm on PATH.
    #[cfg(unix)]
    if let Some(dir) = p.parent().filter(|d| d.is_absolute()) {
        if is_usable_binary(&dir.join("node")) {
            let dir_str = dir.to_string_lossy().into_owned();
            let existing = path_entries(current_env.get("PATH").map(String::as_str));
            if !existing.iter().any(|e| e == &dir_str) {
                let mut combined = vec![dir_str];
                combined.extend(existing);
                out.insert("PATH".to_owned(), combined.join(":"));
            }
        }
    }
    #[cfg(not(unix))]
    let _ = current_env;

    let file_name = p
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if matches!(file_name.as_str(), "agy" | "agy.exe" | "agy.cmd") {
        out.insert("AGY_CLI_DISABLE_AUTO_UPDATE".to_owned(), "true".to_owned());
        out.insert("ANTIGRAVITY_NO_CHIME".to_owned(), "1".to_owned());
    } else if file_name == "codex.cmd"
        || (file_name == "codex"
            && fs::canonicalize(p).is_ok_and(|real| {
                let s = real.to_string_lossy().replace('\\', "/");
                s.contains("/node_modules/@openai/codex/")
            }))
    {
        out.insert("CODEX_MANAGED_BY_NPM".to_owned(), "1".to_owned());
    }

    out
}

/// Direct `node <script>` target parsed from a Windows npm `.cmd` shim.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedShim {
    pub command: String,
    pub args: Vec<String>,
}

/// Extracts the relative JS script path from a Windows npm `.cmd` shim (`"%dp0%\<script>.js"`).
pub fn parse_cmd_shim_script(text: &str) -> Option<String> {
    let lower = text.to_ascii_lowercase();
    let needle = "\"%dp0%\\";
    let mut offset = 0usize;
    while let Some(pos) = lower[offset..].find(needle) {
        let start = offset + pos + needle.len();
        let Some(end_rel) = text[start..].find('"') else {
            break;
        };
        let candidate = &text[start..start + end_rel];
        if !candidate.is_empty() && !candidate.contains('%') {
            let cand_lower = candidate.to_ascii_lowercase();
            if cand_lower.ends_with(".js")
                || cand_lower.ends_with(".cjs")
                || cand_lower.ends_with(".mjs")
            {
                return Some(candidate.to_owned());
            }
        }
        offset = start + end_rel + 1;
    }
    None
}

/// Resolves an npm `.cmd` shim given an explicit `node` executable path.
pub fn resolve_shim_with_node(cmd_file: &Path, node_path: &Path) -> Option<ResolvedShim> {
    let text = fs::read_to_string(cmd_file).ok()?;
    let script = parse_cmd_shim_script(&text)?;
    let parent = cmd_file.parent()?;
    let mut entry = parent.to_path_buf();
    for segment in script.split(['\\', '/']).filter(|s| !s.is_empty()) {
        entry.push(segment);
    }
    if !entry.is_file() {
        return None;
    }
    Some(ResolvedShim {
        command: node_path.to_string_lossy().into_owned(),
        args: vec![entry.to_string_lossy().into_owned()],
    })
}

/// Locates `node.exe` (Windows) or `node` (Unix) on `env`'s PATH.
pub fn find_node_on_path(env: &BTreeMap<String, String>) -> Option<PathBuf> {
    let key = path_key_of(env);
    let dirs = path_entries(env.get(key).map(String::as_str));
    let bin = if cfg!(windows) { "node.exe" } else { "node" };
    for dir in dirs {
        let candidate = PathBuf::from(&dir).join(bin);
        if is_usable_binary(&candidate) {
            return Some(candidate);
        }
    }
    None
}

/// Resolves a Windows npm `.cmd` shim (`"%dp0%\<script>.js"`) to direct `node <script>` execution
/// (matching `resolveShim` in `ai-chat-panel/lib/binary-locator.js`).
pub fn resolve_shim(cmd_file: &Path, env: &BTreeMap<String, String>) -> Option<ResolvedShim> {
    let node = find_node_on_path(env)?;
    resolve_shim_with_node(cmd_file, &node)
}

/// Final command/args/shell decision for spawning a CLI binary across platforms.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedSpawnCommand {
    pub command: String,
    pub args: Vec<String>,
    pub use_shell: bool,
}

/// Resolves `.cmd` shims on Windows into direct `node <script>` spawns when possible.
pub fn resolve_spawn_command(
    command: &str,
    args: &[String],
    env: &BTreeMap<String, String>,
) -> ResolvedSpawnCommand {
    let is_cmd = cfg!(windows) && command.to_ascii_lowercase().ends_with(".cmd");
    if is_cmd {
        if let Some(shim) = resolve_shim(Path::new(command), env) {
            let mut merged = shim.args;
            merged.extend_from_slice(args);
            return ResolvedSpawnCommand {
                command: shim.command,
                args: merged,
                use_shell: false,
            };
        }
        return ResolvedSpawnCommand {
            command: command.to_owned(),
            args: args.to_vec(),
            use_shell: true,
        };
    }
    ResolvedSpawnCommand {
        command: command.to_owned(),
        args: args.to_vec(),
        use_shell: false,
    }
}
