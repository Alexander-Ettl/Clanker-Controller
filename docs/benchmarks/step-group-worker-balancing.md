# Load-balanced STEP workers: final staged payload

**SO101 Stage took 37.717 → 17.430 s (2.164×); the strict 2.17× target was not met.** The six fixed cold pairs also gave 2.165× for full submission and 2.3% lower peak RSS. At the measured stock median, the visible target required 17.381 s; the test missed by 49 ms. Individual pairs ranged from 2.085× to 2.336×. This is stock versus the opt-in build, not a guarantee for every input or editor.

The cap on peak RSS growth passed on this test setup. The Voron and small-file slowdown guards passed. All completed cold opens passed the full exact scene comparison. The environment restarted after the primary and before the control wave finished. The primary measurements below were captured before the restart; its per-run browser JSON was on the ephemeral disk and did not survive. The primary comparison was **not repeated**. The unchanged control wave was rerun and [every recovered control run](step-group-worker-balancing-controls.csv) is retained separately.

![First full visible frame, seconds](step-group-worker-balancing.svg)

| Case | Pairs | First visible (s) | Full submit (s) | Visible speedup | Peak RSS through capture (MiB) | CPU through frame (CPU-s) |
|---|---:|---:|---:|---:|---:|---:|---:|
| SO101 / Stage | 6 | 37.717 → 17.430 | 37.704 → 17.418 | 2.164× | 1,809.7 → 1,768.4 (-2.3%) | 47.59 → 32.18 |
| SO101 / Chat | 3 | 39.076 → 19.031 | 39.058 → 19.023 | 2.053× | 1,873.5 → 1,847.0 (-1.4%) | 51.17 → 35.78 |
| Voron / Stage | 3 | 19.939 → 14.090 | 19.927 → 14.072 | 1.415× | 1,030.7 → 984.7 (-4.5%) | 26.20 → 20.75 |
| as1 / Stage | 3 | 1.244 → 1.225 | 1.227 → 1.136 | 1.016× | 553.0 → 552.5 (-0.1%) | 3.31 → 3.41 |

### What changed

A profiled round-robin run assigned 1.796 / 0.871 / 0.488 / 0.603 summed seconds of SO101 meshing and wire work across the four lanes. Three of the four longest jobs landed in the busiest lane. The importer now prepares the bounded queue, starts the largest packets first, and gives the next packet to whichever lane becomes free. Wire size estimates work; it never determines output order. Each lane accepts one in-flight job. The authority attaches only the complete results, exactly once and in source order. The native kernel, lane count, memory bounds, fallback behavior and geometry are unchanged from the prior candidate.

### Reproduce and limitations

Follow the [round-robin report’s final-stage reproduction steps](step-group-workers.md), using the load-balanced candidate as the opt-in arm. The inputs and JS/WASM kernel hashes are the same. Both candidates were staged locally with the repository’s normal release bundler and final minifier. The test host supplied file/cache replies, and the exact staged JavaScript ran with Linux Chromium and WebGL2/SwiftShader. The end-to-end editor ZIP, Windows, real GPU and a first vendor network download were not tested. First-visible means two animation-frame callbacks after full submission. Peak RSS sums browser processes and can double-count shared pages. Primary order was fixed: stock/Balanced, Balanced/stock, stock/Balanced, Balanced/stock, Balanced/stock, stock/Balanced. Controls used Balanced/stock, stock/Balanced, Balanced/stock. Do not combine the earlier round-robin measurement or pre-final-minification builds into this estimate.
