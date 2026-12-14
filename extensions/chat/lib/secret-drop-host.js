// @ts-check
'use strict';

// Host-side message & IPC glue for SECRET-01 · Secret Drop.
// Keeps extension.js additions minimal while enforcing zero secret transit to webviews or logs.

const path = require('node:path');
const {
  listSecrets,
  revokeSecret,
  getAuditLog,
  runWithSecret,
  formatSafeChatReference,
} = require('./secret-drop');

/**
 * Builds the non-secret state snapshot pushed to Settings → Safety & Privacy → Secret Drop.
 * @param {{ sessionDir: string | null | undefined, auditLimit?: number }} opts
 */
function buildSecretDropState({ sessionDir, auditLimit = 40 }) {
  return {
    type: 'secretDropState',
    secrets: listSecrets({ sessionDir }),
    audit: getAuditLog({ sessionDir, limit: auditLimit }),
  };
}

/**
 * Handles Settings webview messages (`secretDropList`, `secretDropRevoke`).
 * @param {{
 *   secrets: any,
 *   webview: { postMessage: (msg: any) => any },
 *   broadcast?: (msg: any) => void,
 *   sessionDir: string | null | undefined,
 *   message: Record<string, any>,
 * }} ctx
 * @returns {Promise<boolean>}
 */
async function handleSecretDropMessage({ secrets, webview, broadcast, sessionDir, message }) {
  const type = message?.type;
  const requestId = typeof message?.requestId === 'string' ? message.requestId.slice(0, 64) : undefined;
  /** @param {Record<string, any>} payload */
  const push = (payload) => {
    if (typeof broadcast === 'function') broadcast(payload);
    else webview.postMessage(payload);
  };

  switch (type) {
    case 'secretDropList': {
      webview.postMessage({ ...buildSecretDropState({ sessionDir }), ...(requestId ? { requestId } : {}) });
      return true;
    }

    case 'secretDropRevoke': {
      const name = String(message?.name || '').trim();
      try {
        const res = await revokeSecret({
          secrets,
          sessionDir,
          name,
          onAudit: (entry) => push({ type: 'secretDropAudit', entry }),
        });
        push({
          ...buildSecretDropState({ sessionDir }),
          revokedName: res.name,
          ...(requestId ? { requestId } : {}),
        });
      } catch (error) {
        webview.postMessage({
          type: 'secretDropError',
          error: error instanceof Error ? error.message : 'Could not revoke secret.',
          ...(requestId ? { requestId } : {}),
        });
      }
      return true;
    }

    default:
      return false;
  }
}

/**
 * Handles `secret.list` and `secret.run` operations from the local authenticated `clanker-ctl` IPC server.
 * @param {{
 *   op: string,
 *   params: Record<string, any>,
 *   ctx: Record<string, any>,
 *   vscode: any,
 *   secrets: any,
 *   sessionDir: string,
 *   defaultCwd?: string,
 *   onAudit?: (entry: any) => void,
 *   onStateChanged?: () => void,
 * }} opts
 */
async function handleSecretCtlOp({
  op,
  params,
  ctx,
  vscode,
  secrets,
  sessionDir,
  defaultCwd,
  onAudit,
  onStateChanged,
}) {
  if (op === 'secret.list') {
    const items = listSecrets({ sessionDir });
    return {
      secrets: items.map((m) => ({
        name: m.name,
        ...(m.description ? { description: m.description } : {}),
        useCount: m.useCount,
        ...(m.lastUsedAt ? { lastUsedAt: m.lastUsedAt } : {}),
      })),
    };
  }

  if (op === 'secret.run') {
    if (vscode?.workspace?.isTrusted === false) {
      throw new Error('Secret Drop is disabled in an untrusted workspace (Restricted Mode).');
    }
    const name = String(params?.name || '').trim();
    const argv = Array.isArray(params?.argv) ? params.argv.map(String) : [];
    const cwd = params?.cwd ? path.resolve(String(params.cwd)) : (defaultCwd || process.cwd());
    const timeoutMs = params?.timeoutMs ? Number(params.timeoutMs) : undefined;

    const result = await runWithSecret({
      secrets,
      sessionDir,
      name,
      argv,
      cwd,
      timeoutMs,
      chatId: typeof ctx?.chatId === 'string' ? ctx.chatId : undefined,
      approve: async ({ name: secretName, command, cwd: runCwd }) => {
        const allowLabel = 'Allow once';
        const pick = await vscode.window.showWarningMessage(
          `Allow agent to run a command with secret "${secretName}"?`,
          {
            modal: true,
            detail: `Command: ${command}\nDirectory: ${runCwd}\n\nThe secret is injected only into this process's environment and scrubbed from output. An approved command could still send it over the network.`,
          },
          allowLabel,
        );
        return pick === allowLabel;
      },
      onAudit: (entry) => {
        try { onAudit?.(entry); } catch { /* ignore */ }
      },
    });
    try { onStateChanged?.(); } catch { /* ignore */ }
    return result;
  }

  throw new Error(`Unknown secret operation "${op}".`);
}

module.exports = {
  buildSecretDropState,
  handleSecretDropMessage,
  handleSecretCtlOp,
  formatSafeChatReference,
};
