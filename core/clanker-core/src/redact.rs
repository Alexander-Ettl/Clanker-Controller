//! Conservative secret and e-mail redaction for text that leaves the machine
//! (People & Agents bridge excerpts, see `docs/plans/dots-bridge-and-people.md`).
//!
//! Errs on the side of masking: anything that looks like a credential or an e-mail
//! address becomes `[redacted]`. It is a safety net, not a guarantee.

use std::sync::OnceLock;

use regex_lite::Regex;

pub const REDACTED: &str = "[redacted]";

struct Rule {
    re: Regex,
    /// Replacement template (`$1` keeps a non-secret prefix such as `Bearer `).
    with: &'static str,
}

fn rules() -> &'static [Rule] {
    static RULES: OnceLock<Vec<Rule>> = OnceLock::new();
    RULES.get_or_init(|| {
        let rule = |pattern: &str, with: &'static str| Rule {
            re: Regex::new(pattern).expect("static redaction pattern compiles"),
            with,
        };
        vec![
            // PEM private keys: complete blocks first, then a torn block to the end of the text.
            rule(
                r"(?s)-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----.*?-----END [A-Z0-9 ]*PRIVATE KEY-----",
                REDACTED,
            ),
            rule(r"(?s)-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----.*", REDACTED),
            // Vendor-prefixed tokens.
            rule(r"\bsk-[A-Za-z0-9_-]{16,}", REDACTED),
            rule(r"\bgithub_pat_[A-Za-z0-9_]{20,}", REDACTED),
            rule(r"\bgh[pousr]_[A-Za-z0-9]{20,}", REDACTED),
            rule(r"\bxox[abprs]-[A-Za-z0-9-]{10,}", REDACTED),
            rule(r"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b", REDACTED),
            rule(r"\bclk_[A-Za-z0-9_-]{16,}", REDACTED),
            // Authorization headers.
            rule(r"(?i)\b(bearer\s+)[A-Za-z0-9._~+/=-]{8,}", "${1}[redacted]"),
            // Passwords of any length after an explicit assignment.
            rule(
                r#"(?i)\b(passw(?:or)?d["']?\s*[:=]\s*["']?)[^\s"',;]+"#,
                "${1}[redacted]",
            ),
            // Long hex/base64-ish values after key/token/secret/password words.
            rule(
                r#"(?i)((?:key|token|secret|password)[a-z_-]*["']?\s*(?:[:=]|\bis\b|\bwas\b)?\s*["']?)[A-Za-z0-9+/_=.-]{32,}"#,
                "${1}[redacted]",
            ),
            // E-mail addresses.
            rule(
                r"[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}",
                REDACTED,
            ),
        ]
    })
}

/// Masks secrets and e-mail addresses in `text`.
pub fn redact(text: &str) -> String {
    let mut out = text.to_owned();
    for rule in rules() {
        if rule.re.is_match(&out) {
            out = rule.re.replace_all(&out, rule.with).into_owned();
        }
    }
    out
}

/// Every span `redact` would mask, each rule run on the original text (sorted, duplicates kept).
pub fn sensitive_matches(text: &str) -> Vec<String> {
    let mut hits: Vec<String> = rules()
        .iter()
        .flat_map(|rule| rule.re.find_iter(text).map(|m| m.as_str().to_owned()))
        .collect();
    hits.sort_unstable();
    hits
}

/// True for a `sensitive_matches` span that cannot be a live credential or a real person's address:
/// RFC 2606 reserved e-mail domains, keyboard-run or marker test values, and digit-free identifiers
/// such as `token_endpoint_auth_methods_supported`. Used to decide what may travel in a code
/// snapshot to the user's own agent; chat redaction still masks everything.
pub fn looks_synthetic(hit: &str) -> bool {
    let h = hit.to_ascii_lowercase();
    if h.contains("private key-----") {
        return false;
    }
    if let Some((_, domain)) = h.rsplit_once('@') {
        let domain = domain.trim_end_matches(['"', '\'', '>', ')', '.']);
        let reserved = ["example.com", "example.org", "example.net"]
            .iter()
            .any(|d| domain == *d || domain.ends_with(&format!(".{d}")))
            || [".example", ".invalid", ".test", ".localhost"]
                .iter()
                .any(|tld| domain.ends_with(tld));
        return reserved || h == "git@github.com";
    }
    const MARKERS: [&str; 11] = [
        "abcdefgh",
        "123456789",
        "example",
        "test",
        "fake",
        "dummy",
        "wrong",
        "placeholder",
        "shownonce",
        "xxxxxxxx",
        "redacted",
    ];
    if MARKERS.iter().any(|m| h.contains(m)) {
        return true;
    }
    let bytes = h.as_bytes();
    if bytes.windows(8).any(|w| w.iter().all(|b| *b == w[0])) {
        return true;
    }
    !h.contains("passw") && !h.bytes().any(|b| b.is_ascii_digit())
}

