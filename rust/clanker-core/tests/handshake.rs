use std::process::Command;

use clanker_protocol::Handshake;

#[test]
fn version_flag_prints_valid_v1_handshake() {
    let bin = env!("CARGO_BIN_EXE_clanker-core");
    let out = Command::new(bin)
        .arg("--version")
        .output()
        .expect("run clanker-core --version");
    assert!(
        out.status.success(),
        "stderr: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    let hs: Handshake =
        serde_json::from_slice(&out.stdout).expect("stdout must be valid Handshake JSON");
    assert_eq!(hs.name, "clanker-core");
    assert_eq!(hs.protocol_version, 1);
    assert_eq!(hs.providers, vec!["claude", "codex", "copilot", "gemini"]);
    assert!(hs.capabilities.acp_events);
    assert!(!hs.capabilities.acp_client);
}
