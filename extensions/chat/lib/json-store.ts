'use strict';

/**
 * Reading and writing the small JSON files that hold something the user would miss (knowledge bases, sent reports).
 *
 * A damaged file must never read as "empty": the next save would write that over whatever could still be saved. So a
 * damaged file is moved aside (`<name>.corrupt.<time>.json`, as the Rust stores do), the last good copy (`.bak`) takes its
 * place, and the user is told. A file that is there but cannot be read (locked, no rights) is left alone and nothing is
 * written over it.
 */
const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');
const log = require('./log.ts') as { warn: (source: string, ...parts: unknown[]) => void };

type ReadState = 'ok' | 'missing' | 'restored' | 'damaged' | 'unreadable';
interface ReadResult { value: any; state: ReadState }

let tell: (message: string) => void = () => {};
/** The editor shows these; the headless runner only logs them. */
function onRecovery(listener: (message: string) => void): void { tell = listener; }

const said = new Set<string>(); // a store read on every repaint must not repeat itself
function report(message: string): void {
  if (said.has(message)) return;
  said.add(message);
  log.warn('storage', message);
  try { tell(message); } catch { /* the log has it */ }
}

const parse = (file: string, valid: (value: any) => boolean): { value: any } | null => {
  const value = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  return valid(value) ? { value } : null;
};

function swapIn(file: string, body: string): void {
  const part = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(part, body);
  fs.renameSync(part, file);
}

/** `value` is null unless the state is `ok` or `restored`. */
function readJsonStore(file: string, valid: (value: any) => boolean): ReadResult {
  try {
    const found = parse(file, valid);
    if (found) return { value: found.value, state: 'ok' };
  } catch (error: any) {
    if (error?.code === 'ENOENT') return { value: null, state: 'missing' };
    if (error?.code) {
      report(`${path.basename(file)} cannot be read (${error.code}). It is left as it is, and changes to it are not saved until it can be read again.`);
      return { value: null, state: 'unreadable' };
    }
  }
  const { dir, name, ext } = path.parse(file);
  const aside = path.join(dir, `${name}.corrupt.${Date.now()}${ext}`);
  try { fs.renameSync(file, aside); } catch (error: any) {
    if (error?.code === 'ENOENT') return { value: null, state: 'missing' }; // another window was faster
    report(`${path.basename(file)} is damaged and could not be moved aside (${error?.code || error?.message}). Changes to it are not saved.`);
    return { value: null, state: 'unreadable' };
  }
  try {
    const backup = parse(`${file}.bak`, valid);
    if (backup) {
      swapIn(file, fs.readFileSync(`${file}.bak`, 'utf8'));
      report(`${path.basename(file)} was damaged. The last good copy is back in use; the damaged file is kept as ${aside}.`);
      return { value: backup.value, state: 'restored' };
    }
  } catch { /* no usable copy */ }
  report(`${path.basename(file)} was damaged and there is no good copy of it, so its list starts empty. The damaged file is kept as ${aside}.`);
  return { value: null, state: 'damaged' };
}

/** Writes whole or not at all, and keeps what was there as `.bak` when that was good. */
function writeJsonStore(file: string, value: unknown, valid: (value: any) => boolean, indent = 2): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const before = readJsonStore(file, valid);
  if (before.state === 'unreadable') throw new Error(`${path.basename(file)} cannot be read, so nothing was written over it.`);
  if (before.state === 'ok') {
    try { swapIn(`${file}.bak`, fs.readFileSync(file, 'utf8')); } catch (error: any) { log.warn('storage', `No copy of ${path.basename(file)} was kept:`, error?.message || error); }
  }
  swapIn(file, JSON.stringify(value, null, indent));
}

module.exports = { readJsonStore, writeJsonStore, onRecovery };
