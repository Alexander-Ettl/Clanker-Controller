//! Native Rust cross-chat message search & incremental inverted token index (CORE-01 / SEARCH-01).
//!
//! Mirrors `extensions/chat/lib/chat-search-index.js` semantics:
//! - Indexes ONLY non-compact `user` and `assistant` messages (never tool outputs or thoughts).
//! - Phase 1: exact normalized case-insensitive substring match (latest matching message wins snippet, full count returned).
//! - Phase 2: multi-term AND fallback when query has >= 2 terms (every term must appear across the chat's messages).
//! - Incremental in-memory inverted postings cache keyed by `(file_path, stamp)` so `clankerd`
//!   answers repeated searches across hundreds of chats in sub-millisecond time without re-reading unchanged files.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use clanker_protocol::{
    SearchChatInput, SearchHit, SearchMessageInput, SearchMessagesParams, SearchMessagesResult,
};
use serde::Deserialize;
use serde_json::Value;

pub const MAX_TOKENS_PER_CHAT: usize = 4000;
pub const MAX_QUERY_TERMS: usize = 12;
pub const MIN_TOKEN_LEN: usize = 2;
pub const MAX_TOKEN_LEN: usize = 48;
pub const SNIPPET_RADIUS: usize = 56;
pub const SNIPPET_MAX: usize = 140;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SearchableMessage {
    pub role: String,
    pub agent: Option<String>,
    pub text: String,
}

/// Collapses runs of whitespace to a single ASCII space and lowercases text.
pub fn normalize_search_text(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut in_ws = false;
    for ch in text.chars() {
        if ch.is_ascii() {
            if ch.is_ascii_whitespace() {
                if !in_ws {
                    out.push(' ');
                    in_ws = true;
                }
            } else {
                in_ws = false;
                out.push(ch.to_ascii_lowercase());
            }
        } else if ch.is_whitespace() {
            if !in_ws {
                out.push(' ');
                in_ws = true;
            }
        } else {
            in_ws = false;
            for lc in ch.to_lowercase() {
                out.push(lc);
            }
        }
    }
    out
}

fn is_token_char(ch: char) -> bool {
    ch.is_alphanumeric() || ch == '_'
}

fn truncate_token(tok: &str) -> String {
    // Match JS `.slice(0, MAX_TOKEN_LEN)` on UTF-16 code units as closely as possible without splitting scalars.
    let mut units = 0usize;
    let mut end = 0usize;
    for (idx, ch) in tok.char_indices() {
        let len = ch.len_utf16();
        if units + len > MAX_TOKEN_LEN {
            break;
        }
        units += len;
        end = idx + ch.len_utf8();
    }
    tok[..end].to_owned()
}

/// Extracts unique normalized word tokens (`2..48` UTF-16 units) into `into`.
pub fn tokenize_into(text: &str, into: &mut HashSet<String>, cap: usize) {
    if text.is_empty() || into.len() >= cap {
        return;
    }
    // Stream characters into a single reusable token buffer to avoid allocating a full
    // lowercased copy of `text` and avoid String allocations for duplicate tokens.
    let mut tok_buf = String::with_capacity(MAX_TOKEN_LEN);
    let mut tok_units = 0usize;
    let mut full_units = 0usize;

    let flush_tok = |tok_buf: &mut String,
                     tok_units: &mut usize,
                     full_units: &mut usize,
                     into: &mut HashSet<String>|
     -> bool {
        let hit_cap = if *full_units >= MIN_TOKEN_LEN {
            if !into.contains(tok_buf.as_str()) {
                into.insert(tok_buf.clone());
            }
            into.len() >= cap
        } else {
            false
        };
        tok_buf.clear();
        *tok_units = 0;
        *full_units = 0;
        hit_cap
    };

    for ch in text.chars() {
        if ch.is_ascii() {
            if ch.is_ascii_alphanumeric() || ch == '_' {
                full_units += 1;
                if tok_units < MAX_TOKEN_LEN {
                    tok_buf.push(ch.to_ascii_lowercase());
                    tok_units += 1;
                }
            } else if full_units > 0
                && flush_tok(&mut tok_buf, &mut tok_units, &mut full_units, into)
            {
                return;
            }
        } else {
            for lc in ch.to_lowercase() {
                if is_token_char(lc) {
                    let u = lc.len_utf16();
                    full_units += u;
                    if tok_units + u <= MAX_TOKEN_LEN {
                        tok_buf.push(lc);
                        tok_units += u;
                    }
                } else if full_units > 0
                    && flush_tok(&mut tok_buf, &mut tok_units, &mut full_units, into)
                {
                    return;
                }
            }
        }
    }
    if full_units > 0 {
        flush_tok(&mut tok_buf, &mut tok_units, &mut full_units, into);
    }
}

