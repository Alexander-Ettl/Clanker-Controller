# Settings file

Clanker's settings (every `aiChatPanel.*` setting from [package.json](../extensions/chat/package.json)) also live in one plain JSON file, kept in step with the editor's settings. Code: [`lib/settings-file.js`](../extensions/chat/lib/settings-file.js), wiring in `extension.js`, UI in Settings → Developer → **Settings file**.

- **Where:** `clanker-settings.json` in the session folder (`…/clanker-controller-data/session/`), next to `clanker-settings.schema.json`, which gives the editor completion and checks.
- **Settings → file:** any change in Settings or `settings.json` rewrites the file within a moment.
- **File → settings:** saving the file applies it at once. Running chats and agents read the live editor settings, so nothing restarts. A partial file is fine; it is filled out again afterwards. `null` resets a key to its default.
- **Mistakes:** the whole file is checked first (JSON syntax, unknown keys, types, allowed values, ranges). One mistake and nothing changes; the Settings row names the problem, and a file with a typo is left alone until you fix it.
- **Export / Edit / Import:** Export saves a copy anywhere, Edit opens the live file in the editor, Import checks and applies a file you pick. The row's status line says what changed.
- **Agents:** the system prompt tells every agent the file's path, so an agent that recognises a complaint a setting already fixes can edit the value directly.
- **Held back:** `permissionMode` and `verifyCommand` grant power (they set what agents may run), so a silent edit of the file never changes them; only Settings or an explicit Import does. The file is rewritten to show the value really in force.

Not in the file: secrets and API keys (they stay in the editor's secret storage), and data that has its own store (chat history, composer pins, `routing-config.json`).
