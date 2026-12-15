// @ts-check
'use strict';

// Host-side message handler for Secure Text Transfer settings: saved public-key recipients,
// one-time in-memory X25519 keypair generation, and in-memory `.age` file decryption.
// Security invariant: private keys and decrypted plaintext are never logged, persisted, or written to disk.

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { generateIdentity, decryptWithIdentity } = require('./age-x25519.ts');
const { MAX_BYTES, isAgeDestination } = require('./secure-transfer.ts');
const recipientsStore = require('./secure-recipients.ts');

const MAX_CIPHERTEXT_BYTES = MAX_BYTES + 128 * 1024;
const CACHE_TTL_MS = 10 * 60 * 1000;

/**
 * @typedef {{ bytes: Buffer, fileName: string, createdAt: number }} CachedCiphertext
 */

/** @param {Map<string, CachedCiphertext> | undefined} cache @param {string} [token] */
function clearDecryptCache(cache, token?: string) {
  if (!cache) return;
  if (token) {
    const entry = cache.get(token);
    if (entry) {
      entry.bytes.fill(0);
      cache.delete(token);
    }
    return;
  }
  for (const entry of cache.values()) entry.bytes.fill(0);
  cache.clear();
}

/** @param {Map<string, CachedCiphertext>} cache */
function pruneExpired(cache) {
  const now = Date.now();
  for (const [token, entry] of cache.entries()) {
    if (now - entry.createdAt > CACHE_TTL_MS) {
      entry.bytes.fill(0);
      cache.delete(token);
    }
  }
}

/**
 * Handles all `secureRecipients*`, `secureKeygen`, and `secureDecrypt*` webview messages.
 * @param {{
 *   vscode: any,
 *   webview: { postMessage: (msg: any) => any },
 *   sessionDir: string | null | undefined,
 *   decryptCache: Map<string, CachedCiphertext>,
 *   message: Record<string, any>,
 * }} ctx
 * @returns {Promise<boolean>} True if the message type was handled.
 */
