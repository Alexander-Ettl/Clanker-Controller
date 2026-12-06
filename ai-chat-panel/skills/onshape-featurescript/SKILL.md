---
name: onshape-featurescript
description: Use when writing, reviewing, debugging or shipping Onshape FeatureScript - custom features, Feature Studios, feature dialogs and parameters, FeatureScript libraries - or when work should be shared between an AI agent outside Onshape and the user inside Onshape (hybrid CAD). Provides a local-files-plus-Git workflow with a push/pull/diff/lint CLI for Feature Studios, an offline linter for common FeatureScript mistakes, a verified feature template, and notes on Onshape's official FeatureScript MCP server.
author: Clanker Controller
---

# Onshape FeatureScript

FeatureScript is the one place where an AI can write real Onshape CAD logic. This skill makes that loop short and safe: the agent writes `.fs` files in Git, one command syncs them to a Feature Studio, the user tests the feature in Onshape, and neither side overwrites the other.

Design quality (how the result should look, feel and be made) comes from `cad-design`. Use `onshape-featurescript` for the code and the Onshape plumbing.

## Choose the connection

| | A. Official FeatureScript MCP server | B. Local files and `onshape-fs` CLI (this skill) |
|---|---|---|
| What | Onshape Labs server at `https://fs-mcp.labs.onshape.app/mcp`; the agent creates and edits Feature Studios, searches Onshape's FeatureScript docs and tests against a live document | `.fs` files in a Git folder, synced with the REST API through `scripts/onshape-fs.js` |
| Auth | OAuth in the client; enable Onshape Labs and subscribe to the FeatureScript MCP Server in the Onshape App Store | API key pair (read and write documents) from https://dev-portal.onshape.com/keys |
| Best for | Tight loops inside one live document: write, regenerate, read the error, fix | History, review, diff, offline lint, several agents or machines, release discipline |
| Setup | `claude mcp add --transport http onshape https://fs-mcp.labs.onshape.app/mcp`, or add the same URL in the client's MCP settings | `init` once per document (below) |

Use B as the source of truth and A when the user has it connected and wants the agent to iterate against the live regeneration. List the MCP server's tools before relying on them; do not assume names. If both write the same studio, run `onshape-fs pull` before every edit and `status` before every push (the CLI refuses to overwrite newer Onshape edits). Check the Onshape Labs terms and quota before heavy use. Do not enable or add the server without the user's say-so: it needs their Onshape sign-in.

## Hybrid split (50/50)

| The user does, in Onshape | The agent does, in files |
|---|---|
| Sketches, layout, the feature tree, mates and assemblies; the design intent | Feature logic, parameter UI, edge-case checks, helper functions, documentation |
| Inserts the feature in a test Part Studio and tries it on real geometry | Pushes, reads feature status, fixes errors, proposes tests (a list of inputs to try) |
| Looks at the result and reports or sends a screenshot | Turns "it looks wrong here" into a code change and a regression note |
| Publishes the released version (the API cannot publish) | Prepares release notes and the version diff |

Keep one **test Part Studio** per feature with the inputs that matter (thin, large, rotated, edge cases). Its element id goes to `onshape-fs features --partstudio <id>` so the agent can read OK, WARNING or ERROR for each feature after every push. Ask the user for the id once and keep it in `onshape.json` notes or `FEATURES.md`.

## One-time setup

1. Keys: create an API key pair, then set `ONSHAPE_ACCESS_KEY` and `ONSHAPE_SECRET_KEY` in the shell that runs the agent, or write `~/.config/onshape/credentials.json` (`{"accessKey":"...","secretKey":"..."}`, `chmod 600`). Enterprise accounts set `ONSHAPE_BASE_URL`. Never print, log or commit the keys. If they are missing, tell the user exactly this and stop; do not ask them to paste keys into chat.
2. In the project folder: `node <skill>/scripts/onshape-fs.js init "<Onshape workspace URL>"`. Use the document's workspace URL (`.../documents/<id>/w/<id>/...`); versions are read-only. It writes `onshape.json` (commit it) and git-ignores `.onshape/`.
3. `onshape-fs auth`, then `onshape-fs pull --all`. The std library version is recorded from the pulled files so new studios match.

