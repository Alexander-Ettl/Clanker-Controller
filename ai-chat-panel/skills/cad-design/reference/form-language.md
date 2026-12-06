# Form language: rules that make a product look designed

Numbers are starting points for consumer-scale products (50 to 300 mm). Scale radii and gaps with size and keep their ratios. Check against the process in `dfm-quick.md`.

## Radius family

Pick one outer radius `R_OUT` for the main body, then derive the rest. A change to one number then moves the whole family.

| Role | Rule |
|---|---|
| Main silhouette corners | `R_OUT`: 8 to 15% of the shortest envelope side for soft products, 2 to 4% for precise/technical ones |
| Inner face of a shell | `R_IN = R_OUT - wall` (never negative; if it would be, raise `R_OUT` or thin the wall) so wall thickness stays constant around a corner |
| Hand-contact edges | `R_EDGE` 1.0 to 2.0 mm minimum; 0.5 mm minimum for anything else the user sees |
| Buttons and knobs | Edge radius about 0.3 x height; top surface slightly concave (finger) or flat |
| Transitions | Nest radii: a smaller radius sitting inside a larger one should share its centre, or differ by a clear ratio (about 2:1), never 1.1:1 |
| Distinct radii in one product | 3 or fewer. More reads as noise |

Fillet and chamfer: fillets look soft and friendly; a 0.5 to 1 mm chamfer reads precise and catches light. Use one of them as the product's edge language, not both.

## Gaps, seams, shadow lines

- One gap width for the whole product, 0.5 to 1.0 mm for printed parts (printer tolerance dominates), 0.2 to 0.5 mm for molded and machined ones.
- A **shadow line** is a deliberate recess (1 to 2 mm wide, 1 to 2 mm deep) at a part boundary. It hides misalignment and gives crisp definition. Use it where two parts meet instead of a flush seam.
- Put the parting line where it is least visible and easiest to make: on a natural edge or the shadow line, never across a grip surface.
- Seams run straight and continue around corners at constant offset.

## Alignment and proportion

- Align centres and edges across features: the button centre on the body centreline, the LED on the same axis as the label, cutouts sharing a baseline.
- Use a base module (for example 4 mm or 5 mm) for sizes and pitches. Dimensions then rhyme.
- Prefer ratios 1:1, 1:2, 2:3, 3:4. The hero feature should be clearly larger than its siblings (at least 2:1) or clearly equal; avoid 1.2:1.
- Visual weight sits low and centred. For a hand tool, place the mass at the grip.
- Keep the stance level: a product on a table needs a stable base wider than its centre-of-mass height.

## Surfaces

- Large flat faces with slight draft or crown (0.5 to 1 degree) look less machine-like than perfectly parallel ones; use only where the process needs draft anyway.
- Keep curvature continuous at tangent joints (G1 minimum). A fillet that ends in a point or an uneven ridge is a defect.
- Texture only where touched (grip) and only one texture per product.
- Do not add vents, slots, ribs or text purely as ornament (Rams 6 and 10). Vents must serve airflow, speaker, or sensor and be sized from the need.

## Details that signal quality

- Screw heads recessed or hidden, or deliberately shown as a pattern with equal spacing.
- Cable exits with strain relief and a soft radius.
- Labels in a recess (0.2 to 0.4 mm deep, 1.0 mm minimum stroke for FDM) or on a flat; never raised text on a curved face.
- Feet or a base chamfer so the product does not scratch the table.
- Light pipes, buttons and ports inset by the same depth.

## Colour, material, finish (CMF)

State finish in the delivery: matte vs gloss, material, one accent colour on the primary action. Neutral base plus one accent beats three colours. The CAD model can carry named faces or bodies for each finish so a renderer can apply them.
