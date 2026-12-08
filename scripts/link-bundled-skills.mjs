#!/usr/bin/env node
// Make the skills bundled with Clanker Controller visible to every agent CLI on this machine.
// Each bundled skill is linked into ~/.agents/skills and the skills folder of Claude Code, Codex, Antigravity, Copilot and Grok.
// A skill that already exists in ~/.agents/skills (for example one managed by dev-sync) is left alone, and agents that are not installed
// (no home folder) are skipped. Existing entries are never replaced. Re-run after moving the extension (a marketplace install changes its folder on every update;
// a linked dev install keeps pointing at this repo).
// Usage: node scripts/link-bundled-skills.mjs [--dry-run]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { skillHomes } = require(path.join(root, 'extensions', 'chat', 'lib', 'skills-catalog.js'));
const dryRun = process.argv.includes('--dry-run');
const home = os.homedir();
const bundled = fs.realpathSync(path.join(root, 'extensions', 'chat', 'skills'));
const shared = path.join(home, '.agents', 'skills');
const targets = [...new Set([shared, ...Object.values(skillHomes(home, process.env)).filter((dir) => fs.existsSync(dir)).map((dir) => path.join(dir, 'skills'))])];

let linked = 0;
for (const entry of fs.readdirSync(bundled, { withFileTypes: true })) {
  if (!entry.isDirectory() || !fs.existsSync(path.join(bundled, entry.name, 'SKILL.md'))) continue;
  if (fs.existsSync(path.join(shared, entry.name))) { console.log(`managed ${path.join(shared, entry.name)} (skipped)`); continue; }
  for (const dir of targets) {
    const link = path.join(dir, entry.name);
    let existing = null;
    try { existing = fs.lstatSync(link); } catch { /* absent */ }
    if (existing) {
      let target = '';
      try { target = fs.realpathSync(link); } catch { /* dangling */ }
      console.log(`${target === path.join(bundled, entry.name) ? 'ok     ' : 'exists '} ${link}`);
      continue;
    }
    console.log(`${dryRun ? 'would  ' : 'link   '} ${link}`);
    if (dryRun) continue;
    fs.mkdirSync(dir, { recursive: true });
    fs.symlinkSync(path.join(bundled, entry.name), link, process.platform === 'win32' ? 'junction' : 'dir');
    linked += 1;
  }
}
console.log(dryRun ? 'dry run: nothing changed' : `${linked} link(s) created`);
