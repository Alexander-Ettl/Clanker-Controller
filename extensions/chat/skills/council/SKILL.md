---
name: council
description: Convene independent Claude, Codex and Gemini reviewers through Clanker Controller when the user asks for a council on code, a plan or a decision.
author: Theo Browne (t3.gg)
source: https://github.com/t3dotgg/tstack
license: MIT
---

# Council

Resolve the question and scope from the user's request. For an implementation audit that includes fixes, address known in-scope issues and run relevant checks before convening the council. For review-only work or a design question, review the supplied state as it stands.

Use the bundled `clanker-load-agent` skill for launch, status and result handling. List the local bridge's models and select a strong high-effort model from each of Claude, Codex and Gemini (preferring the strongest available Gemini High or Pro model for the Gemini seat). Honor named members and effort levels. Report an unavailable member or provider explicitly. Substituting another instance of the same vendor defeats the independent review.

Give each member the same question, constraints, project root and relevant evidence. Put every file the members must read inside that project root (copy outside references into `_work/`): read-only delegates are denied files outside it. Identify the exact diff or document under review, including local changes when relevant. Ask for independent findings with evidence and a recommendation. For code reviews, also request a score out of ten. Assign unique task names per member and round. Start all three before waiting, with explicit project roots and the bridge's default read-only mode.

Read each completed result as it arrives and check consequential claims against the source. Keep the reviewed files stable while delegates are reading them. Honor non-blocking members, excluding late scores. Identify failed or partial reviews when reporting coverage.

Synthesize verified findings, disagreements that affect the decision, and a recommended next step. For an implementation task, apply agreed in-scope fixes and request a fresh round on the revised work. Stop when the material findings are resolved, progress stalls, or the user's budget is reached. Report any remaining disagreement. For advice or review-only work, deliver the synthesis directly.

For code reviews, report one row per model and one score column per review round. Use `no score` for a completed review without a score and label missing reviews separately. If the user authorized updating a PR, place the table under `## Council review` in its description before any model/harness footer. Otherwise include it in the reply.

Adapted from [t3dotgg/tstack Council](https://github.com/t3dotgg/tstack/blob/11e37a74d0a6868c121cd0910ab2b3bd9873b92a/skills/council/SKILL.md) by Theo Browne (t3.gg) under the [MIT license](LICENSE).
