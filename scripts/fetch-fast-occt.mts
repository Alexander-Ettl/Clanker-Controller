// Downloads the pinned accelerated STEP kernel (built and attested by .github/workflows/occt-fast-kernel.yml) from its
// `occt-fast-*` prerelease, verifies both files against scripts/patches/occt-fast-artifacts.json and returns the folder.
// The kernel is not rebuilt locally: clang's wasm exception-handling codegen is nondeterministic, so only the CI-built
// bytes match the pins. Fails closed on any mismatch; the stock importer is untouched either way.
//   node scripts/fetch-fast-occt.mts               download + verify, print the cache folder
//   node scripts/fetch-fast-occt.mts --dev-stage   also stage it into extensions/chat for a linked install (gitignored)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { stageFastOcct } from './stage-fast-occt.mts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO = 'Alexander-Ettl/Clanker-Controller';
const FILES = ['occt-import-js.js', 'occt-import-js.wasm', 'OCCT_LGPL_EXCEPTION.txt'];
const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

export type FastOcctPin = { schemaVersion: number; release?: string; jsSha256: string; wasmSha256: string };
export const readPin = (): FastOcctPin => JSON.parse(fs.readFileSync(path.join(root, 'scripts', 'patches', 'occt-fast-artifacts.json'), 'utf8'));

/** Cache outside the checkout and synced folders (AGENTS.md): RUNNER_TEMP in CI, ~/dev/tools or C:\Dev\tools locally. */
export function cacheRoot(): string {
  if (process.env.CLANKER_FAST_OCCT_CACHE) return path.resolve(process.env.CLANKER_FAST_OCCT_CACHE);
  if (process.env.RUNNER_TEMP) return path.join(process.env.RUNNER_TEMP, 'occt-fast');
  const tools = process.platform === 'win32' ? 'C:\\Dev\\tools' : path.join(os.homedir(), 'dev', 'tools');
  return path.join(tools, 'clanker-cache', 'occt-fast');
}

function verified(dir: string, pin: FastOcctPin): boolean {
  try {
    return sha256(fs.readFileSync(path.join(dir, 'occt-import-js.js'))) === pin.jsSha256
      && sha256(fs.readFileSync(path.join(dir, 'occt-import-js.wasm'))) === pin.wasmSha256
      && fs.existsSync(path.join(dir, 'OCCT_LGPL_EXCEPTION.txt'));
  } catch { return false; }
}

/** Returns a folder holding the verified pair, downloading it once. Throws when the pin has no release or bytes differ. */
export async function fetchFastOcct(pin: FastOcctPin = readPin(), fetchImpl: typeof fetch = fetch): Promise<string> {
  if (!pin.release || !/^occt-fast-[0-9a-f]{8}$/.test(pin.release)) throw Error('scripts/patches/occt-fast-artifacts.json names no occt-fast-* release.');
  if (!pin.wasmSha256.startsWith(pin.release.slice('occt-fast-'.length))) throw Error(`Release ${pin.release} does not match the pinned WASM hash.`);
  const dir = path.join(cacheRoot(), pin.release);
  if (verified(dir, pin)) return dir;
  const tmp = `${dir}.part-${process.pid}`;
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp, { recursive: true });
  try {
    for (const name of FILES) {
      const url = `https://github.com/${REPO}/releases/download/${pin.release}/${name}`;
      const response = await fetchImpl(url, { redirect: 'follow', signal: AbortSignal.timeout(120_000) });
      if (!response.ok) throw Error(`Download failed (${response.status}): ${url}`);
      fs.writeFileSync(path.join(tmp, name), Buffer.from(await response.arrayBuffer()));
    }
    if (!verified(tmp, pin)) throw Error(`The ${pin.release} assets do not match the pinned SHA-256. Nothing was staged.`);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.renameSync(tmp, dir);
    return dir;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1])) {
  const dir = await fetchFastOcct();
  console.log(dir);
  if (process.argv.includes('--dev-stage')) {
    const ext = path.join(root, 'extensions', 'chat');
    fs.rmSync(path.join(ext, 'media', 'vendor', 'occt-fast'), { recursive: true, force: true });
    stageFastOcct(dir, ext);
    console.log(`Staged into ${path.join(ext, 'media', 'vendor', 'occt-fast')}; reload the editor to use it.`);
  }
}
