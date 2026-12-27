// Run the checked-out history reader without installing a daemon or loading VS Code.
import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';

const child = spawnSync('cargo', [
  'run', '--quiet', '--release', '--locked', '--manifest-path', 'core/Cargo.toml',
  '-p', 'clanker-core', '--bin', 'clanker-core', '--', 'history', ...process.argv.slice(2),
], {
  stdio: 'inherit',
  env: { ...process.env, CARGO_TARGET_DIR: process.env.CARGO_TARGET_DIR ||
    join(process.platform === 'win32' ? 'C:\\Dev' : join(homedir(), 'dev'), 'clanker-cargo-target') },
});
if (child.error) console.error(child.error.message);
process.exitCode = child.status ?? 1;
