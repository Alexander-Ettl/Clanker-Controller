# Publishing to the Marketplace and Open VSX

This repo ships **Clanker Controller** (`extensions/chat/`) and **Clanker Paper & Ink** (`extensions/theme/`). The repo keeps `"publisher": "local"` so your installed dev junctions keep their extension ID (`local.ai-chat-panel`) and chat storage. `scripts/package-marketplace.mts` sets the publisher ID in a staging copy.

## One-time setup

1. The `clanker-controller` publisher already has an active policy named **Release workflow** under **Trusted Publishing**. It authorizes `Alexander-Ettl/Clanker-Controller` and `release.yml`, with the environment blank. [Marketplace publisher management](https://marketplace.visualstudio.com/manage) · [Microsoft's Trusted Publishing instructions](https://code.visualstudio.com/api/working-with-extensions/publishing-extension#publish-with-github-actions-and-trusted-publishing)
2. Open VSX uses the `clanker-controller` namespace and the `OVSX_PAT` repository secret under **Settings → Secrets and variables → Actions**. [Open VSX publishing](https://github.com/eclipse/openvsx/wiki/Publishing-Extensions)
3. Keep the GitHub repo public so the Marketplace can display README images hosted on `raw.githubusercontent.com/Alexander-Ettl/Clanker-Controller/main/`.

## Releasing from GitHub

Pushing a tag `v<name>` that fits the version in `extensions/chat/package.json` ([names](#names-and-channels)) runs `.github/workflows/release.yml`. It checks the code, builds the packages, publishes them to Open VSX and the VS Code Marketplace, and attaches the `.vsix` files to a GitHub release. GitHub Actions uses the Trusted Publishing policy to authenticate to the Marketplace.

A tag build checks `OVSX_PAT` before packaging. A retry uses the workflow from the original tagged commit, skips already published packages and updates the existing GitHub release assets. Use a new tag to pick up workflow changes. A manual run on a branch builds and uploads packages for inspection.

## Names and channels

A pre-release is named after the main release it leads to, with a counter: `0.8.0-beta.1`, `0.8.0-beta.2`, … and then `0.8.0`. The dot before the counter matters: with it, `beta.10` sorts after `beta.9` ([Semantic Versioning, rule 11](https://semver.org/#spec-item-11)).

The VS Code Marketplace [takes only three plain numbers](https://code.visualstudio.com/api/working-with-extensions/publishing-extension#prerelease-extensions) and never the same one twice, so a pre-release has a second number there, with an odd minor. `extensions/chat/lib/release-name.ts` turns that number into the name:

| | `extensions/chat/package.json`, stores | Tag, GitHub release, release notes, app |
|---|---|---|
| Pre-release | `0.7.3` | `0.8.0-beta.3` |
| Main release | `0.8.0` | `0.8.0` |

- The last number is the beta counter. A new line starts at 1 (`0.9.1` is `0.10.0-beta.1`).
- The first two betas of 0.8.0 were published before this rule: beta.1 is `0.7.0` and beta.2 is `0.7.1` in the stores, with the tags `v0.7.0` and `v0.7.1`. Those tags have to stay, because the published packages download the background service from them. There is no `0.7.2`.

What a tag does:

- **Main release** (even minor): every user gets it. It needs `docs/release-notes/v<name>.md` with a hosted visual collage (or `<!-- no-visual-changes -->`) and publishes both chat and theme packages.
- **Pre-release** (odd minor): pushing a tag like `v0.8.0-beta.3` automatically:
  1. Packages the six `ai-chat-panel` VSIXs (`linux-x64`, `win32-x64`, `win32-arm64`, `darwin-arm64`, `darwin-x64`, universal) with `vsce package --pre-release` (leaving the stable `clanker-theme` package untouched).
  2. Creates the GitHub Release flagged as **Pre-release** (`--prerelease`), attaching the `.vsix` files and optional `clanker-module-*.tgz` archives. If `docs/release-notes/v<name>.md` exists it is used (still blocking local image paths); otherwise GitHub generates release notes automatically so dogfood builds stay fast.
  3. Publishes to **Open VSX** (`ovsx publish --pre-release`) and **VS Code Marketplace** (`vsce publish --pre-release`).

**How to use it across your devices without affecting stable users:**
- On your test machines, open **Clanker Controller** in VS Code or Antigravity IDE Extensions and click **Switch to Pre-Release Version** (or run `code --install-extension clanker-controller.ai-chat-panel --pre-release`). Those devices auto-update through `0.7.3 → 0.7.4 → …` while everyone else stays on `0.6.x`.
- Raise the version in `extensions/chat/package.json` and `core/Cargo.toml` together (then `cargo update -w --offline` in `core` and `apps/desktop`). `npm run check` fails when they differ: other computers are offered the new background service only when its version is higher.
- When the pre-release line is ready for all users, bump to the next even minor (`0.8.0`), write `docs/release-notes/v0.8.0.md` + collage, merge, and tag `v0.8.0`.
- For a local pre-release packaging rehearsal:

  ```bash
  node scripts/package-marketplace.mts --publisher clanker-controller --only chat --no-bin --pre-release
  ```

## Every release

1. Bump `extensions/chat/package.json` for a new chat extension release. Leave the theme version unchanged unless the theme changed. The `v*` extension workflow does not release the standalone desktop app; `desktop-v*` is a separate workflow.
   Write release notes in `docs/release-notes/v<version>.md` (Highlights, Improvements, Fixes, then the compare link, written for users, not a commit list). When the version includes visual changes, generate a release collage (`docs/release-notes/assets/v<version>-collage.png`) using the `github-ai-disclosure` skill's `scripts/build-collage.mjs` and embed its `https://raw.githubusercontent.com/...` URL (or include `<!-- no-visual-changes -->` for purely non-visual releases). The `Release` workflow refuses a tag without valid release notes and visual proof/opt-out, and uses the file as the GitHub release body.
2. Check that everything is clean: `npm run check`, `npm run typecheck`, `npm test`.
   Then run the same on your own computers, with the packages of the candidate:

   ```bash
   node scripts/verify-release-nodes.mts local <ssh host>... --commit <sha> --vsix <folder with the .vsix files>
   ```

   It copies the commit there, runs the tests, starts a hub with stand-in tools and opens the package in a clean VS Code, all at once on every computer. It never talks to a provider. The evidence is in `out/release-check/<sha>.json`; "skipped" is not "passed".
3. Rehearse the full matrix with a manual **Release** workflow run on the candidate **branch** (not a tag). It builds the binaries for Linux x64, Windows and macOS (x64 and ARM64 each), packages and verifies their platform-specific VSIXs plus the universal fallback, and uploads artifacts without publishing. For a local chat-only rehearsal without native binaries:

   ```bash
   node scripts/package-marketplace.mts --publisher clanker-controller --only chat --no-bin
   ```

   The default staging root is `clanker-publish` under the OS temp directory on Linux and `C:/Dev/clanker-publish` on Windows. Use `--stage <dir>` to choose another unsynced directory; packages land in its `out/` subdirectory.
   The staging `out/` folder also gets one `clanker-module-<id>-<version>.tgz` per folder in `modules/`. The packages carry their hashes and the address of the GitHub release, so the workflow attaches these files to the release **before** it publishes the extension. When you upload a `.vsix` by hand, attach them first.
4. Check the actual `.vsix` archive (ZIP) before publishing. The chat bundle and webview must be present; tests, `.env*`, `types/` and developer scripts must not be included.
5. Push the version tag to publish through GitHub Actions. **Always wait for CI and the `Release` workflow to finish and confirm the release is live before proceeding:**
   - **`CI` (`ci.yml`)** on `main` typically reports in **~1m 10s – 1m 55s** (`ubuntu-latest` ~35–45s, `windows-latest` ~1m 20s – 1m 50s). Wait for it to go green before tagging a new release.
   - **`Release` (`release.yml`)** on tag `v*` typically reports in **~1m 45s – 2m 45s** (allow up to **4m** with runner queue: `check` ~1m 35s + `publish` ~40s). Watch it with `gh run watch` and verify Open VSX, the VS Code Marketplace, and the GitHub Release assets all succeeded before moving on.
   - To upload an existing `.vsix` by hand, use the publisher management page. [Visual Studio Marketplace publisher management](https://marketplace.visualstudio.com/manage)

## What the packager changes in the staging copy

- Sets `publisher` and removes `"private": true` (vsce refuses to publish a private package).
- Bundles `packages/voice-router/lib/` into the chat extension. `lib/voice-capture.ts` prefers that copy.
- Uses the root `README.md` as the chat extension's page, with relative image and file links rewritten to absolute GitHub URLs. The Marketplace rejects SVG images in a README, so the README uses PNG files in `docs/images/`. `hero.png` is rendered from `hero.svg` and the screenshots come from the Atlas (`npm run ui:atlas`, real renderer on fixture data). Images load from `raw.githubusercontent.com/.../main/`, so push them to `main` before publishing.
- Copies `LICENSE` and honours each extension's `.vscodeignore`.

## Chats after the publisher change

Clanker stores session data in `User/globalStorage/clanker-controller-data/session` within the editor's user data. On first start it copies the previous extension's session once, including chats, project icons, attachments and the queue. Start the updated development build once before replacing it to migrate its data before the editor can remove the old extension directory. Remove the dev junction before using the published build because both builds register the same commands and views.

`scripts/router.cts` looks for the shared session folder. Set `AI_CHAT_PANEL_SESSION_DIR` to use a custom location.

## Still open

- The extension activates on `*` (startup). The packager passes `--allow-star-activation`; narrowing the activation events is a separate performance task.
- Personal paths were removed from tests and docs, but **git history still contains them**. Rewriting history means force-pushing and breaking everyone's clones, so it needs a deliberate decision before the repo goes public.

## Accelerated STEP kernel

Every package ships the accelerated STEP kernel next to the stock OCCT runtime.
It is ordinary single-threaded WASM, not a native sidecar, and the stock
runtime stays available on every target.

The kernel is built only by the `occt-fast-kernel.yml` workflow, which attests
build provenance and publishes it as a `occt-fast-<wasm sha8>` prerelease.
`scripts/patches/occt-fast-artifacts.json` pins that release and both SHA-256s.
The packager downloads the pinned files with `scripts/fetch-fast-occt.mts` into
`~/dev/tools/clanker-cache/occt-fast` (`C:\Dev\tools\clanker-cache\occt-fast`,
or `$CLANKER_FAST_OCCT_CACHE`), verifies the hashes and fails closed on any
mismatch. A local `build-fast-occt.mts` build is not byte-reproducible (clang's
wasm exception-handling codegen varies between runs), so never pin one.

```sh
# check the release before re-pinning
gh attestation verify occt-import-js.wasm --repo Alexander-Ettl/Clanker-Controller
# stage the pinned kernel into a linked dev install
node scripts/fetch-fast-occt.mts --dev-stage
# package without the kernel
node scripts/package-marketplace.mts --publisher <id> --only chat --no-bin --no-fast-occt
```

Only STEP files of at least 1 MiB try the kernel. From 16 through 64 MiB on
a browser with at least four logical CPUs, the reader can mesh independent
topology groups in four short-lived workers. The other STEP inputs use the
serial path. IGES and sub-1-MiB STEP keep the stock importer. A hash mismatch
in the webview or a worker failure discards the partial import and retries the
stock kernel; closing the preview cancels rather than retrying. No editor-host
file reader, cross-origin isolation or shared WASM memory is required.

See the [cold benchmark, limits and reproduction steps](benchmarks/step-group-workers.md).
The release carries `OCCT_LGPL_EXCEPTION.txt`; share the upstream source, both
patches and the build recipe with any distribution. Run the cold Chat and Stage
benchmark after re-pinning; cache reopens do not measure importer performance.