async function handleSecureTransferMessage({ vscode, webview, sessionDir, decryptCache, message }) {
  const type = message?.type;
  const file = recipientsStore.recipientsFile(sessionDir);
  const requestId = typeof message?.requestId === 'string' ? message.requestId.slice(0, 64) : undefined;

  switch (type) {
    case 'secureRecipientsList': {
      webview.postMessage({ type: 'secureRecipientsList', recipients: recipientsStore.list(file) });
      return true;
    }

    case 'secureRecipientsAdd': {
      try {
        const rawName = message.autoName ? recipientsStore.nextAvailableName(file, String(message.name || 'Me')) : message.name;
        const added = recipientsStore.add(file, { name: rawName, recipient: message.recipient });
        webview.postMessage({
          type: 'secureRecipientsList',
          recipients: recipientsStore.list(file),
          added,
          requestId,
        });
      } catch (error) {
        webview.postMessage({
          type: 'secureRecipientsError',
          error: error instanceof Error ? error.message : 'Could not save recipient.',
          requestId,
        });
      }
      return true;
    }

    case 'secureRecipientsRename': {
      try {
        recipientsStore.rename(file, message.id, message.name);
        webview.postMessage({
          type: 'secureRecipientsList',
          recipients: recipientsStore.list(file),
          requestId,
        });
      } catch (error) {
        webview.postMessage({
          type: 'secureRecipientsError',
          error: error instanceof Error ? error.message : 'Could not rename recipient.',
          requestId,
        });
      }
      return true;
    }

    case 'secureRecipientsRemove': {
      recipientsStore.remove(file, message.id);
      webview.postMessage({
        type: 'secureRecipientsList',
        recipients: recipientsStore.list(file),
        requestId,
      });
      return true;
    }

    case 'secureKeygen': {
      try {
        const identity = generateIdentity();
        const suggestedName = recipientsStore.nextAvailableName(file, 'Me');
        webview.postMessage({
          type: 'secureKeygenResult',
          ok: true,
          requestId,
          recipient: identity.recipient,
          secretKey: identity.secretKey,
          suggestedName,
        });
      } catch {
        webview.postMessage({
          type: 'secureKeygenResult',
          ok: false,
          requestId,
          error: 'Could not generate a new age key pair.',
        });
      }
      return true;
    }

    case 'secureDecryptPickFile': {
      if (vscode.env?.remoteName) {
        webview.postMessage({
          type: 'secureDecryptFilePicked',
          ok: false,
          requestId,
          error: 'Opening encrypted files is available in local editor windows.',
        });
        return true;
      }
      try {
        const picked = await vscode.window.showOpenDialog({
          canSelectMany: false,
          canSelectFiles: true,
          canSelectFolders: false,
          filters: { 'Encrypted age file': ['age'] },
          openLabel: 'Select .age file',
        });
        const uri = Array.isArray(picked) ? picked[0] : null;
        if (!uri) {
          webview.postMessage({ type: 'secureDecryptFilePicked', ok: false, cancelled: true, requestId });
          return true;
        }
        const filePath = uri.fsPath;
        if (uri.scheme !== 'file' || !isAgeDestination(filePath)) {
          webview.postMessage({
            type: 'secureDecryptFilePicked',
            ok: false,
            requestId,
            error: 'Choose a local file with the .age extension.',
          });
          return true;
        }
        const stat = await fs.stat(filePath);
        if (!stat.isFile()) {
          webview.postMessage({ type: 'secureDecryptFilePicked', ok: false, requestId, error: 'Choose a regular .age file.' });
          return true;
        }
        if (stat.size === 0 || stat.size > MAX_CIPHERTEXT_BYTES) {
          webview.postMessage({
            type: 'secureDecryptFilePicked',
            ok: false,
            requestId,
            error: stat.size === 0 ? 'This .age file is empty.' : 'This file is too large to open in Secure Text Transfer (limit: 1 MiB).',
          });
          return true;
        }
        const bytes = await fs.readFile(filePath);
        // Keep only the active picked ciphertext in memory; wipe any previous entry.
        clearDecryptCache(decryptCache);
        const token = crypto.randomUUID();
        decryptCache.set(token, { bytes, fileName: path.basename(filePath), createdAt: Date.now() });
        webview.postMessage({
          type: 'secureDecryptFilePicked',
          ok: true,
          requestId,
          token,
          fileName: path.basename(filePath),
          size: bytes.length,
        });
      } catch {
        webview.postMessage({
          type: 'secureDecryptFilePicked',
          ok: false,
          requestId,
          error: 'Could not read the selected .age file.',
        });
      }
      return true;
    }

    case 'secureDecryptRun': {
      pruneExpired(decryptCache);
      const token = typeof message.token === 'string' ? message.token : '';
      const secretKey = typeof message.secretKey === 'string' ? message.secretKey : '';
      const cached = token ? decryptCache.get(token) : null;
      if (!cached) {
        webview.postMessage({
          type: 'secureDecryptResult',
          ok: false,
          requestId,
          error: 'Choose an encrypted .age file first.',
        });
        return true;
      }
      if (!secretKey.trim()) {
        webview.postMessage({
          type: 'secureDecryptResult',
          ok: false,
          requestId,
          error: 'Paste your AGE-SECRET-KEY-1\u2026 private key.',
        });
        return true;
      }
      /** @type {Buffer | null} */
      let plainBuf = null;
      try {
        plainBuf = decryptWithIdentity(cached.bytes, secretKey);
        const plaintext = plainBuf.toString('utf8');
        webview.postMessage({
          type: 'secureDecryptResult',
          ok: true,
          requestId,
          plaintext,
          fileName: cached.fileName,
        });
      } catch (error) {
        const msg = error instanceof Error ? error.message : 'Could not decrypt this file.';
        webview.postMessage({
          type: 'secureDecryptResult',
          ok: false,
          requestId,
          error: msg,
        });
      } finally {
        plainBuf?.fill(0);
      }
      return true;
    }

    case 'secureDecryptClose': {
      clearDecryptCache(decryptCache, typeof message.token === 'string' ? message.token : undefined);
      return true;
    }

    default:
      return false;
  }
}

module.exports = {
  handleSecureTransferMessage,
  clearDecryptCache,
  MAX_CIPHERTEXT_BYTES,
};
