//! Adaptive scaffolding policy evaluator & sunset audit engine.
//!
//! Evaluates declarative scaffolding rules against a turn's domain, capability band (`T1`/`T2`/`T3`),
//! triggers, hard token budget (`230` fresh / `140` resumed), and deterministic holdout arm,
//! and audits anonymized telemetry events into actionable lifecycle verdicts:
//! `"PRUNE" | "LOWER_MAX_BAND" | "REWRITE" | "EXPIRED_UNMEASURED" | "KEEP"`.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const FRESH_SESSION_MAX_TOKENS: usize = 230;
pub const RESUMED_SESSION_MAX_TOKENS: usize = 140;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
pub enum CapabilityBand {
    T1,
    T2,
    T3,
}

impl CapabilityBand {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::T1 => "T1",
            Self::T2 => "T2",
            Self::T3 => "T3",
        }
    }
}

fn default_fallback() -> String {
    "skip".to_string()
}

fn default_true() -> bool {
    true
}

fn default_review_months() -> u32 {
    6
}

fn default_sunset_rate() -> f64 {
    0.80
}

fn default_min_samples() -> usize {
    20
}

fn default_holdout_rate() -> f64 {
    0.15
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ScaffoldingRule {
    pub id: String,
    #[serde(default)]
    pub tier: String,
    #[serde(default)]
    pub domains: Vec<String>,
    #[serde(alias = "minBand")]
    pub min_band: CapabilityBand,
    #[serde(alias = "maxBand")]
    pub max_band: CapabilityBand,
    #[serde(default)]
    pub trigger: String,
    #[serde(alias = "tokenCost", default)]
    pub token_cost: usize,
    #[serde(default)]
    pub text: String,
    #[serde(alias = "fallbackAboveMax", default = "default_fallback")]
    pub fallback_above_max: String,
    #[serde(
        alias = "pointerText",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    pub pointer_text: Option<String>,
    #[serde(
        alias = "pointerTokenCost",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    pub pointer_token_cost: Option<usize>,
    #[serde(alias = "introducedIn", default)]
    pub introduced_in: String,
    #[serde(alias = "reviewAfterMonths", default = "default_review_months")]
    pub review_after_months: u32,
    #[serde(alias = "sunsetNaturalAdoptionRate", default = "default_sunset_rate")]
    pub sunset_natural_adoption_rate: f64,
    #[serde(alias = "minSampleTurns", default = "default_min_samples")]
    pub min_sample_turns: usize,
    #[serde(alias = "holdoutRate", default = "default_holdout_rate")]
    pub holdout_rate: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TelemetryEvent {
    #[serde(default)]
    pub at: String,
    #[serde(alias = "modelFamily")]
    pub model_family: String,
    pub band: CapabilityBand,
    #[serde(alias = "ruleId")]
    pub rule_id: String,
    pub arm: String,
    #[serde(default)]
    pub adopted: bool,
    #[serde(alias = "schemaValid", default = "default_true")]
    pub schema_valid: bool,
    #[serde(alias = "userInteracted", default)]
    pub user_interacted: bool,
    #[serde(alias = "userCollapsed", default)]
    pub user_collapsed: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct EvaluationContext {
    pub domain: String,
    pub band: CapabilityBand,
    #[serde(alias = "freshSession", default)]
    pub fresh_session: bool,
    #[serde(default)]
    pub triggers: Vec<String>,
    #[serde(alias = "sessionId")]
    pub session_id: String,
    #[serde(alias = "turnIndex", default)]
    pub turn_index: u64,
    #[serde(alias = "maxTokens", default, skip_serializing_if = "Option::is_none")]
    pub max_tokens: Option<usize>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct EvaluatedRule {
    pub rule_id: String,
    pub tier: String,
    pub arm: String,
    pub mode: String,
    pub included: bool,
    pub token_cost: usize,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AuditRow {
    pub rule_id: String,
    pub model_family: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub band: Option<CapabilityBand>,
    pub hinted_rate: f64,
    pub holdout_rate: f64,
    pub lift: f64,
    pub sample_hinted: usize,
    pub sample_holdout: usize,
    pub schema_valid_rate: f64,
    pub interaction_rate: f64,
    pub collapse_rate: f64,
    pub verdict: String,
    pub reason: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AuditReport {
    pub now_ym: String,
    pub total_rules: usize,
    pub total_events: usize,
    pub rows: Vec<AuditRow>,
}

/// Deterministic `[0.0, 1.0)` bucket derived from `(session_id, turn_index, rule_id)`
/// using FNV-1a 64-bit + SplitMix64 avalanche. Matches the TypeScript implementation bit-for-bit.
pub fn stable_holdout_bucket(session_id: &str, turn_index: u64, rule_id: &str) -> f64 {
    const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
    const FNV_PRIME: u64 = 0x0000_0100_0000_01b3;

    let turn_str = turn_index.to_string();
    let mut hash = FNV_OFFSET;
    for byte in session_id
        .as_bytes()
        .iter()
        .chain(std::iter::once(&0u8))
        .chain(turn_str.as_bytes().iter())
        .chain(std::iter::once(&0u8))
        .chain(rule_id.as_bytes().iter())
    {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(FNV_PRIME);
    }
    hash ^= hash >> 30;
    hash = hash.wrapping_mul(0xbf58_476d_1ce4_e5b9);
    hash ^= hash >> 27;
    hash = hash.wrapping_mul(0x94d0_49bb_1331_11eb);
    hash ^= hash >> 31;

    (hash % 10_000) as f64 / 10_000.0
}

/// Deterministically selects `"holdout"` or `"hinted"` for `(session_id, turn_index, rule_id)`.
pub fn select_arm(
    session_id: &str,
    turn_index: u64,
    rule_id: &str,
    holdout_rate: f64,
) -> &'static str {
    let rate = holdout_rate.clamp(0.0, 1.0);
    if rate <= 0.0 {
        return "hinted";
    }
    if rate >= 1.0 {
        return "holdout";
    }
    if stable_holdout_bucket(session_id, turn_index, rule_id) < rate {
        "holdout"
    } else {
        "hinted"
    }
}

fn domain_matches(rule: &ScaffoldingRule, domain: &str) -> bool {
    if rule.domains.is_empty() {
        return true;
    }
    rule.domains
        .iter()
        .any(|d| d == "*" || d.eq_ignore_ascii_case("all") || d.eq_ignore_ascii_case(domain))
}

fn trigger_matches(rule: &ScaffoldingRule, ctx: &EvaluationContext) -> bool {
    let trig = rule.trigger.trim();
    if trig.is_empty() || trig.eq_ignore_ascii_case("always") {
        return true;
    }
    if trig.eq_ignore_ascii_case("fresh_session") && ctx.fresh_session {
        return true;
    }
    ctx.triggers.iter().any(|t| t.eq_ignore_ascii_case(trig))
}

/// Evaluates rules against domain, capability band, trigger, hard token budget, and holdout arm.
pub fn evaluate_rules(rules: &[ScaffoldingRule], ctx: &EvaluationContext) -> Vec<EvaluatedRule> {
    let budget = ctx.max_tokens.unwrap_or(if ctx.fresh_session {
        FRESH_SESSION_MAX_TOKENS
    } else {
        RESUMED_SESSION_MAX_TOKENS
    });

    let mut used_tokens: usize = 0;
    let mut out = Vec::new();

    for rule in rules {
        if !domain_matches(rule, &ctx.domain) || !trigger_matches(rule, ctx) {
            continue;
        }
        if ctx.band < rule.min_band {
            continue;
        }

        let (mode, effective_cost, effective_text) = if ctx.band > rule.max_band {
            if rule.fallback_above_max.eq_ignore_ascii_case("pointer_only") {
                let ptr_text = rule
                    .pointer_text
                    .clone()
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or_else(|| format!("[pointer: {}]", rule.id));
                let ptr_cost = rule
                    .pointer_token_cost
                    .unwrap_or_else(|| (rule.token_cost / 4).clamp(6, 20));
                ("pointer_only", ptr_cost, ptr_text)
            } else {
                continue;
            }
        } else {
            ("full", rule.token_cost, rule.text.clone())
        };

        if used_tokens.saturating_add(effective_cost) > budget {
            continue;
        }

        let arm = select_arm(&ctx.session_id, ctx.turn_index, &rule.id, rule.holdout_rate);
        if arm == "holdout" {
            out.push(EvaluatedRule {
                rule_id: rule.id.clone(),
                tier: rule.tier.clone(),
                arm: "holdout".to_string(),
                mode: "holdout_suppressed".to_string(),
                included: false,
                token_cost: 0,
                text: String::new(),
            });
        } else {
            used_tokens += effective_cost;
            out.push(EvaluatedRule {
                rule_id: rule.id.clone(),
                tier: rule.tier.clone(),
                arm: "hinted".to_string(),
                mode: mode.to_string(),
                included: true,
                token_cost: effective_cost,
                text: effective_text,
            });
        }
    }

    out
}

fn parse_ym(raw: &str) -> Option<(i32, i32)> {
    let trimmed = raw.trim();
    if trimmed.len() < 7 {
        return None;
    }
    let bytes = trimmed.as_bytes();
    if bytes[4] != b'-' {
        return None;
    }
    let year: i32 = trimmed[0..4].parse().ok()?;
    let month: i32 = trimmed[5..7].parse().ok()?;
    if !(1..=12).contains(&month) {
        return None;
    }
    Some((year, month))
}

/// Computes `to_ym - from_ym` in whole months (`"YYYY-MM"`).
pub fn months_between(from_ym: &str, to_ym: &str) -> Option<i32> {
    let (fy, fm) = parse_ym(from_ym)?;
    let (ty, tm) = parse_ym(to_ym)?;
    Some((ty - fy) * 12 + (tm - fm))
}

/// Returns the current UTC `"YYYY-MM"` without external date crates.
pub fn current_utc_ym() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    let days = secs.div_euclid(86_400);
    // Howard Hinnant's civil_from_days algorithm.
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let mut y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    if m <= 2 {
        y += 1;
    }
    format!("{y:04}-{m:02}")
}

#[derive(Default, Clone)]
struct BucketStats {
    hinted_total: usize,
    hinted_adopted: usize,
    holdout_total: usize,
    holdout_adopted: usize,
    schema_valid_count: usize,
    interacted_count: usize,
    collapsed_count: usize,
    band: Option<CapabilityBand>,
}

impl BucketStats {
    fn record(&mut self, ev: &TelemetryEvent) {
        self.band = Some(ev.band);
        let valid_adoption = ev.adopted && ev.schema_valid;
        if ev.arm.eq_ignore_ascii_case("holdout") {
            self.holdout_total += 1;
            if valid_adoption {
                self.holdout_adopted += 1;
            }
        } else {
            self.hinted_total += 1;
            if valid_adoption {
                self.hinted_adopted += 1;
            }
        }
        if ev.schema_valid {
            self.schema_valid_count += 1;
        }
        if ev.user_interacted {
            self.interacted_count += 1;
        }
        if ev.user_collapsed {
            self.collapsed_count += 1;
        }
    }

    fn total(&self) -> usize {
        self.hinted_total + self.holdout_total
    }

    fn hinted_rate(&self) -> f64 {
        if self.hinted_total == 0 {
            0.0
        } else {
            self.hinted_adopted as f64 / self.hinted_total as f64
        }
    }

    fn holdout_rate(&self) -> f64 {
        if self.holdout_total == 0 {
            0.0
        } else {
            self.holdout_adopted as f64 / self.holdout_total as f64
        }
    }

    fn lift(&self) -> f64 {
        self.hinted_rate() - self.holdout_rate()
    }
}

fn round4(v: f64) -> f64 {
    (v * 10_000.0).round() / 10_000.0
}

fn min_thresholds(rule: &ScaffoldingRule) -> (usize, usize) {
    let min_samples = rule.min_sample_turns.max(1);
    let min_holdout = ((min_samples as f64 * rule.holdout_rate.clamp(0.05, 0.5)).round() as usize)
        .max(2)
        .min(min_samples);
    let min_hinted = (min_samples / 2).max(2).min(min_samples);
    (min_hinted, min_holdout)
}

/// Audits scaffolding rules against anonymized telemetry events and produces per-`(rule_id, model_family)` verdicts.
pub fn audit_scaffolding(
    rules: &[ScaffoldingRule],
    events: &[TelemetryEvent],
    now_ym: &str,
) -> AuditReport {
    let mut rule_map: BTreeMap<&str, &ScaffoldingRule> = BTreeMap::new();
    for rule in rules {
        rule_map.insert(rule.id.as_str(), rule);
    }

    // Group events by (rule_id, model_family) and by (rule_id, band).
    let mut by_rule_model: BTreeMap<(String, String), BucketStats> = BTreeMap::new();
    let mut by_rule_band: BTreeMap<(String, CapabilityBand), BucketStats> = BTreeMap::new();
    let mut total_by_rule: BTreeMap<String, usize> = BTreeMap::new();

    for ev in events {
        *total_by_rule.entry(ev.rule_id.clone()).or_insert(0) += 1;
        by_rule_model
            .entry((ev.rule_id.clone(), ev.model_family.clone()))
            .or_default()
            .record(ev);
        by_rule_band
            .entry((ev.rule_id.clone(), ev.band))
            .or_default()
            .record(ev);
    }

    let mut rows = Vec::new();
    let mut covered_rules: BTreeSet<String> = BTreeSet::new();

    // First evaluate all rules declared in the registry (preserving deterministic rule order).
    let mut all_rule_ids: Vec<String> = rules.iter().map(|r| r.id.clone()).collect();
    for (rule_id, _) in by_rule_model.keys() {
        if !rule_map.contains_key(rule_id.as_str()) && !all_rule_ids.contains(rule_id) {
            all_rule_ids.push(rule_id.clone());
        }
    }

    for rule_id in all_rule_ids {
        if !covered_rules.insert(rule_id.clone()) {
            continue;
        }
        let rule_opt = rule_map.get(rule_id.as_str()).copied();
        let total_events_for_rule = total_by_rule.get(&rule_id).copied().unwrap_or(0);

        let age_months = rule_opt
            .and_then(|r| months_between(&r.introduced_in, now_ym))
            .unwrap_or(0);
        let review_after = rule_opt.map(|r| r.review_after_months as i32).unwrap_or(6);
        let expired_unmeasured = age_months >= review_after && total_events_for_rule < 5;

        let model_entries: Vec<(&String, &BucketStats)> = by_rule_model
            .iter()
            .filter(|((rid, _), _)| rid == &rule_id)
            .map(|((_, model), stats)| (model, stats))
            .collect();

        if model_entries.is_empty() {
            let (verdict, reason) = if expired_unmeasured {
                (
                    "EXPIRED_UNMEASURED",
                    format!(
                        "age {age_months}m >= review window {review_after}m with {total_events_for_rule} events (< 5)"
                    ),
                )
            } else {
                ("KEEP", "awaiting telemetry samples".to_string())
            };
            rows.push(AuditRow {
                rule_id: rule_id.clone(),
                model_family: "all".to_string(),
                band: None,
                hinted_rate: 0.0,
                holdout_rate: 0.0,
                lift: 0.0,
                sample_hinted: 0,
                sample_holdout: 0,
                schema_valid_rate: 0.0,
                interaction_rate: 0.0,
                collapse_rate: 0.0,
                verdict: verdict.to_string(),
                reason,
            });
            continue;
        }

        // Compute rule-level cross-band and cross-model signals.
        let (min_hinted, min_holdout, min_samples, sunset_rate) = match rule_opt {
            Some(r) => {
                let (mh, mho) = min_thresholds(r);
                (
                    mh,
                    mho,
                    r.min_sample_turns.max(1),
                    r.sunset_natural_adoption_rate,
                )
            }
            None => (10, 3, 20, 0.80),
        };

        let t3_stats = by_rule_band.get(&(rule_id.clone(), CapabilityBand::T3));
        let t1_stats = by_rule_band.get(&(rule_id.clone(), CapabilityBand::T1));

        let lower_max_band = match (t3_stats, t1_stats) {
            (Some(t3), Some(t1)) => {
                let t3_enough = t3.total() >= min_samples
                    && t3.hinted_total >= min_hinted
                    && t3.holdout_total >= min_holdout;
                let t1_enough = t1.total() >= min_samples
                    && t1.hinted_total >= min_hinted
                    && t1.holdout_total >= min_holdout;
                t3_enough && t1_enough && t3.lift() < 0.05 && t1.lift() >= 0.20
            }
            _ => false,
        };

        let sampled_models: Vec<&BucketStats> = model_entries
            .iter()
            .map(|(_, s)| *s)
            .filter(|s| {
                s.total() >= min_samples
                    && s.hinted_total >= min_hinted
                    && s.holdout_total >= min_holdout
            })
            .collect();

        let all_tested_low_lift =
            !sampled_models.is_empty() && sampled_models.iter().all(|s| s.lift() < 0.05);

        for (model_family, stats) in model_entries {
            let total = stats.total();
            let hinted_rate = stats.hinted_rate();
            let holdout_rate = stats.holdout_rate();
            let lift = stats.lift();
            let has_enough_both = total >= min_samples
                && stats.hinted_total >= min_hinted
                && stats.holdout_total >= min_holdout;
            let has_enough_hinted = total >= min_samples && stats.hinted_total >= min_hinted;

            let (verdict, reason) = if expired_unmeasured {
                (
                    "EXPIRED_UNMEASURED",
                    format!(
                        "age {age_months}m >= review window {review_after}m with {total_events_for_rule} total events (< 5)"
                    ),
                )
            } else if lower_max_band && stats.band == Some(CapabilityBand::T3) {
                (
                    "LOWER_MAX_BAND",
                    format!(
                        "T3 lift {:.1}% (< 5%) while T1 lift {:.1}% (>= 20%)",
                        lift * 100.0,
                        t1_stats.map(|s| s.lift() * 100.0).unwrap_or(0.0)
                    ),
                )
            } else if has_enough_both && holdout_rate >= sunset_rate && !lower_max_band {
                (
                    "PRUNE",
                    format!(
                        "natural holdout adoption {:.1}% >= sunset threshold {:.1}%",
                        holdout_rate * 100.0,
                        sunset_rate * 100.0
                    ),
                )
            } else if has_enough_hinted && hinted_rate < 0.45 {
                (
                    "REWRITE",
                    format!(
                        "hinted adoption {:.1}% (< 45%) across {} hinted turns",
                        hinted_rate * 100.0,
                        stats.hinted_total
                    ),
                )
            } else if has_enough_both && all_tested_low_lift {
                (
                    "PRUNE",
                    format!(
                        "lift {:.1}% (< 5%) across all sufficiently sampled models",
                        lift * 100.0
                    ),
                )
            } else if has_enough_both {
                (
                    "KEEP",
                    format!(
                        "positive lift {:+.1}% (hinted {:.1}% vs holdout {:.1}%)",
                        lift * 100.0,
                        hinted_rate * 100.0,
                        holdout_rate * 100.0
                    ),
                )
            } else {
                (
                    "KEEP",
                    format!("collecting samples ({total}/{min_samples} turns)"),
                )
            };

            let denom = total.max(1) as f64;
            rows.push(AuditRow {
                rule_id: rule_id.clone(),
                model_family: model_family.clone(),
                band: stats.band,
                hinted_rate: round4(hinted_rate),
                holdout_rate: round4(holdout_rate),
                lift: round4(lift),
                sample_hinted: stats.hinted_total,
                sample_holdout: stats.holdout_total,
                schema_valid_rate: round4(stats.schema_valid_count as f64 / denom),
                interaction_rate: round4(stats.interacted_count as f64 / denom),
                collapse_rate: round4(stats.collapsed_count as f64 / denom),
                verdict: verdict.to_string(),
                reason,
            });
        }
    }

    AuditReport {
        now_ym: now_ym.to_string(),
        total_rules: rules.len(),
        total_events: events.len(),
        rows,
    }
}

/// Normalizes a JSON value (array of rules or `{ "rules": [...] }`, supporting both flat fields
/// and nested `sunsetWhen: { naturalAdoptionRate, minSampleTurns }`) into `Vec<ScaffoldingRule>`.
pub fn parse_rules_value(value: &Value) -> Result<Vec<ScaffoldingRule>, String> {
    let arr = if let Some(list) = value.as_array() {
        list
    } else if let Some(list) = value.get("rules").and_then(Value::as_array) {
        list
    } else {
        return Err(
            "expected a JSON array of scaffolding rules or { \"rules\": [...] }".to_string(),
        );
    };

    let mut rules = Vec::with_capacity(arr.len());
    for (idx, raw) in arr.iter().enumerate() {
        let mut normalized = raw.clone();
        if let Some(obj) = normalized.as_object_mut() {
            let sunset_obj = obj
                .get("sunsetWhen")
                .or_else(|| obj.get("sunset_when"))
                .and_then(Value::as_object)
                .cloned();
            if let Some(sunset) = sunset_obj {
                if !obj.contains_key("sunset_natural_adoption_rate")
                    && !obj.contains_key("sunsetNaturalAdoptionRate")
                {
                    if let Some(v) = sunset
                        .get("naturalAdoptionRate")
                        .or_else(|| sunset.get("natural_adoption_rate"))
                    {
                        obj.insert("sunset_natural_adoption_rate".to_string(), v.clone());
                    }
                }
                if !obj.contains_key("min_sample_turns") && !obj.contains_key("minSampleTurns") {
                    if let Some(v) = sunset
                        .get("minSampleTurns")
                        .or_else(|| sunset.get("min_sample_turns"))
                    {
                        obj.insert("min_sample_turns".to_string(), v.clone());
                    }
                }
            }
        }
        let rule: ScaffoldingRule = serde_json::from_value(normalized)
            .map_err(|err| format!("invalid rule at index {idx}: {err}"))?;
        rules.push(rule);
    }
    Ok(rules)
}

pub fn load_rules_file(path: &Path) -> Result<Vec<ScaffoldingRule>, String> {
    let raw = fs::read_to_string(path)
        .map_err(|err| format!("failed to read rules file {}: {err}", path.display()))?;
    let val: Value = serde_json::from_str(&raw)
        .map_err(|err| format!("invalid rules JSON {}: {err}", path.display()))?;
    parse_rules_value(&val)
}

pub fn parse_events_jsonl(raw: &str) -> Vec<TelemetryEvent> {
    let mut out = Vec::new();
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Ok(ev) = serde_json::from_str::<TelemetryEvent>(trimmed) {
            out.push(ev);
        }
    }
    out
}

pub fn load_events_file(path: &Path) -> Result<Vec<TelemetryEvent>, String> {
    if !path.exists() {
        return Ok(Vec::new());
    }
    let raw = fs::read_to_string(path)
        .map_err(|err| format!("failed to read events file {}: {err}", path.display()))?;
    Ok(parse_events_jsonl(&raw))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_rule(id: &str) -> ScaffoldingRule {
        ScaffoldingRule {
            id: id.to_string(),
            tier: "inline".to_string(),
            domains: vec!["*".to_string()],
            min_band: CapabilityBand::T1,
            max_band: CapabilityBand::T3,
            trigger: "always".to_string(),
            token_cost: 60,
            text: format!("Rule text for {id}"),
            fallback_above_max: "pointer_only".to_string(),
            pointer_text: Some(format!("Pointer for {id}")),
            pointer_token_cost: Some(15),
            introduced_in: "2026-01".to_string(),
            review_after_months: 6,
            sunset_natural_adoption_rate: 0.80,
            min_sample_turns: 20,
            holdout_rate: 0.15,
        }
    }

    fn make_events(
        rule_id: &str,
        model: &str,
        band: CapabilityBand,
        hinted_adopted: usize,
        hinted_missed: usize,
        holdout_adopted: usize,
        holdout_missed: usize,
    ) -> Vec<TelemetryEvent> {
        let mut out = Vec::new();
        for _ in 0..hinted_adopted {
            out.push(TelemetryEvent {
                at: "2026-06-01T00:00:00Z".to_string(),
                model_family: model.to_string(),
                band,
                rule_id: rule_id.to_string(),
                arm: "hinted".to_string(),
                adopted: true,
                schema_valid: true,
                user_interacted: true,
                user_collapsed: false,
            });
        }
        for _ in 0..hinted_missed {
            out.push(TelemetryEvent {
                at: "2026-06-01T00:00:00Z".to_string(),
                model_family: model.to_string(),
                band,
                rule_id: rule_id.to_string(),
                arm: "hinted".to_string(),
                adopted: false,
                schema_valid: true,
                user_interacted: false,
                user_collapsed: false,
            });
        }
        for _ in 0..holdout_adopted {
            out.push(TelemetryEvent {
                at: "2026-06-01T00:00:00Z".to_string(),
                model_family: model.to_string(),
                band,
                rule_id: rule_id.to_string(),
                arm: "holdout".to_string(),
                adopted: true,
                schema_valid: true,
                user_interacted: true,
                user_collapsed: false,
            });
        }
        for _ in 0..holdout_missed {
            out.push(TelemetryEvent {
                at: "2026-06-01T00:00:00Z".to_string(),
                model_family: model.to_string(),
                band,
                rule_id: rule_id.to_string(),
                arm: "holdout".to_string(),
                adopted: false,
                schema_valid: true,
                user_interacted: false,
                user_collapsed: false,
            });
        }
        out
    }

    #[test]
    fn deterministic_holdout_is_stable_and_well_distributed() {
        let a = select_arm("sess-alpha", 42, "ui-block-inline-schema", 0.15);
        let b = select_arm("sess-alpha", 42, "ui-block-inline-schema", 0.15);
        assert_eq!(a, b);

        let mut holdouts = 0usize;
        for turn in 0..1000u64 {
            if select_arm("sess-dist", turn, "ui-block-inline-schema", 0.15) == "holdout" {
                holdouts += 1;
            }
        }
        assert!(
            (110..=190).contains(&holdouts),
            "expected ~150 holdouts out of 1000, got {holdouts}"
        );
    }

    #[test]
    fn evaluate_rules_enforces_band_fallback_triggers_and_budgets() {
        let mut r1 = sample_rule("r-inline");
        r1.max_band = CapabilityBand::T2;
        r1.token_cost = 95;
        r1.holdout_rate = 0.0;

        let mut r2 = sample_rule("r-skip-t3");
        r2.max_band = CapabilityBand::T2;
        r2.fallback_above_max = "skip".to_string();
        r2.token_cost = 50;
        r2.holdout_rate = 0.0;

        let mut r3 = sample_rule("r-fresh");
        r3.trigger = "fresh_session".to_string();
        r3.token_cost = 80;
        r3.holdout_rate = 0.0;

        let mut r4 = sample_rule("r-overflow");
        r4.token_cost = 100;
        r4.holdout_rate = 0.0;

        let rules = vec![r1, r2, r3, r4];

        // T3 fresh session: r-inline degrades to pointer_only (15), r-skip-t3 skipped,
        // r-fresh included (80), r-overflow included (100) -> 195 <= 230.
        let ctx_t3 = EvaluationContext {
            domain: "software".to_string(),
            band: CapabilityBand::T3,
            fresh_session: true,
            triggers: vec![],
            session_id: "s1".to_string(),
            turn_index: 0,
            max_tokens: None,
        };
        let eval_t3 = evaluate_rules(&rules, &ctx_t3);
        assert_eq!(eval_t3.len(), 3);
        assert_eq!(eval_t3[0].rule_id, "r-inline");
        assert_eq!(eval_t3[0].mode, "pointer_only");
        assert_eq!(eval_t3[0].token_cost, 15);
        assert_eq!(eval_t3.iter().map(|r| r.token_cost).sum::<usize>(), 195);

        // T1 resumed session (budget 140): r-inline (95) fits, r-skip-t3 (50) exceeds 140 -> skipped,
        // r-fresh doesn't match resumed, r-overflow (100) exceeds 140 -> skipped.
        let ctx_t1_resumed = EvaluationContext {
            domain: "software".to_string(),
            band: CapabilityBand::T1,
            fresh_session: false,
            triggers: vec![],
            session_id: "s1".to_string(),
            turn_index: 1,
            max_tokens: None,
        };
        let eval_t1 = evaluate_rules(&rules, &ctx_t1_resumed);
        assert_eq!(eval_t1.len(), 1);
        assert_eq!(eval_t1[0].rule_id, "r-inline");
        assert_eq!(eval_t1[0].token_cost, 95);
    }

    #[test]
    fn audit_verdict_prune_by_natural_adoption_and_low_lift() {
        let r_nat = sample_rule("rule-natural");
        let r_low = sample_rule("rule-low-lift");
        let mut events = make_events(
            "rule-natural",
            "gpt-6.2-astra",
            CapabilityBand::T3,
            18,
            2,
            9,
            1,
        );
        events.extend(make_events(
            "rule-low-lift",
            "gpt-6.2-sol",
            CapabilityBand::T2,
            12,
            8,
            6,
            4,
        )); // 60% vs 60% -> lift 0%

        let report = audit_scaffolding(&[r_nat, r_low], &events, "2026-06");
        let row_nat = report
            .rows
            .iter()
            .find(|r| r.rule_id == "rule-natural")
            .unwrap();
        assert_eq!(row_nat.verdict, "PRUNE");
        assert!(row_nat.holdout_rate >= 0.80);

        let row_low = report
            .rows
            .iter()
            .find(|r| r.rule_id == "rule-low-lift")
            .unwrap();
        assert_eq!(row_low.verdict, "PRUNE");
        assert!(row_low.lift < 0.05);
    }

    #[test]
    fn audit_verdict_lower_max_band() {
        let rule = sample_rule("rule-band");
        let mut events = make_events(
            "rule-band",
            "gpt-6.2-astra",
            CapabilityBand::T3,
            16,
            4,
            8,
            2,
        ); // 80% vs 80%, lift 0%
        events.extend(make_events(
            "rule-band",
            "gpt-6-luna",
            CapabilityBand::T1,
            16,
            4,
            4,
            6,
        )); // 80% vs 40%, lift +40%

        let report = audit_scaffolding(&[rule], &events, "2026-06");
        let t3 = report
            .rows
            .iter()
            .find(|r| r.model_family == "gpt-6.2-astra")
            .unwrap();
        let t1 = report
            .rows
            .iter()
            .find(|r| r.model_family == "gpt-6-luna")
            .unwrap();
        assert_eq!(t3.verdict, "LOWER_MAX_BAND");
        assert_eq!(t1.verdict, "KEEP");
    }

    #[test]
    fn audit_verdict_rewrite() {
        let rule = sample_rule("rule-rewrite");
        let events = make_events(
            "rule-rewrite",
            "gpt-6-luna",
            CapabilityBand::T1,
            6,
            14,
            1,
            4,
        ); // 30% hinted

        let report = audit_scaffolding(&[rule], &events, "2026-06");
        assert_eq!(report.rows[0].verdict, "REWRITE");
        assert!(report.rows[0].hinted_rate < 0.45);
    }

    #[test]
    fn audit_verdict_expired_unmeasured() {
        let mut rule = sample_rule("rule-stale");
        rule.introduced_in = "2026-01".to_string();
        rule.review_after_months = 6;
        let events = make_events("rule-stale", "gpt-6-luna", CapabilityBand::T1, 2, 0, 1, 0); // 3 events < 5

        let report = audit_scaffolding(&[rule], &events, "2026-07");
        assert_eq!(report.rows[0].verdict, "EXPIRED_UNMEASURED");

        // Zero events also yields EXPIRED_UNMEASURED.
        let mut rule_zero = sample_rule("rule-zero");
        rule_zero.introduced_in = "2026-01".to_string();
        rule_zero.review_after_months = 6;
        let report_zero = audit_scaffolding(&[rule_zero], &[], "2026-08");
        assert_eq!(report_zero.rows[0].verdict, "EXPIRED_UNMEASURED");
    }

    #[test]
    fn audit_verdict_keep() {
        let rule = sample_rule("rule-keep");
        let events = make_events("rule-keep", "gpt-6-luna", CapabilityBand::T1, 16, 4, 3, 7); // 80% vs 30%, lift +50%

        let report = audit_scaffolding(&[rule], &events, "2026-06");
        assert_eq!(report.rows[0].verdict, "KEEP");
        assert!(report.rows[0].lift >= 0.45);
    }

    #[test]
    fn parses_camel_case_rules_with_nested_sunset_when() {
        let raw = serde_json::json!([
            {
                "id": "ui-block-inline-schema",
                "tier": "inline",
                "domains": ["*"],
                "minBand": "T1",
                "maxBand": "T2",
                "trigger": "visual_opportunity",
                "tokenCost": 95,
                "text": "Emit clanker-ui JSON.",
                "fallbackAboveMax": "pointer_only",
                "introducedIn": "2026-12",
                "reviewAfterMonths": 6,
                "holdoutRate": 0.15,
                "sunsetWhen": { "naturalAdoptionRate": 0.80, "minSampleTurns": 20 }
            }
        ]);
        let rules = parse_rules_value(&raw).expect("parse rules");
        assert_eq!(rules.len(), 1);
        assert_eq!(rules[0].min_band, CapabilityBand::T1);
        assert_eq!(rules[0].max_band, CapabilityBand::T2);
        assert_eq!(rules[0].sunset_natural_adoption_rate, 0.80);
        assert_eq!(rules[0].min_sample_turns, 20);
    }
}
