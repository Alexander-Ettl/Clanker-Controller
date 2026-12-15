'use strict';

// Isolated VS Code WebviewPanel for SECRET-01 · Secret Drop.
// Mirrors secure-transfer-panel.js: strict CSP, discarded on close/hide, zero secret transit through chat webview.

const { randomBytes } = require('node:crypto');
const {
  MAX_SECRET_BYTES,
  RESERVED_ENV_NAMES,
  RESERVED_ENV_PREFIXES,
  SECRET_NAME_RE,
  setSecret,
} = require('./secret-drop.ts');

const TITLE = 'Secret Drop';
let open = false;

function escapeHtml(text) {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Opens the isolated Secret Drop panel.
 * Secret values go directly from this panel to VS Code SecretStorage and never touch the chat webview.
 * @param {any} vscode
 * @param {any} column
 * @param {{
 *   secrets: any,
 *   sessionDir: string,
 *   allowInsertRef?: boolean,
 *   defaultInsertRef?: boolean,
 *   onSaved?: (info: { meta: any, insertRef: boolean }) => void,
 * }} options
 */
async function openSecretDrop(vscode, column, options: Record<string, any> = {}) {
  if (open) return;
  if (!options?.secrets || typeof options.secrets.store !== 'function') {
    void vscode.window.showErrorMessage('VS Code SecretStorage is unavailable in this window.');
    return;
  }
  open = true;
  let panel;
  try {
    const allowInsertRef = options.allowInsertRef !== false;
    const defaultInsertRef = allowInsertRef && options.defaultInsertRef !== false;
    panel = vscode.window.createWebviewPanel('clankerSecretDrop', TITLE, column, {
      enableScripts: true,
      localResourceRoots: [],
    });
    const lifetime = new AbortController();
    let saving = false;
    panel.onDidDispose(() => {
      lifetime.abort();
      open = false;
    });
    panel.onDidChangeViewState(({ webviewPanel }) => {
      if (!webviewPanel.visible) panel.dispose();
    });
    panel.webview.onDidReceiveMessage(async (message) => {
      if (lifetime.signal.aborted || !panel.active || saving) return;
      if (message?.type === 'cancel') {
        panel.dispose();
        return;
      }
      if (message?.type !== 'save') return;
      saving = true;
      try {
        const meta = await setSecret({
          secrets: options.secrets,
          sessionDir: options.sessionDir,
          name: String(message.name || '').trim().toUpperCase(),
          value: typeof message.value === 'string' ? message.value : '',
          description: typeof message.description === 'string' ? message.description : '',
        });
        if (lifetime.signal.aborted) return;
        const insertRef = allowInsertRef && message.insertRef === true;
        panel.dispose();
        try {
          options.onSaved?.({ meta, insertRef });
        } catch { /* ignore */ }
        void vscode.window.showInformationMessage(`Secret "${meta.name}" stored in Secret Drop.`);
      } catch (error) {
        if (lifetime.signal.aborted) return;
        saving = false;
        void panel.webview.postMessage({
          type: 'failed',
          text: error instanceof Error ? error.message : 'Could not store the secret.',
        });
      }
    });
    panel.webview.html = renderSecretDrop({ allowInsertRef, defaultInsertRef });
  } catch {
    panel?.dispose();
    void vscode.window.showErrorMessage('Could not open Secret Drop.');
  } finally {
    if (!panel) open = false;
  }
}

/**
 * Renders the self-contained, strict-CSP HTML for the isolated Secret Drop panel.
 * @param {{ allowInsertRef?: boolean, defaultInsertRef?: boolean }} [options]
 */
function renderSecretDrop(options: Record<string, any> = {}) {
  const nonce = randomBytes(18).toString('base64');
  const allowInsertRef = options.allowInsertRef !== false;
  const defaultInsertRef = allowInsertRef && options.defaultInsertRef !== false;
  const reservedJson = JSON.stringify([...RESERVED_ENV_NAMES]);
  const reservedPrefixJson = JSON.stringify([...RESERVED_ENV_PREFIXES]);
  const insertRow = allowInsertRef
    ? `<label class="check" for="insertRef"><input id="insertRef" type="checkbox"${defaultInsertRef ? ' checked' : ''}><span>Insert safe name reference into chat composer (never the value)</span></label>`
    : '';

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; form-action 'none'; base-uri 'none'">
<title>${escapeHtml(TITLE)}</title>
<style nonce="${nonce}">
  * { box-sizing: border-box; }
  body { margin: 0; padding: 18px; color: var(--vscode-editor-foreground, #eef1f7); background: var(--vscode-editor-background, #14161c); font: 13px/1.5 var(--vscode-font-family, system-ui); }
  main { max-width: 492px; margin: min(5vh, 30px) auto; padding: clamp(16px, 5vw, 26px); border: 1px solid var(--vscode-widget-border, #383d4a); border-radius: 22px; background: var(--vscode-editorWidget-background, #1d2029); box-shadow: 0 12px 30px #0002; }
  header { display: flex; align-items: center; gap: 12px; }
  header svg { flex: 0 0 34px; width: 34px; height: 34px; padding: 8px; border: 1px solid var(--vscode-widget-border, #444b5d); border-radius: 11px; color: var(--vscode-textLink-foreground, #b4c9ff); }
  h1 { margin: 0; font-size: 19px; line-height: 1.25; letter-spacing: -.025em; }
  p { color: var(--vscode-descriptionForeground, #adb5c8); margin: 0; }
  label { display: block; margin-top: 14px; margin-bottom: 4px; font-weight: 600; }
  input[type=text], input[type=password] { display: block; width: 100%; padding: 8px 10px; color: var(--vscode-input-foreground, #eef1f7); background: var(--vscode-input-background, #151820); border: 1px solid var(--vscode-input-border, #3c4353); border-radius: 8px; font: inherit; }
  #name { font-family: var(--vscode-editor-font-family, monospace); letter-spacing: .02em; }
  .help { margin-top: 5px; font-size: 11px; }
  .help.is-error { color: var(--vscode-errorForeground, #ffadad); }
  .help.is-ok { color: var(--vscode-testing-iconPassed, #73d98b); }
  .check { display: flex; align-items: flex-start; gap: 8px; margin-top: 14px; font-weight: 400; color: var(--vscode-descriptionForeground, #adb5c8); cursor: pointer; }
  .check input { margin-top: 3px; accent-color: var(--vscode-button-background, #b4c9ff); }
  .notice { margin-top: 14px; padding: 10px 12px; border-radius: 10px; border: 1px solid var(--vscode-widget-border, #383d4a); font-size: 11.5px; color: var(--vscode-descriptionForeground, #adb5c8); }
  .notice code { font-family: var(--vscode-editor-font-family, monospace); color: var(--vscode-editor-foreground, #eef1f7); }
  footer { display: flex; justify-content: flex-end; gap: 8px; margin-top: 18px; }
  button { padding: 7px 12px; font: inherit; font-weight: 600; cursor: pointer; border: 1px solid var(--vscode-widget-border, #3c4353); border-radius: 8px; color: var(--vscode-button-secondaryForeground, #eef1f7); background: var(--vscode-button-secondaryBackground, #292e3a); }
  button:hover { background: var(--vscode-button-secondaryHoverBackground, #373e4e); }
  button[type=submit] { color: var(--vscode-button-foreground, #141c30); background: var(--vscode-button-background, #b4c9ff); }
  button[type=submit]:hover { background: var(--vscode-button-hoverBackground, #c2d3ff); }
  button:disabled { opacity: .6; cursor: default; }
  :focus-visible { outline: 2px solid var(--vscode-focusBorder, #a5bfff); outline-offset: 2px; }
  #status { color: var(--vscode-errorForeground, #ffadad); margin-top: 8px; font-size: 12px; }
  #status:empty { margin: 0; }
</style></head>
<body><main>
  <header>
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="5.5" cy="10.5" r="2.5"/><path d="m7.3 8.7 6.2-6.2M11 5l1.8 1.8M9.5 6.5l1.5 1.5"/></svg>
    <div><h1>${escapeHtml(TITLE)}</h1><p>Stored in your OS keychain, never in chat.</p></div>
  </header>
  <form autocomplete="off" novalidate>
    <label for="name">Secret name</label>
    <input id="name" type="text" maxlength="64" placeholder="WINDOWS_VM_PW" aria-describedby="name-help" required spellcheck="false" autocomplete="off" autocorrect="off" autocapitalize="characters">
    <p id="name-help" class="help">Uppercase env var name (A-Z, 0-9, _). Agents see only this name.</p>
    <label for="description">Purpose / note <span style="font-weight:400;opacity:.75">(optional)</span></label>
    <input id="description" type="text" maxlength="160" placeholder="Local Windows VM login or staging token" spellcheck="false" autocomplete="off">
    <label for="secret">Secret value</label>
    <input id="secret" type="password" placeholder="Paste password, API key, or token" required spellcheck="false" autocomplete="new-password" autocorrect="off" autocapitalize="off">
    ${insertRow}
    <div class="notice">Agents run commands via <code>clanker-secret run NAME -- &lt;cmd&gt;</code>. You must approve every run in the editor, and output is scrubbed before reaching the model.</div>
    <p id="status" role="status"></p>
    <footer><button type="button" id="cancel">Cancel</button><button type="submit" id="save" disabled>Save secret</button></footer>
  </form>
</main>
<script nonce="${nonce}">
  const vscode = acquireVsCodeApi();
  const NAME_RE = /${SECRET_NAME_RE.source}/;
  const RESERVED = new Set(${reservedJson});
  const RESERVED_PREFIXES = ${reservedPrefixJson};
  const MAX_BYTES = ${MAX_SECRET_BYTES};

  const form = document.querySelector('form');
  const nameInput = document.getElementById('name');
  const descInput = document.getElementById('description');
  const secretInput = document.getElementById('secret');
  const insertRefInput = document.getElementById('insertRef');
  const nameHelp = document.getElementById('name-help');
  const status = document.getElementById('status');
  const saveBtn = document.getElementById('save');
  const cancelBtn = document.getElementById('cancel');

  const isReserved = (n) => RESERVED.has(n) || RESERVED_PREFIXES.some((p) => n.startsWith(p));

  const validate = () => {
    const raw = nameInput.value;
    const upper = raw.toUpperCase().replace(/[\\s-]+/g, '_');
    if (upper !== raw) {
      const pos = nameInput.selectionStart;
      nameInput.value = upper;
      if (typeof pos === 'number') nameInput.setSelectionRange(pos, pos);
    }
    const name = nameInput.value.trim();
    let nameOk = false;
    if (!name) {
      nameHelp.textContent = 'Uppercase env var name (A-Z, 0-9, _). Agents see only this name.';
      nameHelp.className = 'help';
    } else if (!NAME_RE.test(name)) {
      nameHelp.textContent = 'Use 2-64 characters of A-Z, 0-9, and _, starting with A-Z (e.g. WINDOWS_VM_PW).';
      nameHelp.className = 'help is-error';
    } else if (isReserved(name)) {
      nameHelp.textContent = '"' + name + '" is a reserved system variable and cannot be used.';
      nameHelp.className = 'help is-error';
    } else {
      nameHelp.textContent = 'Valid secret name. Available to approved runs as $' + name + '.';
      nameHelp.className = 'help is-ok';
      nameOk = true;
    }
    saveBtn.disabled = !(nameOk && secretInput.value.length > 0);
    return nameOk;
  };

  nameInput.addEventListener('input', validate);
  secretInput.addEventListener('input', validate);
  nameInput.focus();

  cancelBtn.addEventListener('click', (event) => {
    if (!event.isTrusted) return;
    secretInput.value = '';
    form.reset();
    status.textContent = '';
    vscode.postMessage({ type: 'cancel' });
  });

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!event.isTrusted || saveBtn.disabled) return;
    if (!validate()) { nameInput.focus(); return; }
    const val = secretInput.value;
    if (!val) { status.textContent = 'Enter a secret value.'; secretInput.focus(); return; }
    if (val.length > MAX_BYTES || new TextEncoder().encode(val).length > MAX_BYTES) {
      status.textContent = 'Secret values are limited to 64 KiB.';
      secretInput.focus();
      return;
    }
    const payload = {
      type: 'save',
      name: nameInput.value.trim(),
      description: descInput.value.trim(),
      value: val,
      insertRef: Boolean(insertRefInput && insertRefInput.checked),
    };
    secretInput.value = '';
    nameInput.disabled = descInput.disabled = secretInput.disabled = saveBtn.disabled = cancelBtn.disabled = true;
    if (insertRefInput) insertRefInput.disabled = true;
    saveBtn.textContent = 'Saving…';
    status.textContent = '';
    vscode.postMessage(payload);
  });

  window.addEventListener('message', ({ data }) => {
    if (data?.type !== 'failed') return;
    nameInput.disabled = descInput.disabled = secretInput.disabled = cancelBtn.disabled = false;
    if (insertRefInput) insertRefInput.disabled = false;
    saveBtn.textContent = 'Save secret';
    status.textContent = data.text || 'Could not save secret.';
    validate();
    secretInput.focus();
  });

  window.addEventListener('pagehide', () => {
    secretInput.value = '';
    form.reset();
  });
</script></body></html>`;
}

module.exports = { openSecretDrop, renderSecretDrop };
