'use strict';

const { execFile } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const MAX_BYTES = 1024 * 1024;
const RECIPIENT = /^age1[023456789acdefghjklmnpqrstuvwxyz]{58}$/;
const HEADER = Buffer.from('age-encryption.org/v1\n');

async function findAge() {
  const systemPaths = process.platform === 'win32' ? [] : ['/usr/bin/age', '/usr/local/bin/age', '/opt/homebrew/bin/age'];
  const dirs = (process.env.PATH || process.env.Path || '').split(path.delimiter);
  const name = process.platform === 'win32' ? 'age.exe' : 'age';
  const candidates = dirs.map(entry => entry.replace(/^"|"$/g, '')).filter(path.isAbsolute).map(dir => path.join(dir, name));
  let fallback = null;
  for (const candidate of new Set([...systemPaths, ...candidates])) {
    try {
      const file = await fs.realpath(candidate);
      if (!(await fs.stat(file)).isFile()) continue;
      await fs.access(file, fs.constants.X_OK);
      if (systemPaths.includes(candidate) && path.basename(file) === 'age'
        && await systemProtected(candidate) && await systemProtected(file)) {
        return { file, systemProtected: true };
      }
      fallback ??= { file, systemProtected: false };
    } catch { /* try the next directory */ }
  }
  return fallback;
}

async function systemProtected(file) {
  for (let entry = file; ; entry = path.dirname(entry)) {
    const stat = await fs.stat(entry);
    if (stat.uid !== 0 || (stat.mode & 0o022)) return false;
    if (path.dirname(entry) === entry) return true;
  }
}

function encrypt(age, recipient, bytes, signal) {
  return new Promise((resolve, reject) => {
    const child = execFile(age, ['-r', recipient], {
      cwd: os.homedir(), encoding: 'buffer', maxBuffer: MAX_BYTES + 65536,
      windowsHide: true, timeout: 10000, signal,
      env: process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {},
    }, (error, output) => {
      if (error || !output.subarray(0, HEADER.length).equals(HEADER)) {
        return reject(new Error('Secure transfer encryption failed.', { cause: error?.code }));
      }
      resolve(output);
    });
    // age can decline an invalid recipient before it reads stdin.
    child.stdin.on('error', () => {});
    child.stdin.end(bytes);
  });
}

function isAgeDestination(file) {
  return typeof file === 'string' && path.isAbsolute(file) && path.extname(file) === '.age'
    && (process.platform !== 'win32' || !path.basename(file).includes(':'));
}

async function saveSecureTransfer({ age, file, recipient, text, signal }) {
  if (!isAgeDestination(file)) return 'Choose a new file with the .age extension.';
  if (typeof recipient !== 'string' || !RECIPIENT.test(recipient)) return 'Enter a native age public key starting with age1.';
  if (typeof text !== 'string' || !text.length) return 'Enter the text you want to encrypt.';
  if (Buffer.byteLength(text) > MAX_BYTES) return 'Secure transfers are limited to 1 MiB.';

  const plain = Buffer.from(text);
  let temporary;
  try {
    const ciphertext = await encrypt(age, recipient, plain, signal);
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
    if (error?.cause === 1) return 'Encryption failed. Check the recipient’s age public key.';
    return 'Could not save the encrypted file. Check age and choose a writable destination on a local disk.';
  } finally {
    plain.fill(0);
    if (temporary) await fs.unlink(temporary).catch(() => {});
  }
}

module.exports = { MAX_BYTES, RECIPIENT, findAge, isAgeDestination, saveSecureTransfer };
