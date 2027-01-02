use std::sync::OnceLock;

use regex_lite::Regex;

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

/// Parsed reset hint from a provider usage-limit notice.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LimitReset {
    /// Relative duration from when the notice was emitted (e.g. `Resets in 4h43m1s`).
    InMs(u64),
    /// Wall-clock reset time (e.g. `try again at 6:13 PM`, `resets 3pm`, `resets Jan 2 at 3pm`).
    WallClock {
        /// 1..=12 when a month name was present.
        month: Option<u8>,
        /// 1..=31 when a day-of-month was present.
        day: Option<u8>,
        /// 0..=23
        hour: u8,
        /// 0..=59
        minute: u8,
        utc: bool,
    },
}

/// Extracts a relative or wall-clock reset hint from a provider limit notice, matching `limit-notice.ts`.
pub fn parse_limit_reset(raw: &str) -> Option<LimitReset> {
    static REL_RESETS_RE: OnceLock<Regex> = OnceLock::new();
    static REL_TRY_RE: OnceLock<Regex> = OnceLock::new();
    static WALL_RE: OnceLock<Regex> = OnceLock::new();

    let rel_resets = REL_RESETS_RE.get_or_init(|| {
        Regex::new(r"(?i)\bresets? in\s+(?:(\d+)d\s*)?(?:(\d+)h\s*)?(?:(\d+)m\s*)?(?:(\d+)s)?")
            .unwrap()
    });
    if let Some(c) = rel_resets.captures(raw) {
        if c.get(1).is_some() || c.get(2).is_some() || c.get(3).is_some() || c.get(4).is_some() {
            let d: u64 = c.get(1).and_then(|m| m.as_str().parse().ok()).unwrap_or(0);
            let h: u64 = c.get(2).and_then(|m| m.as_str().parse().ok()).unwrap_or(0);
            let m: u64 = c.get(3).and_then(|m| m.as_str().parse().ok()).unwrap_or(0);
            let s: u64 = c.get(4).and_then(|m| m.as_str().parse().ok()).unwrap_or(0);
            let ms = ((d * 24 + h) * 60 + m)
                .saturating_mul(60_000)
                .saturating_add(s.saturating_mul(1_000));
            return Some(LimitReset::InMs(ms));
        }
    }

    let rel_try = REL_TRY_RE.get_or_init(|| {
        Regex::new(r"(?i)\btry again in\s+(?:(\d+)\s*(?:days?|d)\s*)?(?:(\d+)\s*(?:hours?|hrs?|h)\s*)?(?:(\d+)\s*(?:minutes?|mins?|m)\s*)?(?:(\d+)\s*(?:seconds?|secs?|s))?")
            .unwrap()
    });
    if let Some(c) = rel_try.captures(raw) {
        if c.get(1).is_some() || c.get(2).is_some() || c.get(3).is_some() || c.get(4).is_some() {
            let d: u64 = c.get(1).and_then(|m| m.as_str().parse().ok()).unwrap_or(0);
            let h: u64 = c.get(2).and_then(|m| m.as_str().parse().ok()).unwrap_or(0);
            let m: u64 = c.get(3).and_then(|m| m.as_str().parse().ok()).unwrap_or(0);
            let s: u64 = c.get(4).and_then(|m| m.as_str().parse().ok()).unwrap_or(0);
            let ms = ((d * 24 + h) * 60 + m)
                .saturating_mul(60_000)
                .saturating_add(s.saturating_mul(1_000));
            return Some(LimitReset::InMs(ms));
        }
    }

    let wall = WALL_RE.get_or_init(|| {
        Regex::new(r"(?i)\b(?:try again|resets?)\s+(?:at\s+|on\s+)?(?:(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:\s*,?\s*(?:at\s+)?)?)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?(?:\s*\((UTC|GMT)\))?")
            .unwrap()
    });
    let c = wall.captures(raw)?;
    let ampm = c.get(5).map(|m| m.as_str());
    let min_match = c.get(4).map(|m| m.as_str());
    if ampm.is_none() && min_match.is_none() {
        return None;
    }
    let mut hour: u8 = c.get(3)?.as_str().parse().ok()?;
    let minute: u8 = min_match.map_or(Some(0), |s| s.parse().ok())?;
    if minute > 59 {
        return None;
    }
    if let Some(meridiem) = ampm {
        if !(1..=12).contains(&hour) {
            return None;
        }
        let pm = meridiem.eq_ignore_ascii_case("pm");
        hour = match (hour, pm) {
            (12, false) => 0,
            (12, true) => 12,
            (h, true) => h + 12,
            (h, false) => h,
        };
    } else if hour > 23 {
        return None;
    }
    let (month, day) = match (c.get(1), c.get(2)) {
        (Some(mon), Some(d)) => {
            let month = match mon.as_str().to_ascii_lowercase().as_str() {
                "jan" => 1,
                "feb" => 2,
                "mar" => 3,
                "apr" => 4,
                "may" => 5,
                "jun" => 6,
                "jul" => 7,
                "aug" => 8,
                "sep" => 9,
                "oct" => 10,
                "nov" => 11,
                "dec" => 12,
                _ => return None,
            };
            let day: u8 = d.as_str().parse().ok()?;
            if !(1..=31).contains(&day) {
                return None;
            }
            (Some(month), Some(day))
        }
        _ => (None, None),
    };
    let utc = c.get(6).is_some();
    Some(LimitReset::WallClock {
        month,
        day,
        hour,
        minute,
        utc,
    })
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