/// Splits a search query into unique normalized tokens (up to `MAX_QUERY_TERMS`).
pub fn tokenize_query(query: &str) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    let lower = query.to_lowercase();
    let mut start: Option<usize> = None;

    let mut push_part = |part: &str| {
        if out.len() >= MAX_QUERY_TERMS {
            return;
        }
        if part.encode_utf16().count() < MIN_TOKEN_LEN {
            return;
        }
        let tok = truncate_token(part);
        if seen.insert(tok.clone()) {
            out.push(tok);
        }
    };

    for (idx, ch) in lower.char_indices() {
        if is_token_char(ch) {
            if start.is_none() {
                start = Some(idx);
            }
        } else if let Some(s) = start.take() {
            push_part(&lower[s..idx]);
        }
    }
    if let Some(s) = start {
        push_part(&lower[s..]);
    }
    out
}

/// Builds a concise centered snippet around `match_char_idx` (measured in characters of flattened text).
pub fn build_snippet(text: &str, match_char_idx: usize, match_char_len: usize) -> String {
    let trimmed_src = text.trim();
    if trimmed_src.is_empty() {
        return String::new();
    }
    let start = match_char_idx.saturating_sub(SNIPPET_RADIUS);
    let end = match_char_idx + match_char_len + SNIPPET_RADIUS;
    let mut window = String::with_capacity(SNIPPET_MAX + 8);
    let mut in_ws = false;
    let mut total = 0usize;
    for ch in trimmed_src.chars() {
        let emitted = if ch.is_whitespace() {
            if in_ws {
                continue;
            }
            in_ws = true;
            ' '
        } else {
            in_ws = false;
            ch
        };
        if total >= start && total < end {
            window.push(emitted);
        }
        total += 1;
    }
    if total == 0 {
        return String::new();
    }
    let clamped_start = start.min(total);
    let clamped_end = end.min(total);
    let mut out = String::with_capacity(window.len() + 6);
    if clamped_start > 0 {
        out.push('…');
    }
    out.push_str(window.trim());
    if clamped_end < total {
        out.push('…');
    }
    if let Some((byte_idx, _)) = out.char_indices().nth(SNIPPET_MAX - 1) {
        if out.chars().count() > SNIPPET_MAX {
            out.truncate(byte_idx);
            out.push('…');
        }
    }
    out
}

fn byte_idx_to_char_idx(s: &str, byte_idx: usize) -> usize {
    s[..byte_idx].chars().count()
}

/// Extracts only non-compact `user` and `assistant` messages with non-empty text.
pub fn extract_searchable_messages(messages: &[SearchMessageInput]) -> Vec<SearchableMessage> {
    let mut out = Vec::new();
    for m in messages {
        if m.compact {
            continue;
        }
        if (m.role == "user" || m.role == "assistant") && !m.text.trim().is_empty() {
            out.push(SearchableMessage {
                role: m.role.clone(),
                agent: m.agent.clone(),
                text: m.text.clone(),
            });
        }
    }
    out
}

