use std::sync::OnceLock;

use regex_lite::Regex;

/// Strips ANSI / VT100 control escape sequences (CSI, OSC, and 2-byte ESC sequences).
pub fn strip_vt(text: &str) -> String {
    static VT_RE: OnceLock<Regex> = OnceLock::new();
    let re = VT_RE.get_or_init(|| {
        Regex::new(r"\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_])").unwrap()
    });
    re.replace_all(text, "").into_owned()
}

/// Extracts the readable launcher-crash error line from stderr/stdout, or `""` for ordinary text
/// (matches `ai-chat-panel/lib/providers/shared.js#launchFailure`).
pub fn launch_failure(text: &str) -> String {
    static CRASH_RE: OnceLock<Regex> = OnceLock::new();
    static ERR_LINE_RE: OnceLock<Regex> = OnceLock::new();
    let crash = CRASH_RE.get_or_init(|| {
        Regex::new(r"Missing optional dependency|Cannot find (?:module|package)|ERR_MODULE_NOT_FOUND|MODULE_NOT_FOUND|^\s+at .+:\d+:\d+\)?\s*$").unwrap()
    });
    let err_line = ERR_LINE_RE.get_or_init(|| Regex::new(r"^(?:\w*Error|error)\b.*:").unwrap());

    let lines: Vec<&str> = text
        .split('\n')
        .map(|l| l.trim_end_matches('\r').trim())
        .filter(|l| !l.is_empty())
        .collect();
    if !lines.iter().any(|l| crash.is_match(l)) {
        return String::new();
    }
    let picked = lines
        .iter()
        .copied()
        .find(|l| err_line.is_match(l))
        .or_else(|| lines.last().copied())
        .unwrap_or("");
    let cleaned = picked
        .strip_prefix("Error:")
        .map(str::trim_start)
        .unwrap_or(picked);
    cleaned.chars().take(400).collect()
}

pub fn is_signed_out_stderr(line: &str) -> bool {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)\bNo authentication information found\b").unwrap())
        .is_match(line)
}

pub fn is_resume_failed(line: &str) -> bool {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r#"(?i)No conversation found with session ID|no rollout found for thread id|conversation "[^"]*" not found|session "[^"]*" not found|no session found"#,
        )
        .unwrap()
    })
    .is_match(line)
}

pub fn is_transient_upstream(line: &str) -> bool {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r#"Eligibility check failed|\bUNAVAILABLE\b|code["': ]*503\b|Service Unavailable|overloaded_error"#,
        )
        .unwrap()
    })
    .is_match(line)
}

/// Checks only the last non-empty line (<= 400 chars), matching `ai-chat-panel/media/limit-notice.js`.
pub fn is_limit_notice(raw: &str) -> bool {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| {
        Regex::new(
            r"(?i)^(?:(?:claude|codex|gemini) error:\s*)?(?:you['\u{2019}]ve hit your (?:session|usage|weekly|daily|\d+[-\u{2011}\u{2013} ]hour) limit\b|(?:(?:usage|session|weekly|daily|rate)\s+)?limit (?:reached|exceeded)\b|(?:(?:individual|third[- ]party)\s+)?quota (?:reached|exceeded|exhausted)\b|RESOURCE_EXHAUSTED\b|(?:you(?: are|'re) )?out of (?:usage|credits)\b)",
        )
        .unwrap()
    });
    let last_line = raw
        .trim()
        .split('\n')
        .map(|l| l.trim_end_matches('\r').trim())
        .rfind(|l| !l.is_empty())
        .unwrap_or("");
    !last_line.is_empty() && last_line.chars().count() <= 400 && re.is_match(last_line)
}

/// Extracts `agy` quota exhaustion notice (`RESOURCE_EXHAUSTED: ...`), matching `agyLimit` in JS.
pub fn agy_limit(text: &str) -> Option<String> {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| {
        Regex::new(
            r"(?i)RESOURCE_EXHAUSTED[^\r\n]*|(?:Individual|Third-party) quota reached[^\r\n]*",
        )
        .unwrap()
    });
    let hit = re.find(text)?.as_str().trim();
    let capped: String = hit.chars().take(300).collect();
    if capped
        .to_ascii_uppercase()
        .starts_with("RESOURCE_EXHAUSTED")
    {
        Some(capped)
    } else {
        Some(format!("RESOURCE_EXHAUSTED: {capped}"))
    }
}

/// Tracks paragraph-break transitions across whole-block, per-step, and streamed deltas
/// (exact port of `StreamEngine#dispatchNormalizedEvent` delta spacing).
#[derive(Debug, Default, Clone)]
pub struct ProviderTextState {
    block_count: u64,
    last_key: Option<String>,
    had_text: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DeltaGroup {
    /// Whole message block (e.g. Claude `assistant` text block, Copilot `assistant.message`).
    Block,
    /// Step-indexed stream (e.g. `agy` `text_delta` with `step_index`).
    Step(i64),
    /// Continuous token stream (e.g. Codex `item/agentMessage/delta`).
    Stream,
}

impl ProviderTextState {
    pub fn reset(&mut self) {
        self.block_count = 0;
        self.last_key = None;
        self.had_text = false;
    }

    pub fn had_text(&self) -> bool {
        self.had_text
    }

    /// Marks the previous key as a retry boundary so resumed output starts on a new paragraph.
    pub fn mark_retry_boundary(&mut self) {
        if self.had_text {
            self.last_key = Some("retry".to_owned());
        }
    }

    /// Prepends `\n\n` when transitioning between distinct text groups after prior text.
    pub fn format_delta(&mut self, text: &str, group: DeltaGroup) -> String {
        let key = match group {
            DeltaGroup::Block => {
                self.block_count += 1;
                format!("block-{}", self.block_count)
            }
            DeltaGroup::Step(step) => format!("step-{step}"),
            DeltaGroup::Stream => "stream".to_owned(),
        };
        let out = if self.had_text && self.last_key.as_deref() != Some(key.as_str()) {
            format!("\n\n{text}")
        } else {
            text.to_owned()
        };
        self.last_key = Some(key);
        self.had_text = true;
        out
    }
}
