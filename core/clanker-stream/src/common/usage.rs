use std::collections::BTreeMap;

use clanker_protocol::UsageDetail;
use serde_json::Value;

fn num(v: Option<&Value>) -> u64 {
    v.and_then(Value::as_u64)
        .or_else(|| {
            v.and_then(Value::as_f64)
                .filter(|f| f.is_finite() && *f >= 0.0)
                .map(|f| f as u64)
        })
        .unwrap_or(0)
}

/// Context occupancy reported by one raw event, or `0` if absent (`contextTokensOf` in JS).
pub fn context_tokens_of(raw: &Value) -> u64 {
    let u = if raw.get("type").and_then(Value::as_str) == Some("assistant") {
        raw.pointer("/message/usage")
    } else {
        raw.pointer("/step_update/usage")
    };
    let Some(u) = u.and_then(Value::as_object) else {
        return 0;
    };
    let total = num(u.get("total_tokens"));
    if total > 0 {
        return total;
    }
    num(u.get("input_tokens"))
        + num(u.get("cache_read_input_tokens"))
        + num(u.get("cache_read_tokens"))
        + num(u.get("cache_creation_input_tokens"))
        + num(u.get("output_tokens"))
}

/// Main model context window from Claude Code's `result.modelUsage` (`contextWindowOf` in JS).
pub fn context_window_of(raw: &Value) -> u64 {
    if raw.get("type").and_then(Value::as_str) != Some("result") {
        return 0;
    }
    let Some(map) = raw.get("modelUsage").and_then(Value::as_object) else {
        return 0;
    };
    map.values()
        .filter(|m| num(m.get("contextWindow")) >= 32_000)
        .max_by_key(|m| {
            num(m.get("inputTokens"))
                + num(m.get("outputTokens"))
                + num(m.get("cacheReadInputTokens"))
                + num(m.get("cacheCreationInputTokens"))
        })
        .map(|m| num(m.get("contextWindow")))
        .unwrap_or(0)
}

/// New tokens added by an `agy` turn (`contextGrowthOf` in JS).
pub fn context_growth_of(raw: &Value) -> u64 {
    if raw.get("event").and_then(Value::as_str) != Some("result") {
        return 0;
    }
    let Some(u) = raw.pointer("/result/usage").and_then(Value::as_object) else {
        return 0;
    };
    num(u.get("input_tokens")) + num(u.get("output_tokens"))
}

#[derive(Debug, Clone, PartialEq)]
pub struct TokenCounts {
    pub id: Option<String>,
    pub is_final: bool,
    pub input: u64,
    pub output: u64,
    pub detail: UsageDetail,
}

fn input_of(u: &serde_json::Map<String, Value>) -> u64 {
    let primary = num(u.get("input_tokens"))
        + num(u.get("cache_read_input_tokens"))
        + num(u.get("cache_creation_input_tokens"));
    if primary > 0 {
        primary
    } else {
        num(u.get("prompt_tokens"))
    }
}

fn output_of(u: &serde_json::Map<String, Value>) -> u64 {
    let primary = num(u.get("output_tokens"));
    if primary > 0 {
        primary
    } else {
        num(u.get("completion_tokens"))
    }
}

fn detail_of(u: &serde_json::Map<String, Value>) -> UsageDetail {
    if u.contains_key("cache_read_input_tokens") || u.contains_key("cache_creation_input_tokens") {
        let write_1h = num(u
            .get("cache_creation")
            .and_then(|c| c.get("ephemeral_1h_input_tokens")));
        return UsageDetail {
            fresh: num(u.get("input_tokens")),
            cached_input: num(u.get("cache_read_input_tokens")),
            cache_write: num(u.get("cache_creation_input_tokens")),
            cache_write_1h: (write_1h > 0).then_some(write_1h),
            output: output_of(u),
            peak_prompt: None,
            extra: BTreeMap::new(),
        };
    }
    let cached = {
        let a = num(u.get("cached_input_tokens"));
        if a > 0 {
            a
        } else {
            num(u.get("cache_read_tokens"))
        }
    };
    let fresh = if u.contains_key("cache_read_tokens") {
        num(u.get("input_tokens"))
    } else {
        input_of(u).saturating_sub(cached)
    };
    let out = output_of(u);
    let output = if u.contains_key("cache_read_tokens") {
        if out > 0 {
            out
        } else {
            num(u.get("thinking_tokens"))
        }
    } else {
        out + num(u.get("thinking_tokens"))
    };
    UsageDetail {
        fresh,
        cached_input: cached,
        cache_write: 0,
        cache_write_1h: None,
        output,
        peak_prompt: None,
        extra: BTreeMap::new(),
    }
}

/// Token draw reported by a Claude/Codex/Gemini raw event (`tokenCountsOf` in JS).
pub fn token_counts_of(raw: &Value) -> Option<TokenCounts> {
    let kind = raw.get("type").and_then(Value::as_str);
    if kind == Some("assistant") {
        if let Some(u) = raw.pointer("/message/usage").and_then(Value::as_object) {
            return Some(TokenCounts {
                id: raw
                    .pointer("/message/id")
                    .and_then(Value::as_str)
                    .map(ToOwned::to_owned),
                is_final: false,
                input: input_of(u),
                output: output_of(u),
                detail: detail_of(u),
            });
        }
    }
    let final_usage = if matches!(kind, Some("result") | Some("turn.completed")) {
        raw.get("usage").and_then(Value::as_object)
    } else if raw.get("event").and_then(Value::as_str) == Some("result") {
        raw.pointer("/result/usage").and_then(Value::as_object)
    } else {
        None
    };
    final_usage.map(|u| TokenCounts {
        id: None,
        is_final: true,
        input: input_of(u),
        output: output_of(u),
        detail: detail_of(u),
    })
}

/// Per-turn token draw accumulator with message-ID deduplication (`this.tokens` in JS).
#[derive(Debug, Clone, Default)]
pub struct TokenAccumulator {
    pub input: u64,
    pub output: u64,
    pub last_id: Option<String>,
    pub detail: UsageDetail,
}

impl TokenAccumulator {
    pub fn reset(&mut self) {
        *self = Self::default();
    }

    pub fn total(&self) -> u64 {
        self.input + self.output
    }

    /// Applies a `TokenCounts` update; returns `Some((input, output, total))` when non-zero and accepted.
    pub fn apply(&mut self, counts: TokenCounts) -> Option<(u64, u64, u64)> {
        if !counts.is_final {
            if let Some(id) = counts.id.as_deref() {
                if self.last_id.as_deref() == Some(id) {
                    return None;
                }
            }
            self.input += counts.input;
            self.output += counts.output;
            self.last_id = counts.id;
            let write_1h =
                self.detail.cache_write_1h.unwrap_or(0) + counts.detail.cache_write_1h.unwrap_or(0);
            self.detail = UsageDetail {
                fresh: self.detail.fresh + counts.detail.fresh,
                cached_input: self.detail.cached_input + counts.detail.cached_input,
                cache_write: self.detail.cache_write + counts.detail.cache_write,
                cache_write_1h: (write_1h > 0).then_some(write_1h),
                output: self.detail.output + counts.detail.output,
                peak_prompt: self.detail.peak_prompt.or(counts.detail.peak_prompt),
                extra: BTreeMap::new(),
            };
        } else {
            self.input = counts.input;
            self.output = counts.output;
            self.last_id = None;
            self.detail = counts.detail;
        }
        let total = self.total();
        (total > 0).then_some((self.input, self.output, total))
    }
}