pub fn extract_searchable_from_json(chat: &Value) -> Vec<SearchableMessage> {
    let mut out = Vec::new();
    let Some(arr) = chat.get("messages").and_then(Value::as_array) else {
        return out;
    };
    for m in arr {
        if m.get("compact").and_then(Value::as_bool).unwrap_or(false) {
            continue;
        }
        let Some(role) = m.get("role").and_then(Value::as_str) else {
            continue;
        };
        if role != "user" && role != "assistant" {
            continue;
        }
        let Some(text) = m.get("text").and_then(Value::as_str) else {
            continue;
        };
        if text.trim().is_empty() {
            continue;
        }
        let agent = m
            .get("agent")
            .and_then(Value::as_str)
            .map(ToOwned::to_owned);
        out.push(SearchableMessage {
            role: role.to_owned(),
            agent,
            text: text.to_owned(),
        });
    }
    out
}

/// Matches an already-normalized, trimmed `needle` against `slim` using pre-normalized `haystacks`.
fn match_with_normalized(
    slim: &[SearchableMessage],
    haystacks: &[String],
    needle: &str,
) -> Option<SearchHit> {
    if needle.is_empty() || slim.is_empty() {
        return None;
    }

    // Phase 1: exact normalized substring match (latest matching message wins snippet, full count returned).
    let mut match_count = 0usize;
    let mut best: Option<SearchHit> = None;
    let needle_chars = needle.chars().count();
    for (msg, hay) in slim.iter().zip(haystacks.iter()).rev() {
        let Some(at) = hay.find(needle) else {
            continue;
        };
        let mut from = at;
        while let Some(pos) = hay[from..].find(needle) {
            match_count += 1;
            from += pos + needle.len();
            if from >= hay.len() {
                break;
            }
        }
        if best.is_none() {
            let lead_ws = hay.len() - hay.trim_start().len();
            let char_at = byte_idx_to_char_idx(hay, at).saturating_sub(lead_ws);
            best = Some(SearchHit {
                role: msg.role.clone(),
                agent: msg.agent.clone(),
                snippet: build_snippet(&msg.text, char_at, needle_chars),
                match_count: 0,
            });
        }
    }
    if let Some(mut hit) = best {
        hit.match_count = match_count;
        return Some(hit);
    }

    // Phase 2: multi-term AND match across user/assistant messages.
    let terms = tokenize_query(needle);
    if terms.len() < 2 {
        return None;
    }

    let mut found_terms = HashSet::with_capacity(terms.len());
    let mut best_score = 0usize;
    let mut best_msg: Option<(&SearchableMessage, usize, usize)> = None;
    let mut total_term_hits = 0usize;

    for (msg, hay) in slim.iter().zip(haystacks.iter()).rev() {
        let lead_ws = hay.len() - hay.trim_start().len();
        let mut msg_terms = 0usize;
        let mut first_at: Option<usize> = None;
        let mut first_len = 0usize;
        for (t_idx, term) in terms.iter().enumerate() {
            if let Some(at) = hay.find(term.as_str()) {
                found_terms.insert(t_idx);
                msg_terms += 1;
                total_term_hits += 1;
                let char_at = byte_idx_to_char_idx(hay, at).saturating_sub(lead_ws);
                if first_at.is_none_or(|prev| char_at < prev) {
                    first_at = Some(char_at);
                    first_len = term.chars().count();
                }
            }
        }
        if msg_terms > best_score {
            if let Some(at) = first_at {
                best_score = msg_terms;
                best_msg = Some((msg, at, first_len));
            }
        }
    }

    if found_terms.len() < terms.len() {
        return None;
    }
    let (msg, at, len) = best_msg?;
    Some(SearchHit {
        role: msg.role.clone(),
        agent: msg.agent.clone(),
        snippet: build_snippet(&msg.text, at, len),
        match_count: total_term_hits,
    })
}

/// Matches `query` against searchable user/assistant messages.
pub fn match_searchable_messages(slim: &[SearchableMessage], query: &str) -> Option<SearchHit> {
    let needle = normalize_search_text(query);
    let needle = needle.trim();
    if needle.is_empty() || slim.is_empty() {
        return None;
    }
    let haystacks: Vec<String> = slim
        .iter()
        .map(|m| normalize_search_text(&m.text))
        .collect();
    match_with_normalized(slim, &haystacks, needle)
}

