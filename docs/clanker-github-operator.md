# One-task GitHub publication fallback

This standalone operator tool is separate from the Clanker inbox, Dot, and the extension’s Auto-Apply permission. It targets only public `Alexander-Ettl/Clanker-Controller`, repository ID `1404296145`, using the `Alexander-Ettl` GitHub account. Do not start it from an agent, CI, or a scheduler. The default does not read credentials or write to GitHub.

## Prepare and preflight

Use Node 24 and Git. From a disposable checkout of published `main` and an independently reviewed, committed-free feature change, stage exactly the intended files and produce a canonical patch:

```sh
git diff --cached --binary --full-index --no-ext-diff --no-textconv --no-renames <full-published-main-SHA> -- > reviewed.diff
sha256sum reviewed.diff reviewed.json
node scripts/clanker-github-preflight.mts \
  --manifest reviewed.json --manifest-sha256 <independently-reviewed-manifest-SHA256> --patch reviewed.diff
```

Review the complete manifest and patch before recording their digests. The manifest is a JSON object with these fields:

- `version`: `1`; `repository`: `"Alexander-Ettl/Clanker-Controller"`; `repositoryId`: `1404296145`; `operator`: `"Alexander-Ettl"`.
- `baseSha`: exact 40-character published `main` commit; `branch`: assigned `dots/` plus 24 lowercase hexadecimal characters; `patchSha256`: SHA-256 of the approved patch bytes.
- `allowedFiles`: the exact sorted changed-file set (up to 32 regular UTF-8 repository files). The tool itself sorts the list. An extra or missing file, symlink, executable, binary, workflow path, or noncanonical patch is rejected.
- `issue` and `draftPr`: objects with a reviewed `title` and `body`. Both bodies must contain the same standalone `<!-- clanker-dot:<24-character-branch-id> -->` marker and the exact standalone `aiDisclosure` line, starting `AI assistance: `. Use the actual provider/model only when separately verified. The script does not identify a model or author from a local task. Do not include private paths, credentials, internal links, mentions or automatic issue-closing language.
- `evidence`: `[]` by default. Up to two already-public PNG/GIF crops can be supplied as `{ "url": "...", "sha256": "...", "kind": "png", "inspectedBy": "Alexander-Ettl" }`. A URL must point to the exact approved public base in this repo on `raw.githubusercontent.com`; the tool checks the bytes, it does not inspect the visuals or host anything. Use only separately inspected and approved crops in either body.
- `receipts`: `{}` for a fresh task. A later *dry-run* can review known `headSha`, `issueNumber`, and `prNumber` receipts where applicable. A known PR requires the known issue and non-base head. The existing public draft must match the reviewed creator, exact repo/refs, public base/head, and bodies. Nothing is auto-created or replaced on that path.

The temporary bare Git index uses only the pinned public base and reviewed patch; it does not read the laptop checkout or run hooks, code, tests, deploys or CI. The output shows approved digests, exact feature tree, workflow file inventory and any corroborated public receipts. An unobserved manual issue is **unknown**, not permission to create one.

## Explicit publication for a fresh task only

Only Alexander should use the same command with **both** `--publish --allow-repo-workflows`, from an interactive Unix terminal, after reviewing the workflow side effects. Type the exact repo/assigned ref/base phrase shown with the reviewed issue and PR text. The tool then checks the saved `gh` session actually identifies Alexander and that the destination matches and reports write access; it does not fetch or print a token. Protected branch/ruleset errors can still stop the run.

Publication reserves a private one-shot journal in `~/.clanker-operator-publications/` before any write, creates the assigned ref at the pinned base, creates one feature commit with the [GitHub expected-head argument](https://docs.github.com/en/graphql/reference/commits#createcommitonbranch), then creates one matching issue and one draft PR. Only the exact feature tree/parent and author are accepted; the GitHub operations use fixed transport arguments, never a shell or force push. The script does not modify `main`, tag, change workflows, merge, dispatch Actions or retry repairs. **Opening issues and draft PRs can run the repository’s existing event workflows** (at the pinned original commit, issue triage and pull-request CI). Review those effects before opting in.

GitHub’s [draft PR creation API](https://docs.github.com/en/rest/pulls/pulls#create-a-pull-request) names a base ref, not an atomic expected base SHA. The operator path checks published `main` immediately before and after the draft call and stops if it moved. A stop after any possible write can leave a branch, issue, or draft PR. Inspect the retained receipt and GitHub state before any further action. Do not delete the receipt to retry. The tool never issues a second create after an uncertain result and never tries to delete or undo a remote artifact. It does not merge or claim checks passed.
