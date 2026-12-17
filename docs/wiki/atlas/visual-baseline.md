# Atlas visual baseline

The local Atlas shows the public checkout’s chat renderer using invented examples. Use it to compare the same screen in dark and light without changing the product.

## Open the Atlas

Install the checkout’s locked dependencies, then run `npm run ui:atlas`. Open the local address it prints. Choose a screen, use the theme switch, and narrow the pane to check wrapping and reachability.

## Capture a comparison

With Playwright Chromium installed, run `npm run capture:atlas` from the checkout. The command writes a local gallery, contact sheet and capture manifest under `out/ui-review/atlas-baseline/`. Open the generated gallery to see the representative pair for each workflow and expand Companion captures for additional states.

The manifest groups related states under one workflow. The same turn at detail levels 1–5, a narrow copy of a layout, and related preview types belong together. Add a companion capture before adding a new workflow group.

## What this checks

The runner uses synthetic examples, both themes, narrow viewport widths where relevant, and the renderer from the checkout. It checks visible bounds and reports failures. This is a review baseline, not a claim that every variation or installed editor was tested.
