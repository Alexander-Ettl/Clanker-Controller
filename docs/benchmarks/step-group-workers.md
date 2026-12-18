# Optional STEP importer: four isolated mesh workers

> This report measures the earlier round-robin prototype. See the [load-balanced final staged comparison](step-group-worker-balancing.md) for the later candidate.

**SO101, Stage, full-scene first visible:** the fixed nine-pair release-renderer comparison was **37.764 → 17.367 s (2.174×)**. The initial three pairs were 2.019×; the prespecified six-pair holdout was 2.170×. On the final, separately minified Marketplace assets, the three-pair median was **36.132 → 17.253 s (2.094×)**. These numbers describe cold opens on this fixture and machine, not every file or editor.

The comparison is **stock vs the opt-in package**, not vs the previous opt-in serial accelerator. The ordinary package still ships the stock importer. [Raw runs](step-group-workers.csv) · [build and packaging](../publishing.md#optional-accelerated-step-kernel-review-build-only).

![Cold STEP time to the first full visible frame, in seconds](step-group-workers.svg)

Fresh Linux Chromium 153.0.8010.0 processes, real production Chat preview and Stage renderer, production `build-webview --release` bundles (before the Marketplace packager’s final minification), WebGL2/SwiftShader; the editor host replies to file/cache messages in the test. Each arm had three fresh opens per case, except small as1 Stage: eight per arm were declared in advance after the preliminary package showed high variability. Every open was a true cache miss. Stage starts at navigation; Chat at opening the message. **Full** is submission of the first frame containing all triangles, **visible** is two animation frames later, not measured display photons. RSS is the sum of browser processes sampled every ~100 ms; it can double-count shared pages. **Peak** includes the subsequent test transfer of the full cache scene for parity. CPU seconds sum browser-reported cumulative process CPU through the frame, including startup; comparisons are within this one setup. Windows, an installed VS Code/Antigravity host, and hardware GPU drivers were not exercised.

| Open (n per arm) | Visible, stock → opt-in (s) | Speedup | Full, stock → opt-in (s) | Lifetime peak RSS (MiB) | CPU to frame (CPU-s) |
|---|---:|---:|---:|---:|---:|
| SO101 / Stage (n=3) | 39.007 → 19.325 | 2.019× | 39.001 → 19.321 | 1,835.9 → 1,764.5 (-3.9%) | 49.72 → 35.95 |
| SO101 / Chat (n=3) | 40.851 → 19.083 | 2.141× | 40.834 → 19.063 | 1,902.4 → 1,851.3 (-2.7%) | 56.51 → 36.54 |
| Voron / Stage (n=3) | 21.635 → 14.969 | 1.445× | 21.620 → 14.959 | 1,027.2 → 983.0 (-4.3%) | 28.79 → 22.85 |
| Voron / Chat (n=3) | 23.786 → 17.239 | 1.380× | 23.773 → 17.228 | 1,103.8 → 1,034.0 (-6.3%) | 34.37 → 30.08 |
| as1 / Stage (n=8) | 1.585 → 1.485 | 1.067× | 1.578 → 1.471 | 552.9 → 554.1 (+0.2%) | 4.10 → 4.37 |
| as1 / Chat (n=3) | 3.731 → 3.582 | 1.042× | 3.716 → 3.573 | 643.8 → 643.1 (-0.1%) | 9.62 → 9.36 |

In the original three-pair matrix, SO101 Stage was **2.019×**. Its median RSS through the displayed frame (before the full-scene test capture) was 1,814.5 → 953.0 MiB. This is not a blanket 2.17× on all files or fulfillment of the original 3× goal. The earlier four-worker candidate, before bulk numeric output, measured 1.970× in its independent package series and 2.211× in a linked-development series. Those results do not prove minification caused the difference.

**Original three-pair matrix gate assessment:** SO101 Stage 2.17× on both full/visible: not met. No fixture >5% slower: pass on this matrix. Lifetime RSS growth <10%: pass on this matrix. The installed editor and Windows still require validation.
The preliminary package's original three-pair as1 Stage gate failed by 30.9%. In a separate eight-opens-per-arm audit of **that preliminary package**, stock / opt-in enabled / opt-in disabled measured 1.346 / 1.452 / 1.370 s; every row loaded the stock kernel. The matrix above separately measures this candidate.
The previous PR opt-in serial WASM, measured separately in three fresh Stage processes, took 21.219 s on SO101: 1.098× from that version to this candidate.

### What changed and where it stops

- The authority worker imports the document once and keeps ownership of hierarchy, shape identity and original free-root tolerances. Up to four isolated workers mesh independent groups. Results are attached in original group and face order. Same-build private topology packets preserve the exact axes and placement numbers; this is not a user-facing BRep reader or a shared-memory OCCT build.
- The private display interface copies full positions, normals and indices into owned numeric arrays per mesh rather than writing each scalar through JS bindings. The ordinary raw importer still returns normal JS arrays. No geometry, face color or normal is discarded; both representations are compared field-for-field to the stock raw importer. The display path writes canonical geometry from indexed OCCT meshes and partitions only at whole-part boundaries. Overlapping ranges, single parts, exceptional bounds or other unsupported scene features retain a serial display path.
- Four mesh lanes are eligible only in the opt-in package, with compiled modules, STEP 16–64 MiB inclusive and at least four logical CPUs. Its ordinary optimized serial reader remains available for other STEP ≥1 MiB. Smaller STEP and IGES use stock. Missing/invalid/erroring worker results discard the attempt, retry stock once, and never cache partial geometry. Closing the preview terminates the worker without stock retry.
- Four lanes does not imply a machine-wide CPU/memory guarantee. Each transferred input/output packet is limited to 32 MiB, total per direction to 64 MiB, and the number of groups to 4,096. Reported RSS is measured, not a hard runtime cap.

### Exactness and recovery

Every successful browser run produced the same complete serialized scene as stock for its fixture, including order, hierarchy, color and all cached display arrays. The additional native comparison checks full ordered importer JSON rather than only triangles or bounds.

| Fixture | SHA-256 of model input | Complete scene SHA-256 | Scene bytes | Triangles |
|---|---|---|---:|---:|
| SO101 | `f754be35708382b05ce65768ae33c612f91dca11ad19d14807dc637eb944ba3d` | `f0f72a38fb9d8ad0c7f48d2c24aaf2b14d9e24764e709aa77fb9cfa7cc0216cd` | 57,325,912 | 396,672 |
| Voron | `d19b2896e3f22074ceb3c5a2b80cca682de1942b57017a8f0d1e833dd3be3d4f` | `eaacc1fa104fabedf164fb988f6c090a7e6ba4124184f58c9e8e48112b8750a4` | 16,406,848 | 113,452 |
| as1 | `038be659c54b16c9f3da8d7b2da7b63e3fd8879d3abe5b7826108336a7c0bae9` | `d2d81cb3fef4aa83ed7c6ae382cf52d6a641d330156d259257aaaa9bf8f0aeb6` | 775,032 | 5,040 |

The native prepared path matched the ordered stock result when forced on all three: 102/33/5 groups (SO101/Voron/as1), respectively. The IGES 10×10 cube remained an exact one-mesh import: `4f60e61471248a276572fa61c9d028ae7b561ade793582d55661d23655a04fff`. Negative tests cover duplicate/wrong/late replies, failed lanes, cancellation, discard/replay and fallback cache namespace. A real Chromium fault-injection check on SO101 rendered the full stock scene after a lane failed; a distinct page-close test observed worker termination and no partial frame, cache write or stock retry. These do not replace a general CAD corpus or OS-specific testing.

### Reproduce

The public source fixtures are [SO101 Assembly](https://raw.githubusercontent.com/TheRobotStudio/SO-ARM100/141aea7bcac2744d92998e30268c413202a56f96/STEP/SO101/SO101%20Assembly.step), [Voron MiniSB Bowden](https://raw.githubusercontent.com/VoronDesign/Voron-0/a0d5d1bc91d1b3bc0af6109384d8704f2bf97d10/CAD/Bowden%20Toolhead/MiniSB_Bowden.step), and `test/testfiles/cax-if/as1-oc-214.stp` / `test/testfiles/cube-10x10mm/Cube 10x10.igs` in the pinned occt-import-js 0.0.23 archive. Compare content hashes before interpreting results.

1. Use [the pinned optional-kernel build](../publishing.md#optional-accelerated-step-kernel-review-build-only). Its WASM SHA-256 is `1ab175d63aeffbd96379af5cbe5b37a74fa9fb0cca4e63f3248fcd6352a712b0`; corresponding JS SHA-256 `5bd56db52de7b09342e7943d6a9f573d33d0655cca5882bbec6295e424c3b219`. Both source patches applied without fuzz; recompiling all six changed native translation units from a second location and relinking the pinned base objects reproduced both deployed files byte-for-byte. This review did not rerun every unchanged compiler input from an empty tool cache.
2. Build the webviews with `node scripts/build-webview.mts --release --out="$WEBVIEW"` outside the checkout. Use separate stock (baseline PR head `9200ef59`) and candidate webview output directories, an installed Chromium binary and the exact fixture hashes above. Keep the candidate's optional asset directory out of the stock arm.
3. For each combination, run `CLANKER_TEST_CHROME="$CHROME" CLANKER_WEBVIEW_OUT="$WEBVIEW" node extensions/chat/test/cad-cold-renderer.mts stage "$STEP" "$PAIR_OR_EMPTY" run-1`; replace `stage` with `chat` and use an empty string for stock. Repeat in fresh browser processes, three per arm, or eight for the predeclared small Stage check. Replay the production failure and close checks using `CLANKER_TEST_STEP_FAULT=lane` and `CLANKER_TEST_STEP_FAULT=close` on the eligible SO101 file.
4. `node extensions/chat/test/cad-step-roundtrip.mts "$PAIR" extensions/chat/media/vendor/occt "$SO101" "$VORON" "$AS1" "$IGES"` checks native output directly. Run `node --test extensions/chat/test/cad-step-group-worker.test.ts extensions/chat/test/cad-scene-cache.test.ts extensions/chat/test/cad-parsers.test.ts extensions/chat/test/cad-fast-occt.test.ts` and `node extensions/chat/test/cad-fast-occt-packaging.mts`.

### Frozen-code repeatability check

Before collecting any extra measurements, six fixed pairs were specified, with no stopping when a desired result appeared. [All additional runs](step-group-workers-so101-repeat.csv). Initial three pairs: 39.007 → 19.325 s (2.019×); six independent extra pairs: 37.376 → 17.221 s (2.170×); all nine pairs pooled: 37.764 → 17.367 s (2.174×). These medians describe this machine, not a per-run or installed-editor guarantee.

Paired visible speedups in chronological order: 2.239×, 2.155×, 1.711×, 2.155×, 2.305×, 2.247×, 2.076×, 2.111×, 2.116×.
- Visible range, stock → opt-in: median 37.764 → 17.367 s; ranges [36.042, 41.651] and [16.698, 22.801] s.
- Full-frame range, stock → opt-in: median 37.758 → 17.345 s; ranges [36.033, 41.634] and [16.692, 22.797] s.
- Peak RSS through cache capture, stock → opt-in: median 1835.223 → 1797.555 MiB; ranges [1808.000, 1872.676] and [1749.465, 1815.723] MiB.
- CPU through the frame, stock → opt-in: median 46.590 → 29.870 CPU-s; ranges [44.510, 53.000] and [27.420, 53.800] CPU-s.

### Final Marketplace staging boundary

`package-marketplace.mts` applies a second minifier after `build-webview.mts --release`. Its CAD scripts do not have the same bytes as that first build. We separately sampled the **actual final staged scripts** through production Chat/Stage, under the same test file/cache host. Three predeclared SO101 Stage pairs; the other surfaces/fixtures are one-pair smoke checks, **not stable speed estimates**. [Every final-stage run](step-group-workers-final-stage.csv). After packaging, a test-only name alias resolves the exact foundation bytes as `chat-ui.js` for the external test harness. First-time network download of the stock WASM was not timed. These are not measurements inside an installed editor.

| Final staged surface | n / arm | First visible, stock → opt-in (s) | Full submit (s) | Speedup, visible | Lifetime RSS (MiB) | CPU to frame (CPU-s) |
|---|---:|---:|---:|---:|---:|---:|
| SO101 / Stage | 3 | 36.132 → 17.253 | 36.117 → 17.242 | 2.094× | 1,816.8 → 1,810.7 | 43.22 → 28.97 |
| SO101 / Chat | 1 | 50.101 → 23.912 | 50.095 → 23.893 | 2.095× | 1,828.3 → 1,916.3 | 68.70 → 37.13 |
| Voron / Stage | 1 | 27.137 → 19.548 | 27.129 → 19.539 | 1.388× | 1,029.7 → 949.8 | 36.75 → 26.78 |
| as1 / Stage | 1 | 2.008 → 2.024 | 2.003 → 2.008 | 0.992× | 552.2 → 555.5 | 4.01 → 4.08 |

Final-staged SO101 Stage gate: **not met** (2.094× visible, 2.095× full). Median lifetime RSS change: -0.3% (within the 10% limit). All complete scene hashes matched.

To replay this boundary, use separate external `--stage` directories on the two checkouts following `docs/publishing.md`. Set `CLANKER_WEBVIEW_OUT` to each resulting `chat/media`; in an independent test copy, alias its `webview-bundle.js` as `chat-ui.js` for the external test harness. Pass the staged candidate’s `chat/media/vendor/occt-fast` as `$PAIR_OR_EMPTY` and an empty string on stock. Keep stock asset availability the same for both arms. Never mix those rows with the single-pass build.

Both arms ran the repository’s staging, bundling and final minification code offline with no native controller binary. Their staged CAD files were hashed; the stock ones also matched the ordinary packager’s staging output byte-for-byte. The external VSIX zipper was not run to completion. Verified ZIP archives: 0 of 2; no installed editor or hardware GPU was tested.
