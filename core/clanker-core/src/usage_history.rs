//! Native Rust historical token & API-equivalent cost aggregator (CORE-01).
//!
//! Mirrors `extensions/chat/lib/usage-history.js` with exact schema parity so `clankerd`
//! computes Usage History across hundreds of stored chats in milliseconds on its worker pool
//! and shares the exact implementation with the standalone GPUI desktop app.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use clanker_protocol::{ProjectRef, UsageSummarizeParams};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::cost::{
    civil_from_days, compute_cache_savings, extract_tokens, normalize_model,
    parse_iso_timestamp_ms, parse_usage_input, pos_num, price_for, turn_cost, AgyRiser, ModelPrice,
    CLI_FIGURE_FACTOR, PER_MILLION, PRICES_VERIFIED,
};
use crate::search::is_chat_snapshot_file;

const DAY_MS: i64 = 86_400_000;
const MONTHS: [&str; 12] = [
    "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

fn provider_label(provider: &str) -> String {
    match provider {
        "claude" => "Claude Code".into(),
        "codex" => "Codex".into(),
        "gemini" => "Antigravity".into(),
        "copilot" => "Copilot".into(),
        "grok" => "Grok".into(),
        other => other.to_owned(),
    }
}

fn category_label(id: &str) -> Option<&'static str> {
    Some(match id {
        "backend" => "Backend",
        "database" => "Data",
        "auth" => "Authentication",
        "frontend" => "Interface",
        "design" => "Visual design",
        "motion" => "Motion",
        "testing" => "Testing",
        "debugging" => "Debugging",
        "research" => "Research",
        "planning" => "Planning",
        "documentation" => "Writing",
        "devops" => "Build and setup",
        "performance" => "Performance",
        "security" => "Security",
        "voice" => "Voice and audio",
        "study" => "Studying",
        "notes" => "Notes and minutes",
        "organizing" => "Organizing",
        "schedule" => "Schedule and tasks",
        "math" => "Math and numbers",
        "language" => "Language",
        "ideas" => "Ideas",
        "life" => "Everyday life",
        "agents" => "AI agents",
        "cad" => "CAD and 3D modeling",
        "print3d" => "3D printing",
        "robot" => "Robotics",
        "bolt" => "Electrical engineering",
        "chip" => "Electronics",
        "factory" => "Simulation",
        "slides" => "Presentations",
        "table" => "Spreadsheets",
        "chart" => "Data visualization",
        "cards" => "Flashcards",
        "image" => "Image creation",
        "video" => "Video",
        "git" => "Version control",
        "briefcase" => "Careers",
        "gamepad" => "Games",
        "general" => "General",
        _ => return None,
    })
}

fn nice_model_label(raw: &str, provider: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return if provider.is_empty() {
            "Unknown".into()
        } else {
            provider_label(provider)
        };
    }
    let s = if let Some(prefix) = trimmed
        .get(..7)
        .filter(|p| p.eq_ignore_ascii_case("gemini:"))
    {
        let _ = prefix;
        &trimmed[7..]
    } else {
        trimmed
    };

    // Replace digit-digit with digit.digit (char-safe for arbitrary UTF-8 model IDs)
    let bytes = s.as_bytes();
    let mut dotted = String::with_capacity(s.len());
    for (idx, ch) in s.char_indices() {
        if ch == '-'
            && idx > 0
            && idx + 1 < bytes.len()
            && bytes[idx - 1].is_ascii_digit()
            && bytes[idx + 1].is_ascii_digit()
        {
            dotted.push('.');
        } else {
            dotted.push(ch);
        }
    }
    let prefixed = if dotted
        .get(..7)
        .is_some_and(|p| p.eq_ignore_ascii_case("claude-"))
    {
        format!("Claude {}", &dotted[7..])
    } else if dotted
        .get(..4)
        .is_some_and(|p| p.eq_ignore_ascii_case("gpt-"))
    {
        format!("GPT {}", &dotted[4..])
    } else if dotted
        .get(..7)
        .is_some_and(|p| p.eq_ignore_ascii_case("gemini-"))
    {
        format!("Gemini {}", &dotted[7..])
    } else {
        dotted
    };

    // Replace runs of '-'/'_' with single space, title-case ASCII word starts, fix Gpt -> GPT.
    let mut spaced = String::with_capacity(prefixed.len());
    let mut prev_sep = false;
    for ch in prefixed.chars() {
        if ch == '-' || ch == '_' {
            if !prev_sep {
                spaced.push(' ');
                prev_sep = true;
            }
        } else {
            prev_sep = false;
            spaced.push(ch);
        }
    }

    let mut out = String::with_capacity(spaced.len());
    let mut prev_word = false;
    for ch in spaced.chars() {
        let is_word = ch.is_ascii_alphanumeric() || ch == '_';
        if is_word && !prev_word && ch.is_ascii_lowercase() {
            out.push(ch.to_ascii_uppercase());
        } else {
            out.push(ch);
        }
        prev_word = is_word;
    }

    // Whole-word "Gpt" -> "GPT"
    let mut final_out = String::with_capacity(out.len());
    let mut i = 0;
    let out_bytes = out.as_bytes();
    while i < out_bytes.len() {
        if i + 3 <= out_bytes.len() && &out_bytes[i..i + 3] == b"Gpt" {
            let left_ok =
                i == 0 || !(out_bytes[i - 1].is_ascii_alphanumeric() || out_bytes[i - 1] == b'_');
            let right_ok = i + 3 == out_bytes.len()
                || !(out_bytes[i + 3].is_ascii_alphanumeric() || out_bytes[i + 3] == b'_');
            if left_ok && right_ok {
                final_out.push_str("GPT");
                i += 3;
                continue;
            }
        }
        let ch = out[i..].chars().next().unwrap();
        final_out.push(ch);
        i += ch.len_utf8();
    }
    final_out
}

fn path_basename(p: &str) -> String {
    let trimmed = p.trim().trim_end_matches(['/', '\\']);
    if trimmed.is_empty() {
        return String::new();
    }
    trimmed.rsplit(['/', '\\']).next().unwrap_or("").to_owned()
}

fn build_project_map(projects: &[ProjectRef]) -> HashMap<String, String> {
    let mut map = HashMap::new();
    for p in projects {
        if p.id.is_empty() {
            continue;
        }
        let label = p
            .name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned)
            .or_else(|| {
                p.root
                    .as_deref()
                    .map(path_basename)
                    .filter(|s| !s.is_empty())
            })
            .unwrap_or_else(|| p.id.clone());
        map.insert(p.id.clone(), label);
    }
    map
}

fn resolve_component(chat: &Value) -> (String, String) {
    let cat = match chat.get("workContext") {
        Some(Value::String(s)) => s.as_str(),
        Some(Value::Object(obj)) => obj
            .get("category")
            .or_else(|| obj.get("id"))
            .and_then(Value::as_str)
            .unwrap_or(""),
        _ => "",
    };
    if let Some(label) = category_label(cat) {
        (cat.to_owned(), label.to_owned())
    } else {
        ("general".into(), "General".into())
    }
}

fn resolve_project(chat: &Value, project_map: &HashMap<String, String>) -> (String, String) {
    let raw_id = chat
        .get("projectId")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    if !raw_id.is_empty() {
        if let Some(label) = project_map.get(raw_id) {
            return (raw_id.to_owned(), label.clone());
        }
    }
    let explicit = chat
        .get("projectName")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    let root_base = chat
        .get("workspaceDir")
        .and_then(Value::as_str)
        .map(path_basename)
        .unwrap_or_default();
    if !raw_id.is_empty() {
        let label = if !explicit.is_empty() {
            explicit.to_owned()
        } else if !root_base.is_empty() {
            root_base
        } else {
            raw_id.to_owned()
        };
        return (raw_id.to_owned(), label);
    }
    if !explicit.is_empty() || !root_base.is_empty() {
        let label = if !explicit.is_empty() {
            explicit.to_owned()
        } else {
            root_base
        };
        return (format!("ws:{}", label.to_lowercase()), label);
    }
    ("unassigned".into(), "Unassigned".into())
}

