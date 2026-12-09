# Clanker Desktop — Packaging, Installers & Code Signing (`HOST-01` M5)

Standalone native GPUI desktop client (`apps/desktop/`) backed by shared `clankerd` sessions.

## Local Dry-Run Verification (No Certificates Required)

`scripts/package-desktop.mjs` supports a zero-credential end-to-end dry run that stages synthetic binaries into a temporary directory outside the repository and verifies every generated manifest, desktop entry, bundle structure, and SHA-256 checksum across Linux, Windows, and macOS:

```bash
node scripts/package-desktop.mjs --dry-run
```

Target a single OS/arch:

```bash
node scripts/package-desktop.mjs --dry-run --platform linux --arch x64
```

## Local Real Build & Packaging

Always point `CARGO_TARGET_DIR` outside the repo/synced folders (see `AGENTS.md`):

```bash
export CARGO_TARGET_DIR="$HOME/dev/clanker-target"
cargo build --release --manifest-path core/Cargo.toml -p clankerd --bin clankerd
cargo build --release --manifest-path apps/desktop/Cargo.toml --features gpui-ui

node scripts/package-desktop.mjs \
  --platform linux --arch x64 \
  --bin "$CARGO_TARGET_DIR/release/clanker-desktop" \
  --clankerd "$CARGO_TARGET_DIR/release/clankerd" \
  --out "/tmp/clanker-desktop-out"
```

## Outputs by Platform

| Platform | Artifacts Produced | Notes |
| --- | --- | --- |
| **Linux** (`linux`) | `.tar.gz` bundle + `.deb` package (when `dpkg-deb` is available; otherwise staged Debian tree) | Includes Freedesktop `.desktop` launcher (`dev.clankercontroller.desktop`) and `hicolor` SVG icon |
| **Windows** (`win32`) | Portable `.zip` + Inno Setup `.iss` installer script | Optional Authenticode signing via `signtool` when `WINDOWS_CERT_PFX` + `WINDOWS_CERT_PASSWORD` are set |
| **macOS** (`darwin`) | `Clanker.app` bundle (`.tar.gz`, plus `.dmg` via `hdiutil` on macOS hosts) | Includes `Contents/Info.plist`, `Contents/MacOS/{clanker-desktop,clankerd}`, optional `codesign` + `xcrun notarytool` |

Every run writes `SHA256SUMS.txt` alongside the packaged artifacts.

## Signing Secrets (CI & Local)

`.github/workflows/desktop-release.yml` runs on `desktop-v*` tags (creating a **draft** GitHub Release) or manually via `workflow_dispatch`. Passing `--sign` enables signing hooks gracefully — if secrets are unset, builds remain unsigned unless `--require-sign` is passed.

| Secret / Env Var | Platform | Purpose |
| --- | --- | --- |
| `WINDOWS_CERT_PFX` | Windows | Base64-encoded `.pfx` code-signing certificate (or local file path) |
| `WINDOWS_CERT_PASSWORD` | Windows | Password for `WINDOWS_CERT_PFX` |
| `WINDOWS_TIMESTAMP_URL` | Windows | Optional RFC-3161 timestamp server (defaults to DigiCert) |
| `APPLE_CERT_P12` | macOS | Base64-encoded Developer ID Application `.p12` certificate (CI keychain import) |
| `APPLE_CERT_PASSWORD` | macOS | Password for `APPLE_CERT_P12` |
| `APPLE_SIGN_IDENTITY` | macOS | `codesign` signing identity (e.g., `Developer ID Application: ...`) |
| `APPLE_NOTARY_PROFILE` | macOS | `xcrun notarytool` keychain profile name for Apple notarization |

## Quality Gates Before Release

```bash
cargo fmt --check --manifest-path apps/desktop/Cargo.toml
cargo clippy --manifest-path apps/desktop/Cargo.toml --all-targets -- -D warnings
cargo test --manifest-path apps/desktop/Cargo.toml
node scripts/package-desktop.mjs --dry-run
```
