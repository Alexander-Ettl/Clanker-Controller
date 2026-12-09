#![no_main]

use clankerd::auth::{authenticate, AuthOutcome, Token};
use libfuzzer_sys::fuzz_target;

const FIXED_SECRET: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

fuzz_target!(|data: &[u8]| {
    let token = Token::new(FIXED_SECRET).expect("fixed 64-char hex token is valid");

    if let Ok(text) = std::str::from_utf8(data) {
        // Token::new must never panic and must reject short / non-graphic inputs.
        if let Ok(parsed) = Token::new(text) {
            assert!(parsed.expose().len() >= clankerd::auth::MIN_TOKEN_LEN);
            assert!(parsed.verify(parsed.expose()));
        }

        // Constant-time verify must never panic and must only match the exact secret.
        assert_eq!(token.verify(text), text == FIXED_SECRET);

        // Full NDJSON authenticate handshake must never panic and must only accept
        // when the input actually contains the exact bearer token.
        let outcome = authenticate(text, &token);
        if matches!(outcome, AuthOutcome::Accepted { .. }) {
            assert!(text.contains(FIXED_SECRET));
        }
    }
});