const OVERHEAD_SOURCES: [(&str, &str, &str); 7] = [
    ("mcpCore", "Clanker MCP tools (core)", "mcp"),
    ("generativeUi", "Generative UI & visual cue", "text"),
    ("mcpReact", "Emoji reactions (MCP tool)", "mcp"),
    ("previewHint", "2D/3D Preview CLI hint", "text"),
    ("settingsHint", "Settings self-edit hint", "text"),
    ("systemPrompt", "Shared system prompt", "text"),
    ("reactions", "Emoji reactions context", "text"),
];

#[derive(Debug, Clone)]
pub struct TurnClankerOverheadRecord {
    pub pure: bool,
    pub fresh: bool,
    pub text_tokens: f64,
    pub mcp_tokens: f64,
    pub cached_mcp_tokens: f64,
    pub total_tokens: f64,
    pub text_chars: f64,
    pub mcp_chars: f64,
    pub text_usd: f64,
    pub mcp_usd: f64,
    pub usd: f64,
    pub by_source: [f64; 7],
    pub source_usd: [f64; 7],
}

fn extract_turn_overhead(
    raw: Option<&Value>,
    price: Option<&ModelPrice>,
    cache_read: f64,
    cache_write: f64,
) -> Option<TurnClankerOverheadRecord> {
    let obj = raw?.as_object()?;
    let src = obj.get("bySource").and_then(Value::as_object);
    let get_src = |k: &str| {
        src.and_then(|m| m.get(k))
            .and_then(Value::as_f64)
            .map(pos_num)
            .unwrap_or(0.0)
    };
    let by_source = [
        get_src("mcpCore"),
        get_src("generativeUi"),
        get_src("mcpReact"),
        get_src("previewHint"),
        get_src("settingsHint"),
        get_src("systemPrompt"),
        get_src("reactions"),
    ];
    let src_text_sum = by_source[1] + by_source[3] + by_source[4] + by_source[5] + by_source[6];
    let src_mcp_sum = by_source[0] + by_source[2];
    let raw_text = obj
        .get("textTokens")
        .and_then(Value::as_f64)
        .map(pos_num)
        .unwrap_or(0.0);
    let raw_mcp = obj
        .get("mcpTokens")
        .and_then(Value::as_f64)
        .map(pos_num)
        .unwrap_or(0.0);
    let text_tokens = if raw_text > 0.0 {
        raw_text
    } else {
        src_text_sum
    };
    let mcp_tokens = if raw_mcp > 0.0 { raw_mcp } else { src_mcp_sum };
    let total_tokens = text_tokens + mcp_tokens;
    let pure = obj.get("pure").and_then(Value::as_bool).unwrap_or(false);
    let fresh = obj.get("fresh").and_then(Value::as_bool).unwrap_or(false);
    let mcp_cached = !fresh && cache_read > 0.0 && mcp_tokens > 0.0;
    let input_rate = price.map(|p| pos_num(p.input)).unwrap_or(0.0);
    let cached_rate = price
        .map(|p| p.cached_input.map(pos_num).unwrap_or(input_rate))
        .unwrap_or(0.0);
    let cache_write_rate = price
        .map(|p| p.cache_write.map(pos_num).unwrap_or(input_rate))
        .unwrap_or(0.0);
    let mcp_rate = if mcp_cached {
        cached_rate
    } else if cache_write > 0.0 && cache_write_rate > 0.0 {
        cache_write_rate
    } else {
        input_rate
    };
    let text_usd = (text_tokens * input_rate) / PER_MILLION;
    let mcp_usd = (mcp_tokens * mcp_rate) / PER_MILLION;
    let source_usd = [
        (by_source[0] * mcp_rate) / PER_MILLION,
        (by_source[1] * input_rate) / PER_MILLION,
        (by_source[2] * mcp_rate) / PER_MILLION,
        (by_source[3] * input_rate) / PER_MILLION,
        (by_source[4] * input_rate) / PER_MILLION,
        (by_source[5] * input_rate) / PER_MILLION,
        (by_source[6] * input_rate) / PER_MILLION,
    ];
    let text_chars = obj
        .get("textChars")
        .and_then(Value::as_f64)
        .map(pos_num)
        .unwrap_or(0.0);
    let mcp_chars = obj
        .get("mcpChars")
        .and_then(Value::as_f64)
        .map(pos_num)
        .unwrap_or(0.0);
    Some(TurnClankerOverheadRecord {
        pure,
        fresh,
        text_tokens,
        mcp_tokens,
        cached_mcp_tokens: if mcp_cached { mcp_tokens } else { 0.0 },
        total_tokens,
        text_chars,
        mcp_chars,
        text_usd,
        mcp_usd,
        usd: text_usd + mcp_usd,
        by_source,
        source_usd,
    })
}

#[derive(Debug, Clone)]
pub struct TurnUsageRecord {
    pub chat_id: Option<String>,
    pub forked_from: Option<String>,
    pub reply_index: usize,
    pub run_key: Option<String>,
    pub at: i64,
    pub provider: String,
    pub model_id: String,
    pub model_label: String,
    pub component_id: String,
    pub component_label: String,
    pub project_id: String,
    pub project_label: String,
    pub input: f64,
    pub output: f64,
    pub cache_read: f64,
    pub cache_write: f64,
    pub cache: f64,
    pub total: f64,
    pub usd: f64,
    pub unpriced: bool,
    pub cache_savings_usd: f64,
    pub billing: String,
    pub estimated: bool,
    pub clanker_overhead: Option<TurnClankerOverheadRecord>,
}

// Forks preserve reply IDs and, on earlier builds, the original run boundaries.
// Never merge legacy turns on a reply timestamp or prompt text alone.
fn run_key(id: Option<&str>, telemetry: Option<&Value>, provider: &str) -> Option<String> {
    if let Some(id) = id.filter(|id| !id.is_empty()) {
        return Some(format!("id:{id}"));
    }
    let t = telemetry?;
    let start = t["startedAt"].as_i64()?;
    let end = t["endedAt"].as_i64()?;
    let model = t["model"].as_str().unwrap_or_default();
    (end > start).then(|| format!("legacy:{start}:{end}:{provider}:{model}"))
}

