# Atlas redesign round

Alexander walks the Atlas component map and says what he likes and dislikes. One coordinating agent records it, splits the work into at most 10 lanes and sends each lane to Dot, which runs one GPT Astra agent per lane. **Every** component comes back with at least six read-only design variants, organised as family-wide directions that Atlas can switch for a whole family in one click. Alexander stars his favorites, and only then does anything change in the product.

Tooling: `node scripts/atlas-redesign.mts sync|status|plan|briefs|dispatch|audit`. Variant contract: [../variants/README.md](../variants/README.md).

## 1. Capture (coordinator, during the review)

Record everything in [feedback.md](feedback.md), one row per component, as Alexander talks.

- Resolve every call sign in a batch with `node scripts/atlas-callsigns.mts "<his words>"`. If he names a component without its call sign, match it on the component title. If a match is ambiguous, ask him.
- **Verdict.** Use `redesign` when he dislikes it, `tweak` when it's mostly fine apart from a named problem, and `keep` when he likes it. Leave it empty until he has said something. A later statement overrides an earlier one, and the two are merged in "Alexander said".
- **Alexander said** keeps his words, trimmed of filler but not reworded. **Direction** is the coordinator's one-line brief, written so that an agent who never heard him can act on it.
- Statements about many components ("too much glass everywhere") go under **Cross-cutting** as bullets. Every lane receives them.
- Add icon rows (`Acorn 4`, …) to **Icons** by hand when he names an icon. They reach the lanes as context. Icons are not variant targets.
- After each batch, run `node scripts/atlas-redesign.mts status` to track coverage.

## 2. Families and directions

Each map section is a **family**. A **direction** is one design system for a family: one filename (e.g. `fb-quiet-strip`) present in every member's folder. In Atlas, the arrows in the cluster header switch the whole family to a direction; each card's own arrows still move independently.

| Prefix | Per family | Basis |
|---|---|---|
| `fb-` | 2 | His feedback: fix what he said about the family and each member. |
| `mono-` | 1 | About 95% monochrome. Colour only for provider marks and the cloud icon. |
| `v1-` | 2 | Product philosophy and V1 plan ([v1-strategy](../../../docs/v1-strategy.md), [Dynamic Island spec](../../../docs/dynamic-island-composer-spec.md), [intelligent UI](../../../docs/intelligent-ui.md), Liquid Glass rules in `AGENTS.md`), so agents may connect threads he didn't state. |
| `x-` | 1 | Experimental. Ignore the current structure and pursue one bold idea. |

The prefixes sort the picker in that order. Each file's first line carries `basis` and a one-sentence `idea`. Members can also get extra one-off files for a specific idea. Every lane uses the **2D Visual Design** skill, attached to each task from the private `dev-sync` repo, and the **Clanker UI** skill (`.agents/skills/clanker-ui/SKILL.md`). `DIRECTIONS` in the script is the single source for this table.

## 3. Plan

`plan [--lanes 10]` assigns whole families to lanes. When splitting lowers the busiest lane, it splits a large family into its `fb+mono` and `v1+x` halves. One agent therefore always designs a given direction across every member of its family. The split depends only on family sizes, not on review progress. `--family "<title>"` plans a single family, for example as a pilot. Already-sent families and halves are recorded in `_work/atlas-redesign/sent.json`, and later plans skip them.

## 4. Dispatch

1. `briefs` writes `_work/atlas-redesign/lane-NN.md` and `plan.json`, and stages the 2D skill as an attachment. Read at least one brief before sending.
2. **Preflight.** Confirm that Dot is connected (`~/.clanker/clanker-ctl people list`) and that permission mode is Full Access. Commit the variant system and the ledger first, with Alexander's OK, so every lane starts from the same base commit. Dot asked for this on 2026-12-21. An uncommitted snapshot also works, but its delivery is unverified.
3. **Pilot, then waves.** Dot runs at most about 6 workers beside its coordinator, fewer when other work is active. Send a pilot first: `dispatch --family "Errors and recovery" --lanes 2 --only 1 --send`. The pilot's first update reports Node, Chromium and Atlas availability in the Astra sandbox. Fix any gap in later briefs, then send the remaining lanes in waves of 3–4 (`dispatch --send --only 1,2,3`; plans exclude whatever was already sent). Without `--send`, the command prints a dry run. Each sent brief and its follower log are kept as `_work/atlas-redesign/sent-<time>-lane-NN.{md,log}`, and the bridge lands each patch even if its follower exits.
4. **Auto-apply.** Dot applies a patch only after the owner approves that exact task and snapshot; otherwise it stays review-only. Record the model that actually ran each lane (Dot's default is `gpt-6.2-astra` xhigh; `gpt-6.3-astra` failed to start on 2026-12-21).
5. Answer Dot's questions in People. A lane may only add files under its own `apps/atlas/variants/<id>/` folders, so parallel patches cannot collide.

## 5. Collect and verify (coordinator, once for the batch)

`audit` checks, for each family, that every direction exists on every member. Then run `node scripts/atlas-variants.mts`, `npm run test:atlas` and `ATLAS_EVIDENCE_OUT=out/ui-review/atlas-variants node extensions/chat/test/atlas-variants.mts`, and look at the dark and light captures. Send a lane that falls short or renders broken back with `--only N` and a short follow-up. Deploy to Cloudflare (`npm run sync:dashboard -- --deploy`) only when Alexander asks.

## 6. Pick

Alexander pages through the variants in `/atlas/#style`, stars one per component and clicks **Copy picks**. Implementing those picks in `extensions/chat` is a separate, normal change with its own PR. Losing drafts are removed by deleting their files.
