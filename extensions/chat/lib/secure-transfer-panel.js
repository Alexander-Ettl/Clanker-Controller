'use strict';

const { randomBytes } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { MAX_BYTES, RECIPIENT, findAge, isAgeDestination, saveSecureTransfer } = require('./secure-transfer');

const TITLE = 'Secure Text Transfer';
let open = false;

async function openSecureTransfer(vscode, column) {
  if (open) return;
  if (vscode.env.remoteName) {
    void vscode.window.showInformationMessage('Secure Text Transfer is available in local editor windows.');
    return;
  }
  open = true;
  let panel;
  try {
    const age = await findAge();
    if (!age) {
      void vscode.window.showInformationMessage('Install age, add it to the editor’s PATH, then reopen Secure Text Transfer.');
      return;
    }
    if (!age.systemProtected) {
      const choice = await vscode.window.showWarningMessage('Use this age executable to encrypt your text?', {
        modal: true,
        detail: `${age.file}\n\nChoose Continue if this is your trusted age installation.`,
      }, 'Continue');
      if (choice !== 'Continue') return;
    }
    const destination = await vscode.window.showSaveDialog({
      title: 'Choose a destination for the encrypted text',
      defaultUri: vscode.Uri.file(path.join(os.homedir(), 'secure-transfer.age')),
      filters: { 'Encrypted age file': ['age'] },
      saveLabel: 'Choose destination',
    });
    if (!destination) return;
    const file = destination.fsPath;
    if (destination.scheme !== 'file' || !isAgeDestination(file)) {
      void vscode.window.showErrorMessage('Choose a new local file with the .age extension.');
      return;
    }
    const existing = await fs.lstat(file).catch(error => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
    if (existing) {
      void vscode.window.showErrorMessage('This file already exists. Choose a new name for the encrypted file.');
      return;
    }

    panel = vscode.window.createWebviewPanel('clankerSecureTransfer', TITLE, column, {
      enableScripts: true, localResourceRoots: [],
    });
    const lifetime = new AbortController();
    let saving = false;
    panel.onDidDispose(() => { lifetime.abort(); open = false; });
    panel.onDidChangeViewState(({ webviewPanel }) => { if (!webviewPanel.visible) panel.dispose(); });
    panel.webview.onDidReceiveMessage(async (message) => {
      if (lifetime.signal.aborted || !panel.active || saving) return;
      if (message?.type === 'cancel') { panel.dispose(); return; }
      if (message?.type !== 'save') return;
      saving = true;
      const { recipient, text } = message;
      const error = await saveSecureTransfer({ age: age.file, file, recipient, text, signal: lifetime.signal });
      if (lifetime.signal.aborted) return;
      if (error) {
        saving = false;
        void panel.webview.postMessage({ type: 'failed', text: error });
        return;
      }
      panel.dispose();
      void vscode.window.showInformationMessage('Encrypted text saved.');
    });
    panel.webview.html = renderSecureTransfer(file);
  } catch {
    panel?.dispose();
    void vscode.window.showErrorMessage('Could not open Secure Text Transfer.');
  } finally {
    if (!panel) open = false;
  }
}

function renderSecureTransfer(file) {
  const nonce = randomBytes(18).toString('base64');
  const destination = file.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; form-action 'none'; base-uri 'none'">
<title>${TITLE}</title>
<style nonce="${nonce}">
  * { box-sizing: border-box; }
  body { margin: 0; padding: 18px; color: var(--vscode-editor-foreground, #eef1f7); background: var(--vscode-editor-background, #14161c); font: 13px/1.5 var(--vscode-font-family, system-ui); }
  main { max-width: 485px; margin: min(5vh, 30px) auto; padding: clamp(16px, 5vw, 26px); border: 1px solid var(--vscode-widget-border, #383d4a); border-radius: 22px; background: var(--vscode-editorWidget-background, #1d2029); box-shadow: 0 12px 30px #0002; }
  header { display: flex; align-items: center; gap: 12px; }
  header svg { flex: 0 0 34px; padding: 8px; border: 1px solid var(--vscode-widget-border, #444b5d); border-radius: 11px; color: var(--vscode-textLink-foreground, #b4c9ff); }
  h1 { margin: 0; font-size: 19px; line-height: 1.25; letter-spacing: -.025em; }
  p { color: var(--vscode-descriptionForeground, #adb5c8); margin: 0; }
  .destination { margin-top: 18px; padding: 10px 12px; border-radius: 10px; border: 1px solid var(--vscode-widget-border, #383d4a); }
  .destination span { display: block; color: var(--vscode-descriptionForeground, #adb5c8); font-size: 11px; }
  .destination code { overflow-wrap: anywhere; font-family: var(--vscode-editor-font-family, monospace); }
  label { display: block; margin-top: 14px; margin-bottom: 4px; font-weight: 600; }
  input, textarea { display: block; width: 100%; padding: 8px 10px; color: var(--vscode-input-foreground, #eef1f7); background: var(--vscode-input-background, #151820); border: 1px solid var(--vscode-input-border, #3c4353); border-radius: 8px; font: inherit; }
  textarea { min-height: 82px; resize: vertical; -webkit-text-security: disc; }
  .help { margin-top: 5px; font-size: 11px; }
  footer { display: flex; justify-content: flex-end; gap: 8px; margin-top: 18px; }
  button { padding: 7px 12px; font: inherit; font-weight: 600; cursor: pointer; border: 1px solid var(--vscode-widget-border, #3c4353); border-radius: 8px; color: var(--vscode-button-secondaryForeground, #eef1f7); background: var(--vscode-button-secondaryBackground, #292e3a); }
  button:hover { background: var(--vscode-button-secondaryHoverBackground, #373e4e); }
  button[type=submit] { color: var(--vscode-button-foreground, #141c30); background: var(--vscode-button-background, #b4c9ff); }
  button[type=submit]:hover { background: var(--vscode-button-hoverBackground, #c2d3ff); }
  button:disabled { opacity: .6; cursor: default; }
  :focus-visible { outline: 2px solid var(--vscode-focusBorder, #a5bfff); outline-offset: 2px; }
  #status { color: var(--vscode-errorForeground, #ffadad); margin-top: 8px; }
  #status:empty { margin: 0; }
</style></head>
<body><main>
  <header>
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><rect x="3" y="7" width="10" height="7" rx="1.5"/><path d="M5 7V5a3 3 0 0 1 6 0v2m-3 3v1.5"/></svg>
    <div><h1>${TITLE}</h1><p>Encrypted locally, outside the conversation.</p></div>
  </header>
  <div class="destination"><span>Destination</span><code>${destination}</code></div>
  <form autocomplete="off">
    <label for="recipient">Recipient’s age public key</label>
    <input id="recipient" aria-describedby="key-help" placeholder="age1…" required spellcheck="false" autocapitalize="off">
    <p id="key-help" class="help">Keep the matching private key outside the agent’s environment.</p>
    <label for="secret">Private text</label>
    <textarea id="secret" placeholder="Paste a token or multiline text" required rows="3" spellcheck="false" autocorrect="off" autocapitalize="off"></textarea>
    <p id="status" role="status"></p>
    <footer><button type="button" id="cancel">Cancel</button><button type="submit">Encrypt and save</button></footer>
  </form>
</main>
<script nonce="${nonce}">
  const vscode = acquireVsCodeApi();
  const form = document.querySelector('form');
  const recipient = document.getElementById('recipient');
  const secret = document.getElementById('secret');
  const status = document.getElementById('status');
  const save = form.querySelector('button[type=submit]');
  const cancel = document.getElementById('cancel');
  recipient.focus();
  cancel.addEventListener('click', event => {
    if (!event.isTrusted) return;
    form.reset();
    status.textContent = '';
    vscode.postMessage({ type: 'cancel' });
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (!event.isTrusted || save.disabled) return;
    const key = recipient.value.trim();
    if (!/${RECIPIENT.source}/.test(key)) {
      status.textContent = 'Enter a native age public key starting with age1.';
      recipient.focus();
      return;
    }
    if (secret.value.length > ${MAX_BYTES} || new TextEncoder().encode(secret.value).length > ${MAX_BYTES}) {
      status.textContent = 'Secure transfers are limited to 1 MiB.';
      secret.focus();
      return;
    }
    vscode.postMessage({ type: 'save', recipient: key, text: secret.value });
    recipient.disabled = secret.disabled = save.disabled = cancel.disabled = true;
    save.textContent = 'Encrypting…';
    status.textContent = '';
  });
  window.addEventListener('message', ({ data }) => {
    if (data?.type !== 'failed') return;
    recipient.disabled = secret.disabled = save.disabled = cancel.disabled = false;
    save.textContent = 'Encrypt and save';
    status.textContent = data.text;
    secret.focus();
  });
</script></body></html>`;
}

module.exports = { openSecureTransfer, renderSecureTransfer };
