'use strict';

const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { decodeRecipient, encryptToRecipient } = require('./age-x25519.ts');

const MAX_BYTES = 1024 * 1024;
const RECIPIENT = /^age1[023456789acdefghjklmnpqrstuvwxyz]{58}$/;

function isAgeDestination(file) {
  return typeof file === 'string' && path.isAbsolute(file) && path.extname(file) === '.age'
    && (process.platform !== 'win32' || !path.basename(file).includes(':'));
}

async function saveSecureTransfer({ file, recipient, text, signal }: Record<string, any>) {
  if (!isAgeDestination(file)) return 'Choose a new file with the .age extension.';
  if (typeof recipient !== 'string' || !RECIPIENT.test(recipient)) return 'Enter a native age public key starting with age1.';
  if (typeof text !== 'string' || !text.length) return 'Enter the text you want to encrypt.';
  if (Buffer.byteLength(text) > MAX_BYTES) return 'Secure transfers are limited to 1 MiB.';

  try { decodeRecipient(recipient); } catch { return 'That is not a valid age public key. Check it for typos.'; }

  const plain = Buffer.from(text);
  let temporary;
  try {
    const ciphertext = encryptToRecipient(recipient, plain);
    const parent = await fs.realpath(path.dirname(file));
    const target = path.join(parent, path.basename(file));
    const staged = path.join(parent, `.clanker-secure-${randomUUID()}.tmp`);
    const handle = await fs.open(staged, 'wx', 0o600);
    temporary = staged;
    try { await handle.writeFile(ciphertext); }
    finally { await handle.close(); }
    signal?.throwIfAborted();
    // Publish the completed ciphertext without following or replacing an existing final entry.
    try { await fs.link(temporary, target); }
    catch (error) {
      if (!['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS'].includes(error.code)) throw error;
      signal?.throwIfAborted();
      await fs.copyFile(temporary, target, fs.constants.COPYFILE_EXCL);
    }
    return null;
  } catch (error) {
    if (error?.code === 'EEXIST') return 'This file already exists. Open a new transfer and choose another name.';
    return 'Could not save the encrypted file. Choose a writable destination on a local disk.';
  } finally {
    plain.fill(0);
    if (temporary) await fs.unlink(temporary).catch(() => {});
  }
}

/**
 * The inline chat box saves to one fixed private folder under the home directory, never to a path the page or an agent chose.
 * @param {{ recipient: string, text: string, home?: string, now?: Date }} input
 * @returns {Promise<{ ok: true, file: string } | { ok: false, error: string }>}
 */
async function saveToTransferFolder({ recipient, text, home = os.homedir(), now = new Date() }) {
  const dir = path.join(home, 'Clanker Secure Transfer');
  try { await fs.mkdir(dir, { recursive: true, mode: 0o700 }); } catch { return { ok: false, error: 'Could not create the Clanker Secure Transfer folder in your home directory.' }; }
  const stamp = now.toISOString().replace(/\..*$/, '').replace(/[-:]/g, '').replace('T', '-');
  const file = path.join(dir, `secure-transfer-${stamp}-${randomUUID().slice(0, 4)}.age`);
  const error = await saveSecureTransfer({ file, recipient, text });
  return error ? { ok: false, error } : { ok: true, file };
}

module.exports = { MAX_BYTES, RECIPIENT, isAgeDestination, saveSecureTransfer, saveToTransferFolder };