/// Redacts, then caps `text` at `max_chars` characters (appending `…` when cut).
pub fn redacted_excerpt(text: &str, max_chars: usize) -> String {
    let clean = redact(text.trim());
    if clean.chars().count() <= max_chars {
        return clean;
    }
    let mut cut: String = clean.chars().take(max_chars.saturating_sub(1)).collect();
    cut.push('…');
    cut
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn masks_vendor_tokens() {
        let cases = [
            "sk-proj-abcdefghijklmnop1234",
            "sk-ant-api03-ABCDEFGHIJKLMNOPQRST",
            "ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ012345",
            "github_pat_11ABCDEFG0123456789_abcdefghij",
            "xoxb-1234567890-abcdefghij",
            "AKIAIOSFODNN7EXAMPLE",
            "clk_abcdefghijklmnopqrstuvwxyzABCDEF",
        ];
        for secret in cases {
            let out = redact(&format!("use {secret} now"));
            assert_eq!(out, "use [redacted] now", "{secret}");
        }
    }

    #[test]
    fn masks_private_key_blocks() {
        let text = concat!(
            "a\n-----BEGIN ",
            "RSA PRIVATE KEY-----\nMIIabc\n-----END ",
            "RSA PRIVATE KEY-----\nb"
        );
        assert_eq!(redact(text), "a\n[redacted]\nb");
        let torn = concat!("x -----BEGIN OPENSSH ", "PRIVATE KEY-----\nAAAA");
        assert_eq!(redact(torn), "x [redacted]");
    }

    #[test]
    fn masks_bearer_and_keyword_values() {
        assert_eq!(
            redact("Authorization: Bearer abc.def-123456"),
            "Authorization: Bearer [redacted]"
        );
        let hex = "0123456789abcdef0123456789abcdef";
        assert_eq!(redact(&format!("api_key={hex}")), "api_key=[redacted]");
        assert_eq!(
            redact(&format!("the token is {hex}")),
            "the token is [redacted]"
        );
        assert_eq!(redact("password: hunter2"), "password: [redacted]");
        // A long hash without a keyword stays (commit ids are useful context).
        assert_eq!(redact(&format!("commit {hex}")), format!("commit {hex}"));
    }

    #[test]
    fn masks_emails() {
        assert_eq!(
            redact("mail jonas.m+x@example.co.uk today"),
            "mail [redacted] today"
        );
    }

    #[test]
    fn leaves_plain_text_alone() {
        let text = "Refactor the sk- prefix parser; skip tokens shorter than 8.";
        assert_eq!(redact(text), text);
    }

    #[test]
    fn synthetic_values_are_told_apart_from_live_ones() {
        for fake in [
            "dev@example.com",
            "a.b@mail.example.org",
            "dots@clanker.invalid",
            "git@github.com",
            "sk-proj-abcdefghijklmnop1234",
            "clk_testtokenABCDEFGHIJKLMNOPQRSTUV",
            "AKIA1234567890ABCDEF",
            "ghp_7777777777777777777777777777777777",
            "token_endpoint_auth_methods_supported",
            "Bearer resource_metadata=",
        ] {
            assert!(looks_synthetic(fake), "{fake}");
        }
        for live in [
            "jane.doe@gmail.com",
            "sk-proj-Q8fK2mZp9VtLx4Rw7NcY",
            "ghp_R4nd0mL00k1ngT0k3nV4lu3Zq9Xw",
            "password: hunter-two",
            concat!("-----BEGIN ", "RSA PRIVATE KEY-----\nMIIabc"),
        ] {
            assert!(!looks_synthetic(live), "{live}");
        }
    }

    #[test]
    fn excerpt_caps_after_redaction() {
        assert_eq!(redacted_excerpt("  hello world  ", 5), "hell…");
        assert_eq!(redacted_excerpt("hi", 5), "hi");
    }
}
