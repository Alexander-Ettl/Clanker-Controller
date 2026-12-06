# Design review scorecard

Copy this table into the answer (or `DESIGN.md`), fill every row after rendering, and fix before delivering. Evidence is one concrete observation: a view, a number, a feature name. "Looks fine" is not evidence.

| # | Principle | Score 0-2 | Evidence | Fix or follow-up |
|---|---|---|---|---|
| 1 | Innovative | | | |
| 2 | Useful | | | |
| 3 | Aesthetic | | | |
| 4 | Understandable | | | |
| 5 | Unobtrusive | | | |
| 6 | Honest | | | |
| 7 | Long-lasting | | | |
| 8 | Thorough in detail | | | |
| 9 | Environmentally friendly | | | |
| 10 | As little design as possible | | | |
| | **Total /20** | | | |

Pass: total at least 16, no 0, and no 1 on rows 2, 4, 6, 8.

## Checks before scoring

Numeric (from the backend):
- [ ] Watertight, single intended body per part, no stray bodies.
- [ ] Bounding box and mass or volume match the brief.
- [ ] Minimum wall at or above the process minimum (`dfm-quick.md`).
- [ ] Every named parameter has a reason; no magic numbers.
- [ ] Mating parts are in the model and clear (or interfere on purpose).

Visual (from `scripts/review-shots.sh`):
- [ ] Clay front, top, right, iso: silhouette is clean, features align.
- [ ] X-ray: walls look uniform, bosses connected, no trapped voids.
- [ ] Section: wall thickness and joint geometry as intended.
- [ ] Close crop on three edges and one corner: radii consistent, no slivers, no sharp edges where hands go.
- [ ] Thumbnail size: one calm shape and one accent.

Human:
- [ ] Primary action understood from the render alone.
- [ ] Finger and grip checks done (`ergonomics.md`).
- [ ] Assembly order and tool access traced.

## Report format

```
Design: <name>  |  Process: <FDM PETG>  |  Envelope: <W x D x H mm>  |  Mass: <g>
Hero feature: <...>   Radius family: R_OUT <..> / R_IN <..> / R_EDGE <..>   Gap: <..>
Scorecard: <total>/20 (table above)
Not verified: <real print, hand test, mating part measured, ...>
```