/// Extracts normalized per-turn token + cost records from one stored chat snapshot JSON.
pub fn extract_chat_records(
    chat: &Value,
    live_prices: &BTreeMap<String, Value>,
    now_ms: i64,
    project_map: &HashMap<String, String>,
) -> Vec<TurnUsageRecord> {
    let mut records = Vec::new();
    let Some(messages) = chat.get("messages").and_then(Value::as_array) else {
        return records;
    };
    let (comp_id, comp_label) = resolve_component(chat);
    let (proj_id, proj_label) = resolve_project(chat, project_map);
    let chat_id = chat
        .get("id")
        .and_then(Value::as_str)
        .map(ToOwned::to_owned);
    let chat_agent = chat
        .get("agent")
        .and_then(Value::as_str)
        .unwrap_or("claude");
    let chat_updated = chat.get("updatedAt").and_then(Value::as_str);
    let chat_created = chat.get("createdAt").and_then(Value::as_str);
    let chat_model = chat.get("modelId").and_then(Value::as_str).unwrap_or("");

    let mut prev_claude_cost = 0.0f64;
    let mut agy_rise = AgyRiser::default();

    for (reply_index, entry) in messages.iter().enumerate() {
        if entry.get("role").and_then(Value::as_str) != Some("assistant")
            || entry.get("elsewhere").is_some()
        {
            continue;
        }
        let provider = entry
            .get("agent")
            .and_then(Value::as_str)
            .unwrap_or(chat_agent)
            .to_ascii_lowercase();
        let at = entry
            .get("at")
            .and_then(Value::as_str)
            .or(chat_updated)
            .or(chat_created)
            .and_then(parse_iso_timestamp_ms)
            .unwrap_or(now_ms);
        let api_cost = entry.get("apiCost");
        let raw_model = api_cost
            .and_then(|c| c.get("model"))
            .and_then(Value::as_str)
            .or_else(|| entry.get("model").and_then(Value::as_str))
            .or_else(|| entry.get("modelLabel").and_then(Value::as_str))
            .or_else(|| entry.get("modelId").and_then(Value::as_str))
            .unwrap_or(chat_model);
        let norm_m = normalize_model(raw_model);
        let model_id = if norm_m.is_empty() {
            provider.clone()
        } else {
            norm_m
        };
        let label_src = if raw_model.is_empty() {
            model_id.as_str()
        } else {
            raw_model
        };
        let model_label = nice_model_label(label_src, &provider);
        let scalar_tokens = entry
            .get("tokens")
            .and_then(Value::as_f64)
            .filter(|n| n.is_finite())
            .or_else(|| {
                entry
                    .get("totalTokens")
                    .and_then(Value::as_f64)
                    .filter(|n| n.is_finite())
            });
        let entry_usage = entry.get("usage").filter(|v| !v.is_null());

        let tok;
        let mut usd: Option<f64> = None;

        if provider == "gemini"
            && (entry_usage.is_some() || pos_num(scalar_tokens.unwrap_or(0.0)) > 0.0)
        {
            let Some(rise) = agy_rise.next(entry_usage, scalar_tokens) else {
                continue;
            };
            tok = extract_tokens(Some(&rise));
            usd = turn_cost(label_src, None, Some(&rise), live_prices, at).map(|r| r.usd);
        } else {
            let parsed_usage = parse_usage_input(entry_usage, scalar_tokens);
            tok = extract_tokens(parsed_usage.as_ref());
            let saved_usd = api_cost
                .and_then(|c| c.get("usd"))
                .and_then(Value::as_f64)
                .filter(|v| v.is_finite() && *v > 0.0);
            let saved_source = api_cost
                .and_then(|c| c.get("source"))
                .and_then(Value::as_str);
            let entry_cost_usd = entry
                .get("costUsd")
                .and_then(Value::as_f64)
                .filter(|v| v.is_finite() && *v > 0.0);

            if let Some(u) = saved_usd {
                let factor = if saved_source == Some("reported") {
                    CLI_FIGURE_FACTOR
                } else {
                    1.0
                };
                usd = Some(u * factor);
            } else if provider == "claude" {
                if let Some(c) = entry_cost_usd {
                    let delta = if c >= prev_claude_cost {
                        c - prev_claude_cost
                    } else {
                        c
                    };
                    prev_claude_cost = c;
                    usd = Some(delta * CLI_FIGURE_FACTOR);
                } else if parsed_usage.is_some() {
                    usd = turn_cost(label_src, None, parsed_usage.as_ref(), live_prices, at)
                        .map(|r| r.usd);
                }
            } else if provider == "grok" {
                if let Some(c) = entry_cost_usd {
                    usd = Some(c);
                } else if parsed_usage.is_some() {
                    usd = turn_cost(label_src, None, parsed_usage.as_ref(), live_prices, at)
                        .map(|r| r.usd);
                }
            } else if parsed_usage.is_some() {
                usd = turn_cost(label_src, None, parsed_usage.as_ref(), live_prices, at)
                    .map(|r| r.usd);
            }
        }

        let cache = tok.cache_read + tok.cache_write;
        let total = tok.input + tok.output + cache;
        let usd_val = usd.filter(|v| *v > 0.0).unwrap_or(0.0);
        if total == 0.0 && usd_val <= 0.0 {
            continue;
        }

        let price = price_for(label_src, live_prices);
        let cache_savings_usd = compute_cache_savings(price.as_ref(), tok.cache_read);
        let clanker_overhead = extract_turn_overhead(
            entry.get("clankerOverhead"),
            price.as_ref(),
            tok.cache_read,
            tok.cache_write,
        );
        let billing = if api_cost
            .and_then(|c| c.get("billing"))
            .and_then(Value::as_str)
            == Some("apiKey")
        {
            "apiKey".to_owned()
        } else {
            "subscription".to_owned()
        };

        records.push(TurnUsageRecord {
            chat_id: chat_id.clone(),
            forked_from: chat["forkedFrom"].as_str().map(str::to_owned),
            reply_index,
            run_key: run_key(
                entry["historyRunId"].as_str(),
                entry.get("runTelemetry"),
                &provider,
            ),
            at,
            provider,
            model_id,
            model_label,
            component_id: comp_id.clone(),
            component_label: comp_label.clone(),
            project_id: proj_id.clone(),
            project_label: proj_label.clone(),
            input: tok.input,
            output: tok.output,
            cache_read: tok.cache_read,
            cache_write: tok.cache_write,
            cache,
            total,
            usd: usd_val,
            unpriced: usd_val <= 0.0 && total > 0.0,
            cache_savings_usd,
            billing,
            estimated: tok.estimated,
            clanker_overhead,
        });
    }
    records
}

pub(crate) fn format_iso_utc(ms: i64) -> String {
    let days = ms.div_euclid(DAY_MS);
    let rem = ms.rem_euclid(DAY_MS);
    let (y, m, d) = civil_from_days(days);
    let secs = rem / 1000;
    let millis = rem % 1000;
    let hh = secs / 3600;
    let mm = (secs % 3600) / 60;
    let ss = secs % 60;
    format!("{y:04}-{m:02}-{d:02}T{hh:02}:{mm:02}:{ss:02}.{millis:03}Z")
}

fn day_key(ms: i64) -> String {
    let (y, m, d) = civil_from_days(ms.div_euclid(DAY_MS));
    format!("{y:04}-{m:02}-{d:02}")
}

fn month_key(ms: i64) -> String {
    let (y, m, _) = civil_from_days(ms.div_euclid(DAY_MS));
    format!("{y:04}-{m:02}")
}

fn short_day_label(iso_day: &str) -> String {
    let mut parts = iso_day.split('-');
    let _y = parts.next();
    let m: usize = parts.next().and_then(|s| s.parse().ok()).unwrap_or(1);
    let d: u32 = parts.next().and_then(|s| s.parse().ok()).unwrap_or(1);
    format!("{} {d}", MONTHS[m.saturating_sub(1).min(11)])
}

fn short_month_label(iso_month: &str) -> String {
    let mut parts = iso_month.split('-');
    let y = parts.next().unwrap_or("");
    let m: usize = parts.next().and_then(|s| s.parse().ok()).unwrap_or(1);
    let yy = if y.len() >= 2 { &y[y.len() - 2..] } else { y };
    format!("{} '{yy}", MONTHS[m.saturating_sub(1).min(11)])
}

#[derive(Default)]
struct BucketAgg {
    key: String,
    label: String,
    input: f64,
    output: f64,
    cache_read: f64,
    cache_write: f64,
    cache: f64,
    total: f64,
    usd: f64,
    by_provider: BTreeMap<String, (f64, f64)>,
}

impl BucketAgg {
    fn new(key: String, label: String) -> Self {
        Self {
            key,
            label,
            ..Self::default()
        }
    }
}

#[derive(Default)]
struct ProviderAgg {
    provider: String,
    label: String,
    input: f64,
    output: f64,
    cache_read: f64,
    cache_write: f64,
    cache: f64,
    total: f64,
    usd: f64,
    subscription_usd: f64,
    api_key_usd: f64,
    turns: usize,
    models: HashSet<String>,
}

#[derive(Default)]
struct ModelAgg {
    id: String,
    label: String,
    provider: String,
    input: f64,
    output: f64,
    cache_read: f64,
    cache_write: f64,
    cache: f64,
    total: f64,
    usd: f64,
    turns: usize,
}

#[derive(Default)]
struct CompAgg {
    id: String,
    label: String,
    input: f64,
    output: f64,
    cache_read: f64,
    cache_write: f64,
    cache: f64,
    total: f64,
    usd: f64,
    turns: usize,
    chats: HashSet<String>,
}

