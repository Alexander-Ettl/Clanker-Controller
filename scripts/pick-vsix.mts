// Chooses the package a runner has to install. "The first file" is not good enough: a release holds one VSIX per platform plus the
// universal one, and `ai-chat-panel-0.6.5-linux-x64.vsix` sorts before the others on every system.
import fs from 'node:fs';
import path from 'node:path';

const NAME = /^ai-chat-panel-(\d+\.\d+\.\d+(?:-beta\.\d+)?)(?:-((?:linux|win32|darwin|alpine)-\w+))?\.vsix$/;

export interface PickedVsix { file: string; target: string | null }

/** `source` is a VSIX or a folder of them. The platform's own package wins, then the universal one; anything else is an error. */
export function pickVsix(source: string, platform: string = process.platform, arch: string = process.arch): PickedVsix {
  const want = `${platform}-${arch}`, folder = fs.statSync(source).isDirectory();
  const found = (folder ? fs.readdirSync(source).map((name) => path.join(source, name)) : [source])
    .flatMap((file) => { const m = NAME.exec(path.basename(file)); return m ? [{ file, version: m[1], target: m[2] || null }] : []; });
  if (!found.length) throw new Error(`No ai-chat-panel VSIX in ${source}.`);
  const versions = new Set(found.map((f) => f.version));
  if (versions.size > 1) throw new Error(`${source} holds several versions (${[...versions].join(', ')}). Keep one.`);
  const pick = found.find((f) => f.target === want) || found.find((f) => f.target === null);
  if (!pick) throw new Error(`No package for ${want}: ${found.map((f) => path.basename(f.file)).join(', ')}.`);
  return { file: pick.file, target: pick.target };
}