pub fn match_messages(messages: &[SearchMessageInput], query: &str) -> Option<SearchHit> {
    let slim = extract_searchable_messages(messages);
    match_searchable_messages(&slim, query)
}

/// Minimal typed projection of a saved chat JSON file for fast indexing (skips tool outputs, diffs, attachments).
#[derive(Deserialize)]
struct ChatSearchFile {
    id: Option<String>,
    messages: Option<Vec<RawSearchMsg>>,
}

#[derive(Deserialize)]
struct RawSearchMsg {
    #[serde(default)]
    compact: bool,
    role: Option<String>,
    agent: Option<String>,
    text: Option<String>,
}

#[derive(Debug, Clone)]
struct IndexedChatDoc {
    stamp: String,
    chat_id: String,
    tokens: Vec<String>,
    messages: Vec<SearchableMessage>,
    normalized: Vec<String>,
}

/// Incremental in-memory inverted index owned by `clankerd`, keyed by absolute chat file path.
#[derive(Debug, Default)]
pub struct DaemonSearchIndex {
    docs: HashMap<PathBuf, IndexedChatDoc>,
    postings: HashMap<String, HashSet<PathBuf>>,
}

impl DaemonSearchIndex {
    pub fn new() -> Self {
        Self::default()
    }

    fn remove_doc(&mut self, file: &Path) {
        if let Some(old) = self.docs.remove(file) {
            for tok in old.tokens {
                if let Some(set) = self.postings.get_mut(&tok) {
                    set.remove(file);
                    if set.is_empty() {
                        self.postings.remove(&tok);
                    }
                }
            }
        }
    }

    fn upsert_doc(
        &mut self,
        file: PathBuf,
        stamp: String,
        chat_id: String,
        messages: Vec<SearchableMessage>,
    ) {
        self.remove_doc(&file);
        let mut token_set = HashSet::new();
        let mut normalized = Vec::with_capacity(messages.len());
        for m in &messages {
            let norm = normalize_search_text(&m.text);
            if token_set.len() < MAX_TOKENS_PER_CHAT {
                tokenize_into(&norm, &mut token_set, MAX_TOKENS_PER_CHAT);
            }
            normalized.push(norm);
        }
        let tokens: Vec<String> = token_set.into_iter().collect();
        for tok in &tokens {
            self.postings
                .entry(tok.clone())
                .or_default()
                .insert(file.clone());
        }
        self.docs.insert(
            file,
            IndexedChatDoc {
                stamp,
                chat_id,
                tokens,
                messages,
                normalized,
            },
        );
    }

    /// Scans `session_dir` for direct chat `*.json` files, incrementally indexing only changed/new files.
    pub fn sync_session_dir(&mut self, session_dir: &Path) -> usize {
        let Ok(entries) = fs::read_dir(session_dir) else {
            return 0;
        };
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
            if self.docs.get(&path).is_some_and(|d| d.stamp == stamp) {
                continue;
            }
            let Ok(raw) = fs::read(&path) else {
                continue;
            };
            let Ok(parsed) = serde_json::from_slice::<ChatSearchFile>(&raw) else {
                continue;
            };
            let (Some(chat_id), Some(raw_msgs)) = (parsed.id, parsed.messages) else {
                continue;
            };
            let mut messages = Vec::new();
            for m in raw_msgs {
                if m.compact {
                    continue;
                }
                let Some(role) = m.role else {
                    continue;
                };
                if role != "user" && role != "assistant" {
                    continue;
                }
                let Some(text) = m.text else {
                    continue;
                };
                if text.trim().is_empty() {
                    continue;
                }
                messages.push(SearchableMessage {
                    role,
                    agent: m.agent,
                    text,
                });
            }
            self.upsert_doc(path, stamp, chat_id, messages);
        }