`<skill>` is this folder. Shorten the command with `alias onshape-fs='node <skill>/scripts/onshape-fs.js'`. It needs Node 18 or newer and no packages. `onshape-fs help` lists every command.

## The loop

1. **Spec.** Write inputs (with units and ranges), outputs, what the feature must do when the input is bad, and two or three test cases. Ask the user only for what you cannot infer.
2. **Look before writing.** Search for an existing std function or feature before you build one (`reference/featurescript-essentials.md`, std source in `~/dev/tools/onshape-std` if present, otherwise https://cad.onshape.com/FsDoc/). Reuse std predicates and bounds.
3. **Write.** New studio: `onshape-fs new "<Name>"` (creates it from `templates/feature.fs`, uploads it). Existing: edit `fs/<name>.fs`. Follow the rules below.
4. **Lint.** `onshape-fs lint` (offline). Fix every error and read every warning.
5. **Push.** `onshape-fs push [name]`. It lints, refuses if Onshape has newer edits, uploads, reads back the saved text and prints Onshape's notices and how many feature specs it recognised. Zero specs for a file that defines a feature means Onshape did not accept it; open the studio in Onshape for the real error (the REST API does not return full compiler diagnostics) or use the MCP server.
6. **Verify in Onshape.** `onshape-fs features --partstudio <id>` for the status of each feature; ask the user to insert the feature and try the test cases. Report what you could not check.
7. **Iterate, then commit.** One commit per working change. For a release: the user creates the version in Onshape and publishes it; you provide the notes.

`onshape-fs status` and `diff` show who changed what. If the user edited in Onshape, `pull`, merge, then push. `pull --force` and `push --force` overwrite; use them only when the user says so.

## FeatureScript rules that matter

- First line `FeatureScript <std>;` and `import(path : "onshape/std/common.fs", version : "<std>.0");`. Take `<std>` from the existing studio; do not invent it.
- ASCII only in strings (no degree signs, curly quotes, emoji) or Onshape rejects the file. Write "deg".
- Every `definition.x` used in the body must be declared in the `precondition` (`isLength`, `isInteger`, `isAngle`, `definition.x is boolean`, `definition.x is Query`, an enum). Otherwise: "Could not identify parameter id".
- A UI feature needs `annotation { "Feature Type Name" : "..." }` on `export const f = defineFeature(...)`. Only std annotation keys work; Onshape silently ignores a misspelled key (`onshape-fs lint` flags near misses).
- Every operation gets its own id: `id + "extrude1"`. Reuse inside one branch is an error. In loops use `id + unstableIdComponent(i)`.
- Validate before building and fail with a human message: `throw regenError("Wall must be thinner than half the width.", ["wall"]);` for blocking, `reportFeatureWarning` or `reportFeatureInfo` for advice.
- Units everywhere: `5 * millimeter`, never bare numbers for lengths. Defaults go in the map after the function: `}, { width : 40 * millimeter });`.
- Keep regeneration fast: query once, avoid O(n^2) loops over faces, reuse `evaluateQuery` results.
- Do not use FeatureScript for what a normal feature does: build with std features and boolean ops first, write geometry code only when a loop, a query, or a rule needs it.
- Not supported through the API: publishing versions, `REMEMBER_PREVIOUS_VALUE`, performance profiling. Plan around them.

More patterns (queries, sketches, patterns, booleans, manipulators, editing logic, tables, testing): `reference/featurescript-essentials.md`. The hybrid protocol, setup troubleshooting and release steps: `reference/hybrid-workflow.md`.

## What to report

The files changed (path), the studio link (`onshape-fs url <name>`), lint and push output summary, the test cases the user should try, and anything not verified (compile in Onshape, regeneration on real geometry). Never claim the feature works until the Part Studio status says OK and the result was looked at.
