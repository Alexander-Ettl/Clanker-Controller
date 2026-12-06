# Hybrid workflow: Onshape and the agent, 50/50

## Folder layout

```
my-features/
  onshape.json          committed: document, workspace, studio links (no secrets)
  .onshape/state.json   git-ignored: last-seen hashes for conflict detection
  fs/<Studio>.fs        one file per Feature Studio
  FEATURES.md           per feature: parameters, expected results, test Part Studio id, known limits
```
Keep this in a normal Git repo under `~/dev` (not a cloud-synced folder). Commit after each working push.

## Protocol

1. **Before the agent edits:** `onshape-fs status`. If it says "Onshape has newer edits", `pull` first. A CONFLICT means both sides changed: `diff`, merge by hand, then push.
2. **While the agent works,** the user can keep using Onshape for sketches, parts and assemblies. Avoid editing the same Feature Studio at the same time; if the user wants to change code in Onshape, they say so, the agent pulls, and the roles swap.
3. **After a push,** the agent tells the user what to try in Onshape: which feature to insert, which inputs, what result is expected.
4. **The user reports:** works, or the error text or a screenshot. The agent changes the code and pushes again.
5. **Release:** the user creates a version in Onshape and publishes it (not possible through the API). The agent writes release notes from `git log`.

## Who writes what

- Code in the studio: the agent by default, the user by exception.
- Parameters' names, labels and defaults: agree them with the user in the spec; they become the feature's public interface and are hard to rename after other documents use the feature.
- Geometry decisions (what the feature should create): the user, based on how they design in Onshape.

## Offline and rate limits

Each studio is one API call to read and one to write. Pull the studios you need, not the whole document, when the document is large. The CLI waits and retries when Onshape rate-limits (HTTP 429); API calls count against the account's annual quota.

## Troubleshooting

| Message | Meaning |
|---|---|
| `No Onshape API keys` | Set `ONSHAPE_ACCESS_KEY` and `ONSHAPE_SECRET_KEY` or write `~/.config/onshape/credentials.json` |
| `401` | Wrong or expired keys, or keys lack the read and write document scopes |
| `403` | The account has no write access to this document or workspace |
| `404` | Wrong document, workspace or element id; run `list` |
| `Only workspaces can be written to` | The URL was a version or microversion; use the workspace URL |
| `Onshape has edits made since your last pull` | Exit code 3; see the protocol above |
| `lint errors` | Exit code 6; fix the listed problems |
| Zero feature specs after a push | Onshape did not accept the file; open the studio in Onshape for the error, or use the MCP server |
| Enterprise account | Set `ONSHAPE_BASE_URL` (for example `https://yourcompany.onshape.com`) before `init` |

## Security

- API keys go in the environment or `~/.config/onshape/credentials.json` with mode 600; the CLI warns about loose permissions.
- The CLI sends keys only to the Onshape host in `onshape.json`. Do not point it at a host you do not trust.
- Do not paste keys into chat, issues, logs or commit messages.
- Treat the keys as full access to the user's Onshape documents. Create them with the narrowest scopes that allow reading and writing documents.
