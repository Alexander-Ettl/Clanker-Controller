# Secret Drop

Secret Drop lets you hand a password, API key, or token to an agent-invoked command without ever placing the secret value into the chat composer, chat history, drafts, logs, or provider requests.

## How it differs from Secure Text Transfer

- **Secret Drop** stores a secret value in VS Code `SecretStorage` (backed by your OS keychain) under `clanker.secretDrop.v1.<NAME>`. The agent sees only the name (for example `WINDOWS_VM_PW`) and requests single-process execution through `clanker-secret run <NAME> -- <command>`, subject to per-use editor approval and output scrubbing.
- **Secure Text Transfer** encrypts a message locally to an `age1…` public key and writes ciphertext to a `.age` file that the agent cannot decrypt.

## Adding a secret

1. Click **+ → Secret Drop…** in the composer, or open **Settings → Safety & Privacy → Secret Drop → Add secret…**.
2. Clanker opens an isolated VS Code WebviewPanel (`clankerSecretDrop`) with a strict Content Security Policy that discards itself on close or tab switch. The secret value never passes through the chat webview. [Isolated panel](../../../extensions/chat/lib/secret-drop-panel.ts#L1-L98)
3. Enter a secret name matching `/^[A-Z][A-Z0-9_]{1,63}$/` (auto-uppercased as you type), an optional short purpose note, and the masked secret value. Reserved system environment variables (`PATH`, `HOME`, `LD_PRELOAD`, `LD_LIBRARY_PATH`, `DYLD_*`, `NODE_OPTIONS`, `PYTHONPATH`, `IFS`, `SHELL`, `USER`, `COMSPEC`, `PATHEXT`) are rejected. [Name validation](../../../extensions/chat/lib/secret-drop.ts#L109-L133)
4. Click **Save secret**. The value is written to VS Code `SecretStorage`, non-secret metadata (`name`, `description`, `createdAt`, `useCount`) is written atomically (`0o600` on POSIX) to `<sessionDir>/secret-drop-meta.json`, and the panel wipes its fields and closes. When opened from the composer, you can optionally insert only the safe reference ``Secret `NAME` stored in Secret Drop (use `clanker-secret run NAME -- <command>`)``. [Vault storage](../../../extensions/chat/lib/secret-drop.ts#L406-L443)

## Running a command with a secret

Clanker publishes the standalone `~/.clanker/clanker-secret` shim (plus `.js` and `.cmd` on Windows) alongside `clanker-ctl` on activation. [CLI bridge](../../../extensions/chat/lib/clanker-secret.ts#L1-L148)

- `clanker-secret list` — prints available secret names (and optional notes) over the authenticated local IPC socket. Secret values are never returned. Agents with the `clanker` MCP tools can also list names via `clanker_inspect` (`target: "secrets"`).
- `clanker-secret run <NAME> [--cwd <dir>] [--timeout <sec>] -- <command...>` — connects to the running Clanker extension host, shows a modal **Allow once** approval dialog displaying the secret name, exact command, and working directory, and—only if you approve—spawns the command directly (`shell: false`) with `env[NAME]` injected solely into that child process.

## Guardrails and known limits

- **Per-use editor approval:** Every run requires clicking **Allow once** in the editor modal. Dismissing or cancelling logs a `denied` audit entry and never spawns the process. Restricted Mode (untrusted workspaces) blocks `secret.run`. [Host approval handler](../../../extensions/chat/lib/secret-drop-host.ts#L79-L136)
- **Output scrubbing:** Before returning `stdout`, `stderr`, or spawn errors to the caller/model, Clanker replaces exact, trimmed, multiline, Base64/Base64url, URL-encoded, and JSON-escaped occurrences of the secret with `[REDACTED:<NAME>]` and passes the text through `share-redact.js` generic secret rules. [Output scrubber](../../../extensions/chat/lib/secret-drop.ts#L341-L403)
- **Revocation and audit log:** Open **Settings → Safety & Privacy → Secret Drop** to view stored secret names, usage counts, last-used times, and the collapsible **Recent audit log** (`approved`, `denied`, `revoked`, `error`), or click **Revoke** to delete a secret from `SecretStorage` immediately. Every run also emits an in-chat audit notice.
- **Known limit:** An approved command receives the real secret value in its process environment and could deliberately exfiltrate it (for example over the network or into a file). Secret Drop narrows exposure by keeping values out of prompts, transcripts, and tool outputs, but always inspect the command shown in the approval dialog before clicking **Allow once**.

## Verification

Unit, CLI IPC, and Playwright dark/light UI coverage live in [secret-drop.test.js](../../../extensions/chat/test/secret-drop.test.ts#L1-L260) and [secret01-ui.mjs](../../../extensions/chat/test/secret01-ui.mts#L1-L122).