#[derive(Default)]
struct ProjAgg {
    id: String,
    label: String,
    input: f64,
    output: f64,
    cache_read: f64,
    cache_write: f64,
    cache: f64,
    total: f64,
    usd: f64,
    turns: usize,
    chats: HashSet<String>,
    by_provider: HashMap<String, f64>,
    last_at: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct IdleProject {
    id: String,
    label: String,
}

/// Builds the complete Usage History snapshot JSON matching `usage-history.js:summarizeRecords`.
pub fn summarize_records(
    records: &[TurnUsageRecord],
    range: &str,
    now_ms: i64,
    live_at: Option<u64>,
    projects: &[ProjectRef],
) -> Value {
    let normalized_range = match range {
        "7d" | "30d" | "all" => range,
        _ => "30d",
    };
    let cutoff = match normalized_range {
        "7d" => now_ms - 7 * DAY_MS,
        "30d" => now_ms - 30 * DAY_MS,
        _ => i64::MIN,
    };
    let project_map = build_project_map(projects);

    let mut tot_input = 0.0f64;
    let mut tot_output = 0.0f64;
    let mut tot_cache_read = 0.0f64;
    let mut tot_cache_write = 0.0f64;
    let mut tot_cache = 0.0f64;
    let mut tot_total = 0.0f64;
    let mut tot_usd = 0.0f64;
    let mut tot_sub_usd = 0.0f64;
    let mut tot_api_usd = 0.0f64;
    let mut tot_cache_savings = 0.0f64;
    let mut tot_turns = 0usize;
    let mut seen_runs = HashSet::new();
    let mut token_turns = 0usize;
    let mut peak: Option<&TurnUsageRecord> = None;
    let mut tot_estimated = 0usize;
    let mut tot_unpriced = 0usize;
    let mut ov_tracked_turns = 0usize;
    let mut ov_untracked_turns = 0usize;
    let mut ov_pure_turns = 0usize;
    let mut ov_text_tokens = 0.0f64;
    let mut ov_mcp_tokens = 0.0f64;
    let mut ov_cached_mcp_tokens = 0.0f64;
    let mut ov_total_tokens = 0.0f64;
    let mut ov_text_chars = 0.0f64;
    let mut ov_mcp_chars = 0.0f64;
    let mut ov_text_usd = 0.0f64;
    let mut ov_mcp_usd = 0.0f64;
    let mut ov_usd = 0.0f64;
    let mut ov_tracked_total_tokens = 0.0f64;
    let mut ov_tracked_total_usd = 0.0f64;
    let mut ov_by_src_tokens = [0.0f64; 7];
    let mut ov_by_src_usd = [0.0f64; 7];

    let mut chat_set: HashSet<&str> = HashSet::new();
    let mut provider_map: HashMap<&str, ProviderAgg> = HashMap::new();
    let mut model_map: HashMap<(&str, &str), ModelAgg> = HashMap::new();
    let mut comp_map: HashMap<&str, CompAgg> = HashMap::new();
    let mut proj_agg_map: HashMap<&str, ProjAgg> = HashMap::new();
    let mut bucket_map: BTreeMap<String, BucketAgg> = BTreeMap::new();

    let use_monthly = normalized_range == "all";
    if !use_monthly {
        let days = if normalized_range == "7d" { 7 } else { 30 };
        for i in (0..days).rev() {
            let k = day_key(now_ms - i * DAY_MS);
            let lbl = short_day_label(&k);
            bucket_map.insert(k.clone(), BucketAgg::new(k, lbl));
        }
    }

    let mut earliest: Option<i64> = None;

    // Older forks predate telemetry. Only suppress a copied reply when the
    // direct parent is present and the position, time and counters agree.
    let originals: HashMap<_, _> = records
        .iter()
        .filter(|r| r.run_key.is_none())
        .filter_map(|r| Some(((r.chat_id.as_deref()?, r.reply_index), r)))
        .collect();
    for r in records {
        if cutoff > i64::MIN && r.at < cutoff {
            continue;
        }
        if r.run_key.is_none()
            && r.forked_from
                .as_deref()
                .filter(|id| Some(*id) != r.chat_id.as_deref())
                .and_then(|id| originals.get(&(id, r.reply_index)))
                .is_some_and(|p| {
                    p.at == r.at
                        && p.provider == r.provider
                        && p.model_id == r.model_id
                        && p.input == r.input
                        && p.output == r.output
                        && p.cache_read == r.cache_read
                        && p.cache_write == r.cache_write
                        && p.total > 0.0
                })
        {
            continue;
        }
        if r.run_key.as_ref().is_some_and(|id| !seen_runs.insert(id)) {
            continue;
        }
        if r.total > 0.0 {
            token_turns += 1;
            if peak.is_none_or(|p| (r.total, r.at) > (p.total, p.at)) {
                peak = Some(r);
            }
        }
        earliest = Some(match earliest {
            Some(prev) => prev.min(r.at),
            None => r.at,
        });
        if let Some(cid) = r.chat_id.as_deref() {
            chat_set.insert(cid);
        }
        tot_input += r.input;
        tot_output += r.output;
        tot_cache_read += r.cache_read;
        tot_cache_write += r.cache_write;
        tot_cache += r.cache;
        tot_total += r.total;
        tot_usd += r.usd;
        if r.billing == "apiKey" {
            tot_api_usd += r.usd;
        } else {
            tot_sub_usd += r.usd;
        }
        tot_cache_savings += r.cache_savings_usd;
        tot_turns += 1;
        if r.estimated {
            tot_estimated += 1;
        }
        if r.unpriced {
            tot_unpriced += 1;
        }
        if let Some(c) = r.clanker_overhead.as_ref() {
            ov_tracked_turns += 1;
            if c.pure {
                ov_pure_turns += 1;
            }
            ov_text_tokens += c.text_tokens;
            ov_mcp_tokens += c.mcp_tokens;
            ov_cached_mcp_tokens += c.cached_mcp_tokens;
            ov_total_tokens += c.total_tokens;
            ov_text_chars += c.text_chars;
            ov_mcp_chars += c.mcp_chars;
            ov_text_usd += c.text_usd;
            ov_mcp_usd += c.mcp_usd;
            ov_usd += c.usd;
            ov_tracked_total_tokens += r.total;
            ov_tracked_total_usd += r.usd;
            for i in 0..7 {
                ov_by_src_tokens[i] += c.by_source[i];
                ov_by_src_usd[i] += c.source_usd[i];
            }
        } else {
            ov_untracked_turns += 1;
        }

        let prov = provider_map
            .entry(r.provider.as_str())
            .or_insert_with(|| ProviderAgg {
                provider: r.provider.clone(),
                label: provider_label(&r.provider),
                ..ProviderAgg::default()
            });
        prov.input += r.input;
        prov.output += r.output;
        prov.cache_read += r.cache_read;
        prov.cache_write += r.cache_write;
        prov.cache += r.cache;
        prov.total += r.total;
        prov.usd += r.usd;
        if r.billing == "apiKey" {
            prov.api_key_usd += r.usd;
        } else {
            prov.subscription_usd += r.usd;
        }
        prov.turns += 1;
        if !prov.models.contains(r.model_id.as_str()) {
            prov.models.insert(r.model_id.clone());
        }

        let mod_agg = model_map
            .entry((r.provider.as_str(), r.model_id.as_str()))
            .or_insert_with(|| ModelAgg {
                id: r.model_id.clone(),
                label: r.model_label.clone(),
                provider: r.provider.clone(),
                ..ModelAgg::default()
            });
        mod_agg.input += r.input;
        mod_agg.output += r.output;
        mod_agg.cache_read += r.cache_read;
        mod_agg.cache_write += r.cache_write;
        mod_agg.cache += r.cache;
        mod_agg.total += r.total;
        mod_agg.usd += r.usd;
        mod_agg.turns += 1;

        let comp = comp_map
            .entry(r.component_id.as_str())
            .or_insert_with(|| CompAgg {
                id: r.component_id.clone(),
                label: r.component_label.clone(),
                ..CompAgg::default()
            });
        comp.input += r.input;
        comp.output += r.output;
        comp.cache_read += r.cache_read;
        comp.cache_write += r.cache_write;
        comp.cache += r.cache;
        comp.total += r.total;
        comp.usd += r.usd;
        comp.turns += 1;
        if let Some(cid) = r.chat_id.as_deref() {
            if !comp.chats.contains(cid) {
                comp.chats.insert(cid.to_owned());
            }
        }

        let p_id = if r.project_id.is_empty() {
            "unassigned"
        } else {
            r.project_id.as_str()
        };
        let proj = proj_agg_map.entry(p_id).or_insert_with(|| {
            let p_label = project_map.get(p_id).cloned().unwrap_or_else(|| {
                if !r.project_label.is_empty() {
                    r.project_label.clone()
                } else if p_id == "unassigned" {
                    "Unassigned".into()
                } else {
                    p_id.to_owned()
                }
            });
            ProjAgg {
                id: p_id.to_owned(),
                label: p_label,
                ..ProjAgg::default()
            }
        });
        proj.input += r.input;
        proj.output += r.output;
        proj.cache_read += r.cache_read;
        proj.cache_write += r.cache_write;
        proj.cache += r.cache;
        proj.total += r.total;
        proj.usd += r.usd;
        proj.turns += 1;
        if let Some(cid) = r.chat_id.as_deref() {
            if !proj.chats.contains(cid) {
                proj.chats.insert(cid.to_owned());
            }
        }
        if let Some(existing) = proj.by_provider.get_mut(r.provider.as_str()) {
            *existing += r.total;
        } else {
            proj.by_provider.insert(r.provider.clone(), r.total);
        }
        if r.at > proj.last_at {
            proj.last_at = r.at;
        }

        let b_key = if use_monthly {
            month_key(r.at)
        } else {
            day_key(r.at)
        };
        let bucket = if let Some(b) = bucket_map.get_mut(b_key.as_str()) {
            b
        } else {
            let lbl = if use_monthly {
                short_month_label(&b_key)
            } else {
                short_day_label(&b_key)
            };
            bucket_map
                .entry(b_key.clone())
                .or_insert_with(|| BucketAgg::new(b_key, lbl))
        };
        bucket.input += r.input;
        bucket.output += r.output;
        bucket.cache_read += r.cache_read;
        bucket.cache_write += r.cache_write;
        bucket.cache += r.cache;
        bucket.total += r.total;
        bucket.usd += r.usd;
        if let Some(pb) = bucket.by_provider.get_mut(r.provider.as_str()) {
            pb.0 += r.total;
            pb.1 += r.usd;
        } else {
            bucket
                .by_provider
                .insert(r.provider.clone(), (r.total, r.usd));
        }
    }

    let mut by_provider: Vec<ProviderAgg> = provider_map.into_values().collect();
    by_provider.sort_by(|a, b| {
        b.total
            .total_cmp(&a.total)
            .then_with(|| b.usd.total_cmp(&a.usd))
            .then_with(|| a.provider.cmp(&b.provider))
    });
    let by_provider_json: Vec<Value> = by_provider
        .into_iter()
        .map(|p| {
            json!({
                "provider": p.provider,
                "label": p.label,
                "input": p.input,
                "output": p.output,
                "cacheRead": p.cache_read,
                "cacheWrite": p.cache_write,
                "cache": p.cache,
                "total": p.total,
                "usd": p.usd,
                "subscriptionUsd": p.subscription_usd,
                "apiKeyUsd": p.api_key_usd,
                "turns": p.turns,
                "modelCount": p.models.len(),
            })
        })
        .collect();

    let mut by_model: Vec<ModelAgg> = model_map.into_values().collect();
    by_model.sort_by(|a, b| {
        b.total
            .total_cmp(&a.total)
            .then_with(|| b.usd.total_cmp(&a.usd))
            .then_with(|| a.id.cmp(&b.id))
    });
    let by_model_json: Vec<Value> = by_model
        .into_iter()
        .map(|m| {
            json!({
                "id": m.id,
                "label": m.label,
                "provider": m.provider,
                "input": m.input,
                "output": m.output,
                "cacheRead": m.cache_read,
                "cacheWrite": m.cache_write,
                "cache": m.cache,
                "total": m.total,
                "usd": m.usd,
                "turns": m.turns,
            })
        })
        .collect();

    let mut by_comp: Vec<CompAgg> = comp_map.into_values().collect();
    by_comp.sort_by(|a, b| {
        b.total
            .total_cmp(&a.total)
            .then_with(|| b.usd.total_cmp(&a.usd))
            .then_with(|| a.id.cmp(&b.id))
    });
    let by_comp_json: Vec<Value> = by_comp
        .into_iter()
        .map(|c| {
            json!({
                "id": c.id,
                "label": c.label,
                "input": c.input,
                "output": c.output,
                "cacheRead": c.cache_read,
                "cacheWrite": c.cache_write,
                "cache": c.cache,
                "total": c.total,
                "usd": c.usd,
                "turns": c.turns,
                "chats": c.chats.len(),
            })
        })
        .collect();

    let mut idle_projects: Vec<IdleProject> = project_map
        .iter()
        .filter(|(id, _)| !proj_agg_map.contains_key(id.as_str()))
        .map(|(id, label)| IdleProject {
            id: id.clone(),
            label: label.clone(),
        })
        .collect();
    idle_projects.sort_by(|a, b| a.label.cmp(&b.label));

    let grand_total = tot_total.max(1.0);
    let mut proj_list: Vec<ProjAgg> = proj_agg_map.into_values().collect();
    proj_list.sort_by(|a, b| {
        b.total
            .total_cmp(&a.total)
            .then_with(|| b.usd.total_cmp(&a.usd))
            .then_with(|| a.label.cmp(&b.label))
    });

    let mut by_project_json: Vec<Value> = Vec::with_capacity(proj_list.len());
    let mut active_projects: Vec<(String, String, f64, f64, f64)> = Vec::new();
    for (idx, p) in proj_list.into_iter().enumerate() {
        let top_prov = p
            .by_provider
            .iter()
            .max_by(|a, b| a.1.total_cmp(b.1))
            .map(|(k, _)| k.clone())
            .unwrap_or_else(|| "claude".into());
        let share = if tot_total > 0.0 {
            p.total / grand_total
        } else {
            0.0
        };
        if p.total > 0.0 {
            active_projects.push((p.id.clone(), p.label.clone(), p.total, share, p.usd));
        }
        by_project_json.push(json!({
            "id": p.id,
            "label": p.label,
            "rank": idx + 1,
            "provider": top_prov,
            "input": p.input,
            "output": p.output,
            "cacheRead": p.cache_read,
            "cacheWrite": p.cache_write,
            "cache": p.cache,
            "total": p.total,
            "share": share,
            "usd": p.usd,
            "turns": p.turns,
            "chats": p.chats.len(),
            "lastAt": if p.last_at > 0 { Value::from(p.last_at) } else { Value::Null },
        }));
    }

    let top3_tokens: f64 = active_projects.iter().take(3).map(|p| p.2).sum();
    let mid = active_projects.len() / 2;
    let median_tokens = if active_projects.is_empty() {
        0.0
    } else if active_projects.len() % 2 == 1 {
        active_projects[mid].2
    } else {
        ((active_projects[mid - 1].2 + active_projects[mid].2) / 2.0).round()
    };

    let most = active_projects.first().map(|p| {
        json!({
            "id": p.0,
            "label": p.1,
            "total": p.2,
            "share": p.3,
            "usd": p.4,
        })
    });
    let least = active_projects.last().map(|p| {
        json!({
            "id": p.0,
            "label": p.1,
            "total": p.2,
            "share": p.3,
            "usd": p.4,
        })
    });

    let series_json: Vec<Value> = bucket_map
        .into_values()
        .map(|b| {
            let bp: BTreeMap<String, Value> = b
                .by_provider
                .into_iter()
                .map(|(k, (t, u))| (k, json!({ "total": t, "usd": u })))
                .collect();
            json!({
                "key": b.key,
                "label": b.label,
                "input": b.input,
                "output": b.output,
                "cacheRead": b.cache_read,
                "cacheWrite": b.cache_write,
                "cache": b.cache,
                "total": b.total,
                "usd": b.usd,
                "byProvider": bp,
            })
        })
        .collect();

    let ov_denom = ov_total_tokens.max(1.0);
    let mut ov_by_source: Vec<(usize, f64, f64)> = (0..7)
        .filter(|&i| ov_by_src_tokens[i] > 0.0)
        .map(|i| (i, ov_by_src_tokens[i], ov_by_src_usd[i]))
        .collect();
    ov_by_source.sort_by(|a, b| b.1.total_cmp(&a.1).then_with(|| b.2.total_cmp(&a.2)));
    let ov_by_source_json: Vec<Value> = ov_by_source
        .into_iter()
        .map(|(i, tokens, usd)| {
            let (id, label, kind) = OVERHEAD_SOURCES[i];
            json!({
                "id": id,
                "label": label,
                "kind": kind,
                "tokens": tokens,
                "usd": usd,
                "share": if ov_total_tokens > 0.0 { tokens / ov_denom } else { 0.0 },
                "avgPerTurn": if ov_tracked_turns > 0 { tokens / (ov_tracked_turns as f64) } else { 0.0 },
            })
        })
        .collect();

    let clanker_overhead_json = json!({
        "trackedTurns": ov_tracked_turns,
        "untrackedTurns": ov_untracked_turns,
        "pureTurns": ov_pure_turns,
        "textTokens": ov_text_tokens,
        "mcpTokens": ov_mcp_tokens,
        "cachedMcpTokens": ov_cached_mcp_tokens,
        "totalTokens": ov_total_tokens,
        "textChars": ov_text_chars,
        "mcpChars": ov_mcp_chars,
        "textUsd": ov_text_usd,
        "mcpUsd": ov_mcp_usd,
        "usd": ov_usd,
        "trackedTotalTokens": ov_tracked_total_tokens,
        "trackedTotalUsd": ov_tracked_total_usd,
        "shareOfTokens": if ov_tracked_total_tokens > 0.0 { ov_total_tokens / ov_tracked_total_tokens } else { 0.0 },
        "shareOfUsd": if ov_tracked_total_usd > 0.0 { ov_usd / ov_tracked_total_usd } else { 0.0 },
        "avgPerTurn": if ov_tracked_turns > 0 { ov_total_tokens / (ov_tracked_turns as f64) } else { 0.0 },
        "bySource": ov_by_source_json,
    });

    json!({
        "range": normalized_range,
        "bucketUnit": if use_monthly { "month" } else { "day" },
        "since": earliest.map(format_iso_utc),
        "generatedAt": format_iso_utc(now_ms),
        "prices": {
            "verified": PRICES_VERIFIED,
            "liveAt": live_at,
        },
        "totals": {
            "input": tot_input,
            "output": tot_output,
            "cacheRead": tot_cache_read,
            "cacheWrite": tot_cache_write,
            "cache": tot_cache,
            "total": tot_total,
            "usd": tot_usd,
            "subscriptionUsd": tot_sub_usd,
            "apiKeyUsd": tot_api_usd,
            "cacheSavingsUsd": tot_cache_savings,
            "turns": tot_turns,
            "chats": chat_set.len(),
            "estimatedTurns": tot_estimated,
            "unpricedTurns": tot_unpriced,
        },
        "turnStats": {
            "count": token_turns,
            "average": (token_turns > 0).then_some(tot_total / token_turns as f64),
            "peak": peak.map(|r| json!({
                "chatId": r.chat_id, "replyIndex": r.reply_index, "at": r.at,
                "modelLabel": r.model_label, "projectLabel": r.project_label,
                "total": r.total, "input": r.input, "output": r.output, "cache": r.cache,
                "estimated": r.estimated
            }))
        },
        "clankerOverhead": clanker_overhead_json,
        "byProvider": by_provider_json,
        "byModel": by_model_json,
        "byComponent": by_comp_json,
        "byProject": by_project_json,
        "idleProjects": idle_projects,
        "projectStats": {
            "activeCount": active_projects.len(),
            "registeredCount": project_map.len().max(active_projects.len()),
            "idleCount": idle_projects.len(),
            "top3Share": if tot_total > 0.0 { top3_tokens / grand_total } else { 0.0 },
            "medianTokens": median_tokens,
            "most": most,
            "least": least,
        },
        "series": series_json,
    })
}

/// Minimal typed projection of a chat JSON file for usage extraction (skips message text, tool outputs, diffs).
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct UsageChatFile {
    id: Option<String>,
    forked_from: Option<String>,
    agent: Option<String>,
    model_id: Option<String>,
    project_id: Option<String>,
    project_name: Option<String>,
    workspace_dir: Option<String>,
    work_context: Option<Value>,
    created_at: Option<String>,
    updated_at: Option<String>,
    messages: Option<Vec<UsageMsgFile>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct UsageApiCostFile {
    model: Option<String>,
    usd: Option<f64>,
    source: Option<String>,
    billing: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct UsageMsgFile {
    role: Option<String>,
    history_run_id: Option<String>,
    run_telemetry: Option<Value>,
    agent: Option<String>,
    at: Option<String>,
    model: Option<String>,
    model_label: Option<String>,
    model_id: Option<String>,
    tokens: Option<f64>,
    total_tokens: Option<f64>,
    cost_usd: Option<f64>,
    usage: Option<Value>,
    api_cost: Option<UsageApiCostFile>,
    clanker_overhead: Option<Value>,
    elsewhere: Option<Value>,
}

fn extract_usage_file_records(
    chat: &UsageChatFile,
    live_prices: &BTreeMap<String, Value>,
    now_ms: i64,
    project_map: &HashMap<String, String>,
) -> Vec<TurnUsageRecord> {
    let mut records = Vec::new();
    let Some(messages) = chat.messages.as_deref() else {
        return records;
    };
    let cat = match chat.work_context.as_ref() {
        Some(Value::String(s)) => s.as_str(),
        Some(Value::Object(obj)) => obj
            .get("category")
            .or_else(|| obj.get("id"))
            .and_then(Value::as_str)
            .unwrap_or(""),
        _ => "",
    };
    let (comp_id, comp_label) = if let Some(label) = category_label(cat) {
        (cat.to_owned(), label.to_owned())
    } else {
        ("general".into(), "General".into())
    };

    let raw_id = chat.project_id.as_deref().map(str::trim).unwrap_or("");
    let (proj_id, proj_label) = if !raw_id.is_empty() {
        if let Some(label) = project_map.get(raw_id) {
            (raw_id.to_owned(), label.clone())
        } else {
            let explicit = chat.project_name.as_deref().map(str::trim).unwrap_or("");
            let root_base = chat
                .workspace_dir
                .as_deref()
                .map(path_basename)
                .unwrap_or_default();
            let label = if !explicit.is_empty() {
                explicit.to_owned()
            } else if !root_base.is_empty() {
                root_base
            } else {
                raw_id.to_owned()
            };
            (raw_id.to_owned(), label)
        }
    } else {
        let explicit = chat.project_name.as_deref().map(str::trim).unwrap_or("");
        let root_base = chat
            .workspace_dir
            .as_deref()
            .map(path_basename)
            .unwrap_or_default();
        if !explicit.is_empty() || !root_base.is_empty() {
            let label = if !explicit.is_empty() {
                explicit.to_owned()
            } else {
                root_base
            };
            (format!("ws:{}", label.to_lowercase()), label)
        } else {
            ("unassigned".into(), "Unassigned".into())
        }
    };

    let chat_agent = chat.agent.as_deref().unwrap_or("claude");
    let chat_updated = chat.updated_at.as_deref();
    let chat_created = chat.created_at.as_deref();
    let chat_model = chat.model_id.as_deref().unwrap_or("");

    let mut prev_claude_cost = 0.0f64;
    let mut agy_rise = AgyRiser::default();

    for (reply_index, entry) in messages.iter().enumerate() {
        if entry.role.as_deref() != Some("assistant") || entry.elsewhere.is_some() {
            continue;
        }
        let provider = entry
            .agent
            .as_deref()
            .unwrap_or(chat_agent)
            .to_ascii_lowercase();
        let at = entry
            .at
            .as_deref()
            .or(chat_updated)
            .or(chat_created)
            .and_then(parse_iso_timestamp_ms)
            .unwrap_or(now_ms);
        let api_cost = entry.api_cost.as_ref();
        let raw_model = api_cost
            .and_then(|c| c.model.as_deref())
            .or(entry.model.as_deref())
            .or(entry.model_label.as_deref())
            .or(entry.model_id.as_deref())
            .unwrap_or(chat_model);
        let norm_m = normalize_model(raw_model);
        let model_id = if norm_m.is_empty() {
            provider.clone()
        } else {
            norm_m
        };
        let label_src = if raw_model.is_empty() {
            model_id.as_str()
        } else {
            raw_model
        };
        let model_label = nice_model_label(label_src, &provider);
        let scalar_tokens = entry
            .tokens
            .filter(|n| n.is_finite())
            .or_else(|| entry.total_tokens.filter(|n| n.is_finite()));
        let entry_usage = entry.usage.as_ref().filter(|v| !v.is_null());

        let tok;
        let mut usd: Option<f64> = None;

        if provider == "gemini"
            && (entry_usage.is_some() || pos_num(scalar_tokens.unwrap_or(0.0)) > 0.0)
        {
            let Some(rise) = agy_rise.next(entry_usage, scalar_tokens) else {
                continue;
            };
            tok = extract_tokens(Some(&rise));
            usd = turn_cost(label_src, None, Some(&rise), live_prices, at).map(|r| r.usd);
        } else {
            let parsed_usage = parse_usage_input(entry_usage, scalar_tokens);
            tok = extract_tokens(parsed_usage.as_ref());
            let saved_usd = api_cost
                .and_then(|c| c.usd)
                .filter(|v| v.is_finite() && *v > 0.0);
            let saved_source = api_cost.and_then(|c| c.source.as_deref());
            let entry_cost_usd = entry.cost_usd.filter(|v| v.is_finite() && *v > 0.0);

            if let Some(u) = saved_usd {
                let factor = if saved_source == Some("reported") {
                    CLI_FIGURE_FACTOR
                } else {
                    1.0
                };
                usd = Some(u * factor);
            } else if provider == "claude" {
                if let Some(c) = entry_cost_usd {
                    let delta = if c >= prev_claude_cost {
                        c - prev_claude_cost
                    } else {
                        c
                    };
                    prev_claude_cost = c;
                    usd = Some(delta * CLI_FIGURE_FACTOR);
                } else if parsed_usage.is_some() {
                    usd = turn_cost(label_src, None, parsed_usage.as_ref(), live_prices, at)
                        .map(|r| r.usd);
                }
            } else if provider == "grok" {
                if let Some(c) = entry_cost_usd {
                    usd = Some(c);
                } else if parsed_usage.is_some() {
                    usd = turn_cost(label_src, None, parsed_usage.as_ref(), live_prices, at)
                        .map(|r| r.usd);
                }
            } else if parsed_usage.is_some() {
                usd = turn_cost(label_src, None, parsed_usage.as_ref(), live_prices, at)
                    .map(|r| r.usd);
            }
        }

        let cache = tok.cache_read + tok.cache_write;
        let total = tok.input + tok.output + cache;
        let usd_val = usd.filter(|v| *v > 0.0).unwrap_or(0.0);
        if total == 0.0 && usd_val <= 0.0 {
            continue;
        }

        let price = price_for(label_src, live_prices);
        let cache_savings_usd = compute_cache_savings(price.as_ref(), tok.cache_read);
        let clanker_overhead = extract_turn_overhead(
            entry.clanker_overhead.as_ref(),
            price.as_ref(),
            tok.cache_read,
            tok.cache_write,
        );
        let billing = if api_cost.and_then(|c| c.billing.as_deref()) == Some("apiKey") {
            "apiKey".to_owned()
        } else {
            "subscription".to_owned()
        };

        records.push(TurnUsageRecord {
            chat_id: chat.id.clone(),
            forked_from: chat.forked_from.clone(),
            reply_index,
            run_key: run_key(
                entry.history_run_id.as_deref(),
                entry.run_telemetry.as_ref(),
                &provider,
            ),
            at,
            provider,
            model_id,
            model_label,
            component_id: comp_id.clone(),
            component_label: comp_label.clone(),
            project_id: proj_id.clone(),
            project_label: proj_label.clone(),
            input: tok.input,
            output: tok.output,
            cache_read: tok.cache_read,
            cache_write: tok.cache_write,
            cache,
            total,
            usd: usd_val,
            unpriced: usd_val <= 0.0 && total > 0.0,
            cache_savings_usd,
            billing,
            estimated: tok.estimated,
            clanker_overhead,
        });
    }
    records
}

/// Incremental cached usage-history engine owned by `clankerd`.
/// Memoizes per-file extracted turn records by `(file_path, size, mtime_ms)` and invalidates
/// when the live price table stamp changes.
#[derive(Debug, Default)]
pub struct DaemonUsageCache {
    last_price_stamp: String,
    files: HashMap<PathBuf, (String, Vec<TurnUsageRecord>)>,
}

impl DaemonUsageCache {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn summarize(&mut self, params: &UsageSummarizeParams) -> Value {
        let now_ms = params.now.unwrap_or_else(|| {
            std::time::SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_millis() as i64)
                .unwrap_or(0)
        });
        let price_stamp = format!(
            "{}:{}",
            params.live_at.unwrap_or(0),
            params.live_prices.len()
        );
        if price_stamp != self.last_price_stamp {
            self.files.clear();
            self.last_price_stamp = price_stamp;
        }
        let project_map = build_project_map(&params.projects);
        let mut all_records = Vec::new();

        // Direct in-memory chats passed by caller (e.g. already-verified chats from ChatStore/ChatRecovery).
        for chat in &params.chats {
            all_records.extend(extract_chat_records(
                chat,
                &params.live_prices,
                now_ms,
                &project_map,
            ));
        }

        // Optional session_dir bulk scan with incremental per-file caching.
        if let Some(dir_str) = params.session_dir.as_deref() {
            let dir = Path::new(dir_str);
            if dir.is_absolute() && dir.is_dir() {
                if let Ok(entries) = fs::read_dir(dir) {
                    let mut present = HashSet::new();
                    for entry in entries.flatten() {
                        let path = entry.path();
                        if !is_chat_snapshot_file(&path) {
                            continue;
                        }
                        let Ok(meta) = entry.metadata() else {
                            continue;
                        };
                        if !meta.is_file() {
                            continue;
                        }
                        let mtime_ms = meta
                            .modified()
                            .ok()
                            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                            .map(|d| d.as_millis())
                            .unwrap_or(0);
                        let stamp = format!("{}:{mtime_ms}", meta.len());
                        present.insert(path.clone());
                        if let Some((cached_stamp, recs)) = self.files.get(&path) {
                            if *cached_stamp == stamp {
                                all_records.extend(recs.iter().cloned());
                                continue;
                            }
                        }
                        let Ok(raw) = fs::read(&path) else {
                            continue;
                        };
                        let Ok(parsed) = serde_json::from_slice::<UsageChatFile>(&raw) else {
                            continue;
                        };
                        if parsed.messages.is_none() {
                            continue;
                        }
                        let recs = extract_usage_file_records(
                            &parsed,
                            &params.live_prices,
                            now_ms,
                            &project_map,
                        );
                        all_records.extend(recs.iter().cloned());
                        self.files.insert(path, (stamp, recs));
                    }
                    self.files
                        .retain(|p, _| p.parent() != Some(dir) || present.contains(p));
                }
            }
        }

        summarize_records(
            &all_records,
            &params.range,
            now_ms,
            params.live_at,
            &params.projects,
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn legacy_copy_needs_a_matching_parent() {
        let now = 1_780_000_000_000;
        let chat = json!({"id":"parent","messages":[{"role":"assistant","at":format_iso_utc(now),"tokens":400}]});
        let mut fork = chat.clone();
        fork["id"] = json!("child");
        fork["forkedFrom"] = json!("parent");
        let mut rows = extract_chat_records(&fork, &BTreeMap::new(), now, &HashMap::new());
        let count = |r: &[TurnUsageRecord]| {
            summarize_records(r, "all", now, None, &[])["turnStats"]["count"].clone()
        };
        assert_eq!(count(&rows), 1);
        rows.extend(extract_chat_records(
            &chat,
            &BTreeMap::new(),
            now,
            &HashMap::new(),
        ));
        assert_eq!(count(&rows), 1);
        rows[0].at += 1;
        assert_eq!(count(&rows), 2);
    }

    #[test]
    fn turn_stats_use_range_and_unique_positive_totals_without_prompt_text() {
        let now = 1_780_000_000_000;
        let chat = json!({"id":"chat","messages":[
            {"role":"assistant","at":format_iso_utc(now-10*DAY_MS),"tokens":8000},
            {"role":"assistant","at":format_iso_utc(now),"costUsd":1},
            {"role":"user","text":"private prompt"},
            {"role":"assistant","at":format_iso_utc(now),"historyRunId":"a","usage":{"fresh":10,"output":20,"cachedInput":90}},
            {"role":"assistant","at":format_iso_utc(now),"runTelemetry":{"startedAt":1,"endedAt":2},"tokens":40}
        ]});
        let prices = BTreeMap::new();
        let projects = HashMap::new();
        let mut records = extract_chat_records(&chat, &prices, now, &projects);
        let disk: UsageChatFile = serde_json::from_value(chat).unwrap();
        let extracted = extract_usage_file_records(&disk, &prices, now, &projects);
        assert_eq!(
            summarize_records(&records, "all", now, None, &[]),
            summarize_records(&extracted, "all", now, None, &[])
        );
        records.extend(extracted);
        let s = summarize_records(&records, "7d", now, None, &[]);
        assert_eq!(s["turnStats"]["count"], 2);
        assert_eq!(s["turnStats"]["average"], 80.0);
        assert_eq!(s["turnStats"]["peak"]["total"], 120.0);
        assert_eq!(s["turnStats"]["peak"]["replyIndex"], 3);
        assert_eq!(s["totals"]["total"], 160.0);
        assert!(!s.to_string().contains("private prompt"));
        assert_eq!(
            summarize_records(&records, "all", now, None, &[])["turnStats"]["peak"]["total"],
            8000.0
        );
        assert_eq!(
            summarize_records(&[], "all", now, None, &[])["turnStats"],
            json!({"count":0,"average":null,"peak":null})
        );
    }

    #[test]
    fn summarize_matches_js_structure_and_totals() {
        let now = parse_iso_timestamp_ms("2026-12-10T12:00:00.000Z").unwrap();
        let chat = json!({
            "id": "chat-1",
            "agent": "claude",
            "projectId": "p1",
            "workContext": "backend",
            "updatedAt": "2026-12-10T10:00:00.000Z",
            "messages": [
                {
                    "role": "assistant",
                    "agent": "claude",
                    "model": "claude-opus-5-5-high",
                    "at": "2026-12-10T10:00:00.000Z",
                    "usage": { "fresh": 100000, "cachedInput": 900000, "cacheWrite": 50000, "output": 20000 }
                }
            ]
        });
        let mut cache = DaemonUsageCache::new();
        let summary = cache.summarize(&UsageSummarizeParams {
            session_dir: None,
            chats: vec![chat],
            projects: vec![ProjectRef {
                id: "p1".into(),
                name: Some("Clanker".into()),
                root: None,
            }],
            live_prices: BTreeMap::new(),
            live_at: None,
            range: "7d".into(),
            now: Some(now),
        });
        assert_eq!(summary["range"], "7d");
        assert_eq!(summary["bucketUnit"], "day");
        assert_eq!(summary["totals"]["turns"], 1);
        assert_eq!(summary["totals"]["chats"], 1);
        assert_eq!(summary["totals"]["total"], 1070000.0);
        let usd = summary["totals"]["usd"].as_f64().unwrap();
        assert!((usd - 1.23).abs() < 1e-9, "expected 1.23, got {usd}");
        assert_eq!(summary["byProject"][0]["label"], "Clanker");
        assert_eq!(summary["byComponent"][0]["label"], "Backend");
        assert_eq!(summary["series"].as_array().unwrap().len(), 7);
    }

    #[test]
    fn non_ascii_model_ids_do_not_panic_or_corrupt_utf8() {
        // Matches JS `/\b([a-z])/g` (ASCII word boundaries) without panicking or corrupting UTF-8.
        assert_eq!(
            nice_model_label("claude-modèle-4-5", "claude"),
            "Claude ModèLe 4.5"
        );
        assert_eq!(nice_model_label("über-4-5", "custom"), "üBer 4.5");
        assert_eq!(nice_model_label("🤖-model", "custom"), "🤖 Model");
        assert_eq!(normalize_model("claude-modèle-4.5"), "claude-modèle-4-5");
    }

    #[test]
    fn aggregates_exact_clanker_overhead_with_cache_aware_pricing() {
        let now = 1_760_000_000_000i64;
        let chat = json!({
            "id": "ov-chat",
            "agent": "claude",
            "modelId": "claude-sonnet-4-6",
            "projectId": "p1",
            "messages": [
                {
                    "role": "assistant",
                    "agent": "claude",
                    "model": "claude-sonnet-4-6",
                    "at": format_iso_utc(now - 60_000),
                    "usage": { "fresh": 2000, "cachedInput": 0, "cacheWrite": 0, "output": 500 },
                    "clankerOverhead": {
                        "v": 1,
                        "pure": false,
                        "fresh": true,
                        "mcpAttached": true,
                        "textTokens": 900,
                        "mcpTokens": 2600,
                        "totalTokens": 3500,
                        "textChars": 3400,
                        "mcpChars": 10000,
                        "bySource": {
                            "systemPrompt": 65,
                            "generativeUi": 700,
                            "settingsHint": 50,
                            "previewHint": 85,
                            "reactions": 0,
                            "mcpCore": 2400,
                            "mcpReact": 200
                        }
                    }
                },
                {
                    "role": "assistant",
                    "agent": "claude",
                    "model": "claude-sonnet-4-6",
                    "at": format_iso_utc(now - 30_000),
                    "usage": { "fresh": 1000, "cachedInput": 20000, "cacheWrite": 0, "output": 500 },
                    "clankerOverhead": {
                        "v": 1,
                        "pure": false,
                        "fresh": false,
                        "mcpAttached": true,
                        "textTokens": 300,
                        "mcpTokens": 2600,
                        "totalTokens": 2900,
                        "textChars": 1100,
                        "mcpChars": 10000,
                        "bySource": {
                            "systemPrompt": 65,
                            "generativeUi": 100,
                            "settingsHint": 50,
                            "previewHint": 85,
                            "reactions": 0,
                            "mcpCore": 2400,
                            "mcpReact": 200
                        }
                    }
                },
                {
                    "role": "assistant",
                    "agent": "claude",
                    "model": "claude-sonnet-4-6",
                    "at": format_iso_utc(now - 10_000),
                    "usage": { "fresh": 500, "cachedInput": 5000, "cacheWrite": 0, "output": 200 }
                }
            ]
        });

        let mut cache = DaemonUsageCache::new();
        let summary = cache.summarize(&UsageSummarizeParams {
            session_dir: None,
            chats: vec![chat],
            projects: vec![],
            live_prices: BTreeMap::new(),
            live_at: None,
            range: "7d".into(),
            now: Some(now),
        });
        let ov = &summary["clankerOverhead"];
        assert_eq!(ov["trackedTurns"], 2);
        assert_eq!(ov["untrackedTurns"], 1);
        assert_eq!(ov["textTokens"], 1200.0);
        assert_eq!(ov["mcpTokens"], 5200.0);
        assert_eq!(ov["cachedMcpTokens"], 2600.0);
        assert_eq!(ov["totalTokens"], 6400.0);
        assert_eq!(ov["bySource"][0]["id"], "mcpCore");
        assert_eq!(ov["bySource"][0]["tokens"], 4800.0);
        assert!(ov["usd"].as_f64().unwrap() > 0.0);
        assert!(
            ov["mcpUsd"].as_f64().unwrap() < (5200.0 * 3.0 / 1_000_000.0),
            "resumed MCP tokens priced at cached rate"
        );
    }
}
