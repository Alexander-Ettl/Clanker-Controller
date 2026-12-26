// Keep the TypeScript toolchain outside the synced checkout:
//   npm.cmd install --prefix C:\Dev\tools\ts typescript@5 @types/node@22 @types/vscode@1.90   (Linux: npm install --prefix ~/dev/tools/ts ...)
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tools = process.env.TS_TOOLS || path.join(process.platform === 'win32' ? 'C:/Dev' : path.join(os.homedir(), 'dev'), 'tools', 'ts');
const tsc = path.join(tools, 'node_modules', 'typescript', 'bin', 'tsc');
if (!fs.existsSync(tsc)) {
  const strict = Boolean(process.env.CI || process.env.TS_TOOLS);
  const msg = `typecheck ${strict ? 'failed' : 'skipped'}: TypeScript is not installed at ${tools} (see the header of scripts/typecheck.mts).`;
  console[strict ? 'error' : 'log'](msg);
  process.exit(strict ? 1 : 0);
}
const configs = [
  { label: 'host', file: path.join(root, 'tsconfig.json'), extraArgs: ['--typeRoots', path.join(tools, 'node_modules', '@types')] },
  { label: 'host-lib', file: path.join(root, 'tsconfig.host-lib.json'), extraArgs: ['--typeRoots', path.join(tools, 'node_modules', '@types')] },
  { label: 'host-migrated', file: path.join(root, 'tsconfig.host-migrated.json'), extraArgs: ['--typeRoots', path.join(tools, 'node_modules', '@types')] },
  { label: 'modules', file: path.join(root, 'tsconfig.modules.json'), extraArgs: ['--typeRoots', path.join(tools, 'node_modules', '@types')] },
  { label: 'extension', file: path.join(root, 'tsconfig.extension.json'), extraArgs: ['--typeRoots', path.join(tools, 'node_modules', '@types')] },
  { label: 'webview', file: path.join(root, 'extensions', 'chat', 'webview-src', 'tsconfig.json'), extraArgs: [] },
  { label: 'webview-scripts', file: path.join(root, 'extensions', 'chat', 'webview-src', 'tsconfig.scripts.json'), extraArgs: [] },
  { label: 'atlas', file: path.join(root, 'apps', 'atlas', 'tsconfig.json'), extraArgs: [] },
  { label: 'hub-web', file: path.join(root, 'apps', 'hub-web', 'tsconfig.json'), extraArgs: [] },
];
for (const cfg of configs) {
  if (!fs.existsSync(cfg.file)) {
    console.error(`typecheck failed: missing ${path.relative(root, cfg.file)}`);
    process.exit(1);
  }
  const run = spawnSync(process.execPath, [tsc, '-p', cfg.file, ...cfg.extraArgs], { cwd: root, stdio: 'inherit' });
  if ((run.status ?? 1) !== 0) process.exit(run.status ?? 1);
}
process.exit(0);
