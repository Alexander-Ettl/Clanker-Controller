//! Native Rust API-equivalent token pricing & cumulative usage delta engine (CORE-01).
//!
//! Mirrors `extensions/chat/lib/api-cost.js` and `extensions/chat/lib/api-prices.js`
//! with exact parity so both `clankerd` (serving VS Code + GPUI desktop) and direct Rust
//! callers compute identical per-turn costs, cache savings, and Gemini/Antigravity deltas.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const PRICES_VERIFIED: &str = "2026-11-15";
pub const PER_MILLION: f64 = 1_000_000.0;
pub const CLI_FIGURE_FACTOR: f64 = 0.56;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LongContextPrice {
    pub above: f64,
    pub input: f64,
    #[serde(default)]
    pub cached_input: Option<f64>,
    #[serde(default)]
    pub cache_write: Option<f64>,
    #[serde(default)]
    pub cache_write_1h: Option<f64>,
    pub output: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DatedPriceOverride {
    pub input: f64,
    #[serde(default)]
    pub cached_input: Option<f64>,
    #[serde(default)]
    pub cache_write: Option<f64>,
    #[serde(default)]
    pub cache_write_1h: Option<f64>,
    pub output: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelPrice {
    pub input: f64,
    #[serde(default)]
    pub cached_input: Option<f64>,
    #[serde(default)]
    pub cache_write: Option<f64>,
    #[serde(default)]
    pub cache_write_1h: Option<f64>,
    pub output: f64,
    #[serde(default)]
    pub long_context: Option<LongContextPrice>,
    #[serde(default)]
    pub until: Option<String>,
    #[serde(default)]
    pub then: Option<DatedPriceOverride>,
    #[serde(default)]
    pub source: String,
}

#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct TokenCounts {
    pub input: f64,
    pub output: f64,
    pub cache_read: f64,
    pub cache_write: f64,
    pub estimated: bool,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct StructuredUsage {
    pub fresh: f64,
    pub cached_input: f64,
    pub cache_write: f64,
    pub cache_write_1h: f64,
    pub output: f64,
    pub peak_prompt: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub enum UsageInput {
    Structured(StructuredUsage),
    Scalar(f64),
}

#[derive(Debug, Clone, PartialEq)]
pub struct TurnCostResult {
    pub usd: f64,
    pub source: String,
}

#[inline]
pub fn pos_num(x: f64) -> f64 {
    if x.is_finite() && x > 0.0 {
        x
    } else {
        0.0
    }
}

fn val_f64(v: &Value, key: &str) -> Option<f64> {
    v.get(key).and_then(Value::as_f64).filter(|n| n.is_finite())
}

pub fn parse_usage_input(usage: Option<&Value>, scalar_tokens: Option<f64>) -> Option<UsageInput> {
    if let Some(u) = usage {
        if let Some(n) = u.as_f64() {
            let p = pos_num(n);
            return if p > 0.0 {
                Some(UsageInput::Scalar(p))
            } else {
                None
            };
        }
        if let Some(obj) = u.as_object() {
            let has_struct = obj.contains_key("fresh")
                || obj.contains_key("cachedInput")
                || obj.contains_key("cacheWrite")
                || obj.contains_key("output");
            if has_struct {
                let mut fresh = pos_num(val_f64(u, "fresh").unwrap_or(0.0));
                let cached_input = pos_num(val_f64(u, "cachedInput").unwrap_or(0.0));
                let cache_write = pos_num(val_f64(u, "cacheWrite").unwrap_or(0.0));
                let cache_write_1h = pos_num(val_f64(u, "cacheWrite1h").unwrap_or(0.0));
                let output = pos_num(val_f64(u, "output").unwrap_or(0.0));
                let peak_prompt = pos_num(val_f64(u, "peakPrompt").unwrap_or(0.0));
                let scalar = pos_num(scalar_tokens.unwrap_or(0.0));
                if fresh == 0.0 && scalar > output {
                    fresh = (scalar - output).max(0.0);
                }
                return Some(UsageInput::Structured(StructuredUsage {
                    fresh,
                    cached_input,
                    cache_write,
                    cache_write_1h,
                    output,
                    peak_prompt,
                }));
            }
            let total = val_f64(u, "tokens")
                .or_else(|| val_f64(u, "total"))
                .or_else(|| val_f64(u, "totalTokens"))
                .or(scalar_tokens)
                .map(pos_num)
                .unwrap_or(0.0);
            return if total > 0.0 {
                Some(UsageInput::Scalar(total))
            } else {
                None
            };
        }
    }
    let scalar = pos_num(scalar_tokens.unwrap_or(0.0));
    if scalar > 0.0 {
        Some(UsageInput::Scalar(scalar))
    } else {
        None
    }
}

/// Splits a structured usage object or scalar token count into normalized `TokenCounts`.
pub fn extract_tokens(usage: Option<&UsageInput>) -> TokenCounts {
    match usage {
        Some(UsageInput::Structured(s)) => TokenCounts {
            input: pos_num(s.fresh),
            output: pos_num(s.output),
            cache_read: pos_num(s.cached_input),
            cache_write: pos_num(s.cache_write),
            estimated: false,
        },
        Some(UsageInput::Scalar(total)) => {
            let t = pos_num(*total);
            if t <= 0.0 {
                return TokenCounts::default();
            }
            let cache_read = (t * 0.95).round();
            let input = (t * 0.04).round();
            let output = (t - cache_read - input).max(0.0);
            TokenCounts {
                input,
                output,
                cache_read,
                cache_write: 0.0,
                estimated: true,
            }
        }
        None => TokenCounts::default(),
    }
}

#[derive(Debug, Default)]
pub struct AgyRiser {
    prev_usage: Option<StructuredUsage>,
    prev_scalar: Option<f64>,
}

impl AgyRiser {
    pub fn next(
        &mut self,
        usage: Option<&Value>,
        scalar_tokens: Option<f64>,
    ) -> Option<UsageInput> {
        let parsed = parse_usage_input(usage, scalar_tokens)?;
        match parsed {
            UsageInput::Structured(mut cur) => {
                // Older Antigravity snapshots sometimes included extra output in
                // usage.output. When that stopped, the drop looked like a new
                // conversation and charged the entire cache to one reply.
                if let Some(total) = scalar_tokens.filter(|n| cur.fresh > 0.0 && *n > cur.fresh) {
                    cur.output = cur.output.min(total - cur.fresh);
                }
                let rise = match &self.prev_usage {
                    Some(prev)
                        if cur.fresh >= prev.fresh
                            && cur.cached_input >= prev.cached_input
                            && cur.cache_write >= prev.cache_write
                            && cur.output >= prev.output =>
                    {
                        StructuredUsage {
                            fresh: cur.fresh - prev.fresh,
                            cached_input: cur.cached_input - prev.cached_input,
                            cache_write: cur.cache_write - prev.cache_write,
                            cache_write_1h: (cur.cache_write_1h - prev.cache_write_1h).max(0.0),
                            output: cur.output - prev.output,
                            peak_prompt: cur.peak_prompt,
                        }
                    }
                    _ => cur.clone(),
                };
                self.prev_usage = Some(cur);
                if rise.fresh > 0.0
                    || rise.cached_input > 0.0
                    || rise.cache_write > 0.0
                    || rise.output > 0.0
                {
                    Some(UsageInput::Structured(rise))
                } else {
                    None
                }
            }
            UsageInput::Scalar(cur) => {
                let rise = match self.prev_scalar {
                    Some(prev) if cur >= prev => cur - prev,
                    _ => cur,
                };
                self.prev_scalar = Some(cur);
                if rise > 0.0 {
                    Some(UsageInput::Scalar(rise))
                } else {
                    None
                }
            }
        }
    }
}

/// Normalizes a CLI/picker model string into a canonical pricing key (matches `api-cost.js:normalizeModel`).
pub fn normalize_model(model: &str) -> String {
    let mut id = model
        .trim()
        .to_ascii_lowercase()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join("-");

    for _ in 0..3 {
        let stripped = strip_model_suffix(&id);
        if stripped.len() == id.len() {
            break;
        }
        id = stripped.to_owned();
    }

    if id.starts_with("claude-") {
        let bytes = id.as_bytes();
        let mut out = String::with_capacity(id.len());
        for (idx, ch) in id.char_indices() {
            if ch == '.'
                && idx > 0
                && idx + 1 < bytes.len()
                && bytes[idx - 1].is_ascii_digit()
                && bytes[idx + 1].is_ascii_digit()
            {
                out.push('-');
            } else {
                out.push(ch);
            }
        }
        id = out;
    }

    match id.as_str() {
        "gemini-3.1-pro-preview" => "gemini-3.1-pro".into(),
        "gemini-flash" => "gemini-3.8-flash".into(),
        "gemini-pro" => "gemini-3.1-pro".into(),
        "gpt-reserve" => "gpt-6.1-sol".into(),
        "codex-auto-review" => "gpt-5.6-sol".into(),
        "gpt-sol" => "gpt-6.1-sol".into(),
        "gpt-terra" => "gpt-5.6-terra".into(),
        "gpt-astra" => "gpt-6-astra".into(),
        "gpt-luna" => "gpt-6-luna".into(),
        _ => id,
    }
}

fn strip_model_suffix(s: &str) -> &str {
    for suffix in [
        "-low",
        "-medium",
        "-high",
        "-xhigh",
        "-max",
        "-ultra",
        "-minimal",
        "-thinking",
    ] {
        if let Some(rest) = s.strip_suffix(suffix) {
            return rest;
        }
    }
    if s.len() > 9 {
        let split = s.len() - 9;
        if s.as_bytes()[split] == b'-' && s[split + 1..].bytes().all(|b| b.is_ascii_digit()) {
            return &s[..split];
        }
    }
    s
}

fn candidate_ids(model: &str) -> Vec<String> {
    let raw = model.trim().to_ascii_lowercase();
    let dashed = raw.split_whitespace().collect::<Vec<_>>().join("-");
    let norm = normalize_model(model);
    let mut out = Vec::with_capacity(3);
    for c in [raw, dashed, norm] {
        if !c.is_empty() && !out.contains(&c) {
            out.push(c);
        }
    }
    out
}

fn claude_price(input: f64, cached_input: f64, cache_write: f64, output: f64) -> ModelPrice {
    ModelPrice {
        input,
        cached_input: Some(cached_input),
        cache_write: Some(cache_write),
        cache_write_1h: Some(input * 2.0),
        output,
        long_context: None,
        until: None,
        then: None,
        source: "bundled".into(),
    }
}

fn openai_price(
    input: f64,
    cached_input: f64,
    cache_write: Option<f64>,
    output: f64,
    long: Option<(f64, f64, f64, f64)>,
) -> ModelPrice {
    ModelPrice {
        input,
        cached_input: Some(cached_input),
        cache_write,
        cache_write_1h: None,
        output,
        long_context: long.map(|(li, lci, lcw, lo)| LongContextPrice {
            above: 272_000.0,
            input: li,
            cached_input: Some(lci),
            cache_write: Some(lcw),
            cache_write_1h: None,
            output: lo,
        }),
        until: None,
        then: None,
        source: "bundled".into(),
    }
}

fn flash_price() -> ModelPrice {
    ModelPrice {
        input: 0.75,
        cached_input: Some(0.075),
        cache_write: None,
        cache_write_1h: None,
        output: 3.75,
        long_context: None,
        until: Some("2026-12-31".into()),
        then: Some(DatedPriceOverride {
            input: 1.5,
            cached_input: Some(0.15),
            cache_write: None,
            cache_write_1h: None,
            output: 7.5,
        }),
        source: "bundled".into(),
    }
}

/// Bundled fallback price table (exact parity with `extensions/chat/lib/api-prices.js`).
pub fn bundled_price(id: &str) -> Option<ModelPrice> {
    let p = match id {
        "claude-fable-5-1" => claude_price(10.0, 0.25, 12.5, 50.0),
        "claude-fable-5" => claude_price(10.0, 1.0, 12.5, 50.0),
        "claude-opus-5-5" => claude_price(4.0, 0.2, 5.0, 20.0),
        "claude-opus-5" | "claude-opus-4-8" | "claude-opus-4-7" | "claude-opus-4-6"
        | "claude-opus-4-5" => claude_price(5.0, 0.5, 6.25, 25.0),
        "claude-sonnet-5-5" | "claude-sonnet-5" => claude_price(2.0, 0.1, 2.5, 10.0),
        "claude-sonnet-4-6" | "claude-sonnet-4-5" => claude_price(3.0, 0.3, 3.75, 15.0),
        "claude-haiku-4-5" => claude_price(1.0, 0.1, 1.25, 5.0),
        "gpt-6.1-sol" => openai_price(2.0, 0.1, Some(2.5), 10.0, Some((4.0, 0.2, 5.0, 15.0))),
        "gpt-6-astra" => openai_price(10.0, 1.0, Some(12.5), 50.0, Some((20.0, 2.0, 25.0, 75.0))),
        "gpt-6-luna" => openai_price(0.1, 0.01, Some(0.125), 0.5, Some((0.2, 0.02, 0.25, 0.75))),
        "gpt-6-sol" => openai_price(2.0, 0.2, Some(2.5), 10.0, Some((4.0, 0.4, 5.0, 15.0))),
        "gpt-5.6-sol" => openai_price(4.0, 0.4, Some(5.0), 20.0, Some((8.0, 0.8, 10.0, 30.0))),
        "gpt-5.6-terra" => openai_price(2.0, 0.2, Some(2.5), 12.0, Some((4.0, 0.4, 5.0, 18.0))),
        "gpt-5.6-luna" => openai_price(0.2, 0.02, Some(0.25), 1.2, Some((0.4, 0.04, 0.5, 1.8))),
        "gpt-5.5" => openai_price(5.0, 0.5, None, 30.0, None),
        "gemini-3.8-flash" | "gemini-3.7-flash" | "gemini-3.6-flash" => flash_price(),
        "gemini-4-neon" => ModelPrice {
            input: 3.0,
            cached_input: Some(0.15),
            cache_write: None,
            cache_write_1h: None,
            output: 15.0,
            long_context: None,
            until: None,
            then: None,
            source: "bundled".into(),
        },
        "gemini-4-argon" => ModelPrice {
            input: 2.0,
            cached_input: Some(0.1),
            cache_write: None,
            cache_write_1h: None,
            output: 10.0,
            long_context: None,
            until: Some("2026-11-30".into()),
            then: Some(DatedPriceOverride {
                input: 4.0,
                cached_input: Some(0.2),
                cache_write: None,
                cache_write_1h: None,
                output: 20.0,
            }),
            source: "bundled".into(),
        },
        "gemini-3.1-pro" => ModelPrice {
            input: 2.0,
            cached_input: Some(0.2),
            cache_write: None,
            cache_write_1h: None,
            output: 12.0,
            long_context: Some(LongContextPrice {
                above: 200_000.0,
                input: 4.0,
                cached_input: Some(0.4),
                cache_write: None,
                cache_write_1h: None,
                output: 18.0,
            }),
            until: None,
            then: None,
            source: "bundled".into(),
        },
        "gemini-2.5-pro" => ModelPrice {
            input: 1.25,
            cached_input: Some(0.3125),
            cache_write: None,
            cache_write_1h: None,
            output: 5.0,
            long_context: Some(LongContextPrice {
                above: 200_000.0,
                input: 2.5,
                cached_input: Some(0.625),
                cache_write: None,
                cache_write_1h: None,
                output: 10.0,
            }),
            until: None,
            then: None,
            source: "bundled".into(),
        },
        "gemini-2.5-flash" => ModelPrice {
            input: 0.075,
            cached_input: Some(0.01875),
            cache_write: None,
            cache_write_1h: None,
            output: 0.3,
            long_context: None,
            until: None,
            then: None,
            source: "bundled".into(),
        },
        "gemini-2.0-flash" => ModelPrice {
            input: 0.1,
            cached_input: Some(0.025),
            cache_write: None,
            cache_write_1h: None,
            output: 0.4,
            long_context: None,
            until: None,
            then: None,
            source: "bundled".into(),
        },
        _ => return None,
    };
    Some(p)
}

/// Resolves rates for `model`: live prices first, then bundled fallback table.
pub fn price_for(model: &str, live: &BTreeMap<String, Value>) -> Option<ModelPrice> {
    let ids = candidate_ids(model);
    for id in &ids {
        if let Some(val) = live.get(id) {
            if let Ok(mut parsed) = serde_json::from_value::<ModelPrice>(val.clone()) {
                parsed.source = "live".into();
                return Some(parsed);
            }
        }
    }
    for id in &ids {
        if let Some(p) = bundled_price(id) {
            return Some(p);
        }
    }
    None
}

/// Parses an ISO date `YYYY-MM-DD` as UTC epoch milliseconds for `YYYY-MM-DDT23:59:59Z`.
pub fn parse_iso_date_end_ms(date: &str) -> Option<i64> {
    let mut parts = date.split('-');
    let y: i64 = parts.next()?.parse().ok()?;
    let m: u32 = parts.next()?.parse().ok()?;
    let d: u32 = parts.next()?.parse().ok()?;
    let days = days_from_civil(y, m, d)?;
    Some(days * 86_400_000 + 86_399_000)
}

/// Parses an ISO 8601 timestamp (`YYYY-MM-DDTHH:MM:SS(.sss)Z` or `±HH:MM`) to UTC epoch milliseconds.
pub fn parse_iso_timestamp_ms(s: &str) -> Option<i64> {
    let s = s.trim();
    if s.len() < 10 {
        return None;
    }
    let y: i64 = s.get(0..4)?.parse().ok()?;
    if s.as_bytes().get(4) != Some(&b'-') {
        return None;
    }
    let m: u32 = s.get(5..7)?.parse().ok()?;
    if s.as_bytes().get(7) != Some(&b'-') {
        return None;
    }
    let d: u32 = s.get(8..10)?.parse().ok()?;
    let days = days_from_civil(y, m, d)?;
    let mut ms = days * 86_400_000;
    if s.len() == 10 {
        return Some(ms);
    }
    let sep = *s.as_bytes().get(10)?;
    if sep != b'T' && sep != b' ' {
        return None;
    }
    let rest = &s[11..];
    let hh: i64 = rest.get(0..2)?.parse().ok()?;
    let mm: i64 = rest.get(3..5)?.parse().ok()?;
    let ss: i64 = rest.get(6..8)?.parse().ok()?;
    ms += (hh * 3600 + mm * 60 + ss) * 1000;
    let tail = rest.get(8..).unwrap_or("");
    let (frac_part, tz_part) = if let Some(after_dot) = tail.strip_prefix('.') {
        let digits = after_dot.bytes().take_while(u8::is_ascii_digit).count();
        (&after_dot[..digits], &after_dot[digits..])
    } else {
        ("", tail)
    };
    if !frac_part.is_empty() {
        let mut frac_ms: i64 = 0;
        let mut scale = 100;
        for b in frac_part.bytes().take(3) {
            frac_ms += i64::from(b - b'0') * scale;
            scale /= 10;
        }
        ms += frac_ms;
    }
    if !tz_part.is_empty() && tz_part != "Z" && tz_part != "z" {
        let sign = match tz_part.as_bytes()[0] {
            b'+' => 1,
            b'-' => -1,
            _ => return None,
        };
        let tz_digits: String = tz_part[1..].chars().filter(char::is_ascii_digit).collect();
        if tz_digits.len() >= 4 {
            let tzh: i64 = tz_digits[0..2].parse().ok()?;
            let tzm: i64 = tz_digits[2..4].parse().ok()?;
            ms -= sign * (tzh * 3600 + tzm * 60) * 1000;
        }
    }
    Some(ms)
}

pub fn days_from_civil(year: i64, month: u32, day: u32) -> Option<i64> {
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    let y = year - i64::from(month <= 2);
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = (y - era * 400) as u64;
    let m = u64::from(month);
    let d = u64::from(day);
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    Some(era * 146_097 + doe as i64 - 719_468)
}

pub fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (y + i64::from(m <= 2), m as u32, d as u32)
}

/// Computes USD cost of one turn at `price` (matches `api-cost.js:costOf`).
pub fn cost_of(price: &ModelPrice, usage: &UsageInput, now_ms: i64) -> Option<f64> {
    let mut input_rate = price.input;
    let mut cached_rate = price.cached_input;
    let mut cache_write_rate = price.cache_write;
    let mut cache_write_1h_rate = price.cache_write_1h;
    let mut output_rate = price.output;

    if let (Some(until), Some(then)) = (price.until.as_deref(), price.then.as_ref()) {
        if let Some(until_ms) = parse_iso_date_end_ms(until) {
            if now_ms > until_ms {
                input_rate = then.input;
                if then.cached_input.is_some() {
                    cached_rate = then.cached_input;
                }
                if then.cache_write.is_some() {
                    cache_write_rate = then.cache_write;
                }
                if then.cache_write_1h.is_some() {
                    cache_write_1h_rate = then.cache_write_1h;
                }
                output_rate = then.output;
            }
        }
    }

    match usage {
        UsageInput::Scalar(total) => {
            let t = pos_num(*total);
            if t <= 0.0 {
                return None;
            }
            let cached_input = (t * 0.95).round();
            let fresh_input = (t * 0.04).round();
            let output = t - cached_input - fresh_input;
            let eff_cached = cached_rate.unwrap_or(input_rate);
            Some(
                (fresh_input * input_rate + cached_input * eff_cached + output * output_rate)
                    / PER_MILLION,
            )
        }
        UsageInput::Structured(s) => {
            if let Some(lc) = &price.long_context {
                if pos_num(s.peak_prompt) > lc.above {
                    input_rate = lc.input;
                    if lc.cached_input.is_some() {
                        cached_rate = lc.cached_input;
                    }
                    if lc.cache_write.is_some() {
                        cache_write_rate = lc.cache_write;
                    }
                    if lc.cache_write_1h.is_some() {
                        cache_write_1h_rate = lc.cache_write_1h;
                    }
                    output_rate = lc.output;
                }
            }
            let eff_cached = cached_rate.unwrap_or(input_rate);
            let eff_cw = cache_write_rate.unwrap_or(input_rate);
            let eff_cw_1h = cache_write_1h_rate.unwrap_or(eff_cw);
            let cw_5m = pos_num(s.cache_write) - pos_num(s.cache_write_1h);
            let usd = (pos_num(s.fresh) * input_rate
                + pos_num(s.cached_input) * eff_cached
                + cw_5m * eff_cw
                + pos_num(s.cache_write_1h) * eff_cw_1h
                + pos_num(s.output) * output_rate)
                / PER_MILLION;
            Some(usd)
        }
    }
}

/// Computes USD saved by prompt caching (matches `usage-history.js:computeCacheSavings`).
pub fn compute_cache_savings(price: Option<&ModelPrice>, cache_read: f64) -> f64 {
    let Some(p) = price else { return 0.0 };
    if cache_read <= 0.0 {
        return 0.0;
    }
    let full_rate = pos_num(p.input);
    let cached_rate = p
        .cached_input
        .filter(|r| r.is_finite())
        .unwrap_or(full_rate);
    if full_rate <= cached_rate {
        return 0.0;
    }
    (cache_read * (full_rate - cached_rate)) / PER_MILLION
}

/// One turn's API value (matches `api-cost.js:turnCost`).
pub fn turn_cost(
    model: &str,
    reported_usd: Option<f64>,
    usage: Option<&UsageInput>,
    live: &BTreeMap<String, Value>,
    now_ms: i64,
) -> Option<TurnCostResult> {
    if let Some(price) = price_for(model, live) {
        if let Some(u) = usage {
            if let Some(usd) = cost_of(&price, u, now_ms) {
                if usd > 0.0 {
                    return Some(TurnCostResult {
                        usd,
                        source: price.source,
                    });
                }
            }
        }
    }
    if let Some(rep) = reported_usd {
        if rep.is_finite() && rep > 0.0 {
            return Some(TurnCostResult {
                usd: rep * CLI_FIGURE_FACTOR,
                source: "reported".into(),
            });
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn normalize_model_matches_js_rules() {
        assert_eq!(normalize_model("Claude Opus 5.5 High"), "claude-opus-5-5");
        assert_eq!(normalize_model("gemini-3.8-flash-high"), "gemini-3.8-flash");
        assert_eq!(normalize_model("gpt-reserve"), "gpt-6.1-sol");
        assert_eq!(
            normalize_model("claude-sonnet-5-5-20261115"),
            "claude-sonnet-5-5"
        );
    }

    #[test]
    fn turn_cost_handles_structured_dated_and_long_context() {
        let live = BTreeMap::new();
        let u = UsageInput::Structured(StructuredUsage {
            fresh: 100_000.0,
            cached_input: 900_000.0,
            cache_write: 50_000.0,
            cache_write_1h: 0.0,
            output: 20_000.0,
            peak_prompt: 100_000.0,
        });
        let res = turn_cost("claude-opus-5-5", None, Some(&u), &live, 1_795_000_000_000).unwrap();
        assert!((res.usd - 1.23).abs() < 1e-9, "got {}", res.usd);
        assert_eq!(res.source, "bundled");

        let after = parse_iso_timestamp_ms("2026-12-02T12:00:00Z").unwrap();
        let g = UsageInput::Structured(StructuredUsage {
            fresh: 1_000_000.0,
            cached_input: 0.0,
            cache_write: 0.0,
            cache_write_1h: 0.0,
            output: 0.0,
            peak_prompt: 0.0,
        });
        let g_res = turn_cost("gemini-4-argon", None, Some(&g), &live, after).unwrap();
        assert!((g_res.usd - 4.0).abs() < 1e-9);
    }

    #[test]
    fn agy_legacy_output_drop_does_not_replay_cache() {
        let mut riser = AgyRiser::default();
        let first = json!({"fresh":100,"output":40,"cachedInput":1000});
        let second = json!({"fresh":110,"output":32,"cachedInput":1010});
        riser.next(Some(&first), Some(130.0));
        let next = riser.next(Some(&second), Some(142.0));
        let counts = extract_tokens(next.as_ref());
        assert_eq!(
            (counts.input, counts.output, counts.cache_read),
            (10.0, 2.0, 10.0)
        );
    }

    #[test]
    fn agy_riser_computes_per_turn_deltas_and_resets_on_drop() {
        let mut riser = AgyRiser::default();
        let t1 = riser
            .next(
                Some(&json!({ "fresh": 100, "cachedInput": 500, "output": 20 })),
                None,
            )
            .unwrap();
        assert_eq!(extract_tokens(Some(&t1)).input, 100.0);
        let t2 = riser
            .next(
                Some(&json!({ "fresh": 150, "cachedInput": 900, "output": 45 })),
                None,
            )
            .unwrap();
        let c2 = extract_tokens(Some(&t2));
        assert_eq!(c2.input, 50.0);
        assert_eq!(c2.cache_read, 400.0);
        assert_eq!(c2.output, 25.0);
        let t3 = riser
            .next(
                Some(&json!({ "fresh": 40, "cachedInput": 100, "output": 10 })),
                None,
            )
            .unwrap();
        assert_eq!(extract_tokens(Some(&t3)).input, 40.0);
    }
}
