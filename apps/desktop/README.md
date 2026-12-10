# Clanker Desktop (`apps/desktop/`)

**Status: technical demo.** Per the [V1 strategy](../../docs/v1-strategy.md) the VS Code extension is the product; this app proves the shared core works outside VS Code and is not a release target (see [the roadmap](../../docs/roadmap.md), `HOST-01`).

Standalone native Rust desktop shell for **Clanker Controller**, built on **GPUI** and talking to the shared static **`clankerd`** daemon over UDS (Linux/macOS) or Windows Named Pipes via `core/clanker-client`.

See [docs/architecture-v1-gpui.md](../../docs/architecture-v1-gpui.md) for the full architecture and Hybrid 3D (`PreviewSurface`) decision.

## Cargo Workspace Boundary

`apps/desktop/` is intentionally its **own Cargo workspace** (`[workspace] members = ["."]`) rather than a member of `core/Cargo.toml`. That keeps `core/` 100% zero-C-dependency for static musl / `+crt-static` VSIX builds while letting `apps/desktop/` depend on GPU, windowing, and font crates freely.

## Commands

Run core desktop logic, daemon integration, `PreviewSurface` (Hybrid 3D), and HTML share tests (works on any headless machine):

```bash
CARGO_TARGET_DIR=~/dev/tools/cargo-target/Clanker-Controller-desktop \
  cargo test --manifest-path apps/desktop/Cargo.toml
```

Run the native GPUI window (Linux requires `libxkbcommon-dev libxkbcommon-x11-dev libwayland-dev libfontconfig-dev`; Windows/macOS work out of the box):

```bash
CARGO_TARGET_DIR=~/dev/tools/cargo-target/Clanker-Controller-desktop \
  cargo run --manifest-path apps/desktop/Cargo.toml --features gpui-ui
```

Run the headless daemon smoke check without opening a window:

```bash
CARGO_TARGET_DIR=~/dev/tools/cargo-target/Clanker-Controller-desktop \
  cargo run --manifest-path apps/desktop/Cargo.toml -- --check-daemon
```
