use clankerd::auth::{authenticate, AuthOutcome, Token};
use proptest::prelude::*;

fn sample_token() -> Token {
    Token::new("0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef").unwrap()
}

proptest! {
    #[test]
    fn token_verify_matches_exact_equality_and_debug_redacts(candidate in ".*") {
        let token = sample_token();
        prop_assert_eq!(token.verify(&candidate), candidate == token.expose());
        let dbg = format!("{token:?}");
        prop_assert!(!dbg.contains(token.expose()));
        prop_assert!(dbg.contains("redacted"));
    }

    #[test]
    fn authenticate_never_accepts_arbitrary_non_matching_frames(
        raw in ".{0,256}",
    ) {
        let token = sample_token();
        let outcome = authenticate(&raw, &token);
        if matches!(outcome, AuthOutcome::Accepted { .. }) {
            // Only valid when the raw JSON actually carried the exact token.
            prop_assert!(raw.contains(token.expose()));
        }
    }

    #[test]
    fn authenticate_enforces_version_method_scheme_and_token(
        v in 0u8..4,
        method in prop_oneof![Just("clankerd/authenticate"), Just("other"), Just("")],
        scheme in prop_oneof![Just(None), Just(Some("bearer")), Just(Some("BEARER")), Just(Some("basic"))],
        use_right_token in any::<bool>(),
        wrong_token in "[a-zA-Z0-9]{0,64}",
    ) {
        let token = sample_token();
        let tok_val = if use_right_token { token.expose().to_owned() } else { wrong_token };
        let mut params = serde_json::Map::new();
        params.insert("token".into(), serde_json::Value::String(tok_val.clone()));
        if let Some(s) = scheme {
            params.insert("scheme".into(), serde_json::Value::String(s.into()));
        }
        let frame = serde_json::json!({
            "v": v,
            "kind": "req",
            "id": "auth-prop",
            "method": method,
            "params": params,
        })
        .to_string();

        let expected_accept = v == 1
            && method == "clankerd/authenticate"
            && scheme.is_none_or(|s| s.eq_ignore_ascii_case("bearer"))
            && tok_val == token.expose();
        let accepted = matches!(authenticate(&frame, &token), AuthOutcome::Accepted { .. });
        prop_assert_eq!(accepted, expected_accept);
    }
}