        let stale: Vec<PathBuf> = self
            .docs
            .keys()
            .filter(|p| p.parent() == Some(session_dir) && !present.contains(*p))
            .cloned()
            .collect();
        for path in stale {
            self.remove_doc(&path);
        }
        present.len()
    }

    fn candidate_paths_for_dir(&self, session_dir: &Path, query: &str) -> Vec<PathBuf> {
        let terms = tokenize_query(query);
        if terms.is_empty() {
            return self
                .docs
                .keys()
                .filter(|p| p.parent() == Some(session_dir))
                .cloned()
                .collect();
        }
        let mut candidate_sets: Vec<HashSet<&PathBuf>> = Vec::with_capacity(terms.len());
        let last_idx = terms.len() - 1;
        for (i, term) in terms.iter().enumerate() {
            let mut matched: HashSet<&PathBuf> = HashSet::new();
            if i == last_idx {
                for (tok, files) in &self.postings {
                    if tok.starts_with(term.as_str()) {
                        for f in files {
                            if f.parent() == Some(session_dir) {
                                matched.insert(f);
                            }
                        }
                    }
                }
            } else if let Some(files) = self.postings.get(term.as_str()) {
                for f in files {
                    if f.parent() == Some(session_dir) {
                        matched.insert(f);
                    }
                }
            }
            if matched.is_empty() {
                return Vec::new();
            }
            candidate_sets.push(matched);
        }
        candidate_sets.sort_by_key(HashSet::len);
        let mut acc = candidate_sets.remove(0);
        for other in candidate_sets {
            acc.retain(|p| other.contains(p));
            if acc.is_empty() {
                break;
            }
        }
        acc.into_iter().cloned().collect()
    }

    pub fn search(&mut self, params: &SearchMessagesParams) -> SearchMessagesResult {
        let needle = normalize_search_text(&params.query);
        let needle = needle.trim();
        if needle.is_empty() {
            return SearchMessagesResult::default();
        }

        let mut matches = BTreeMap::new();
        let mut skip_ids: HashSet<String> = params.exclude_ids.iter().cloned().collect();

        for live in &params.live_chats {
            skip_ids.insert(live.id.clone());
            if let Some(hit) = match_messages(&live.messages, needle) {
                matches.insert(live.id.clone(), hit);
            }
        }

        let mut indexed_files = 0usize;
        let mut candidate_files = 0usize;

        if let Some(dir_str) = params.session_dir.as_deref() {
            let dir = Path::new(dir_str);
            if dir.is_absolute() && dir.is_dir() {
                indexed_files = self.sync_session_dir(dir);
                let candidates = self.candidate_paths_for_dir(dir, needle);
                candidate_files = candidates.len();
                for path in candidates {
                    if let Some(doc) = self.docs.get(&path) {
                        if skip_ids.contains(&doc.chat_id) {
                            continue;
                        }
                        if let Some(hit) =
                            match_with_normalized(&doc.messages, &doc.normalized, needle)
                        {
                            matches.insert(doc.chat_id.clone(), hit);
                        }
                    }
                }
            }
        }

        SearchMessagesResult {
            matches,
            candidate_files,
            indexed_files,
        }
    }
}

/// Direct chat snapshot files only (skips index/summary/metadata files).
pub fn is_chat_snapshot_file(path: &Path) -> bool {
    let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
        return false;
    };
    if !name.ends_with(".json") || name.starts_with('.') {
        return false;
    }
    !matches!(
        name,
        "chat-summaries.json"
            | "chat-search-index.json"
            | "projects.json"
            | "clanker-settings.json"
            | "clanker-settings.schema.json"
            | "agent-bridge.json"
            | "scheduler-queue.json"
            | "repo-trust.json"
            | "usage-ledger.json"
    ) && !name.ends_with(".tmp.json")
        && !name.contains(".corrupt.")
}

/// Convenience helper for searching a list of chats in memory without touching disk.
pub fn search_chats_in_memory(
    chats: &[SearchChatInput],
    query: &str,
) -> BTreeMap<String, SearchHit> {
    let mut out = BTreeMap::new();
    for chat in chats {
        if let Some(hit) = match_messages(&chat.messages, query) {
            out.insert(chat.id.clone(), hit);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn exact_phrase_and_multiterm_and_matching_ignore_compact_and_tools() {
        let msgs = vec![
            SearchMessageInput {
                role: "user".into(),
                agent: None,
                compact: false,
                text: "Investigate Stateright hub deadlock in Rust".into(),
            },
            SearchMessageInput {
                role: "tool".into(),
                agent: None,
                compact: false,
                text: "SECRET_TOOL_OUTPUT_ONLY".into(),
            },
            SearchMessageInput {
                role: "assistant".into(),
                agent: Some("claude".into()),
                compact: true,
                text: "COMPACTED_SUMMARY_ONLY".into(),
            },
            SearchMessageInput {
                role: "assistant".into(),
                agent: Some("claude".into()),
                compact: false,
                text: "The ring buffer eviction invariant is verified cleanly.".into(),
            },
        ];

        // Tool output and compact summary must never match.
        assert_eq!(match_messages(&msgs, "SECRET_TOOL_OUTPUT_ONLY"), None);
        assert_eq!(match_messages(&msgs, "COMPACTED_SUMMARY_ONLY"), None);

        // Exact phrase match.
        let hit = match_messages(&msgs, "ring buffer").expect("exact phrase match");
        assert_eq!(hit.role, "assistant");
        assert_eq!(hit.agent.as_deref(), Some("claude"));
        assert_eq!(hit.match_count, 1);
        assert!(hit.snippet.contains("ring buffer"));

        // Multi-term AND across user + assistant messages.
        let cross = match_messages(&msgs, "stateright eviction").expect("multi-term AND match");
        assert_eq!(cross.match_count, 2);
    }

    #[test]
    fn unicode_german_and_cjk_tokenization_works() {
        let toks = tokenize_query("Erkläre Übersicht 日本語_test 42");
        assert!(toks.contains(&"erkläre".to_owned()));
        assert!(toks.contains(&"übersicht".to_owned()));
        assert!(toks.contains(&"日本語_test".to_owned()));
        assert!(toks.contains(&"42".to_owned()));
    }

    #[test]
    fn daemon_search_index_caches_and_filters_candidates() {
        let dir = std::env::temp_dir().join(format!("clanker-search-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();

        fs::write(
            dir.join("chat_alpha.json"),
            json!({
                "id": "alpha",
                "messages": [
                    { "role": "user", "text": "Fix the Blender GLB export pipeline" },
                    { "role": "assistant", "agent": "gemini", "text": "Blender 5.0 prints basename only." }
                ]
            })
            .to_string(),
        )
        .unwrap();
        fs::write(
            dir.join("chat_beta.json"),
            json!({
                "id": "beta",
                "messages": [
                    { "role": "user", "text": "Migrate pricing engine to Rust" }
                ]
            })
            .to_string(),
        )
        .unwrap();

        let mut idx = DaemonSearchIndex::new();
        let res = idx.search(&SearchMessagesParams {
            query: "blender".into(),
            session_dir: Some(dir.to_string_lossy().into_owned()),
            live_chats: vec![],
            exclude_ids: vec![],
        });
        assert_eq!(res.indexed_files, 2);
        assert_eq!(res.candidate_files, 1);
        assert!(res.matches.contains_key("alpha"));
        assert!(!res.matches.contains_key("beta"));

        // Prefix search-as-you-type works on final term.
        let prefix = idx.search(&SearchMessagesParams {
            query: "pric".into(),
            session_dir: Some(dir.to_string_lossy().into_owned()),
            live_chats: vec![],
            exclude_ids: vec![],
        });
        assert_eq!(prefix.candidate_files, 1);
        assert!(prefix.matches.contains_key("beta"));

        let _ = fs::remove_dir_all(&dir);
    }
}
