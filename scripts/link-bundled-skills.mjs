#!/usr/bin/env node
// Make the skills bundled with Clanker Controller visible to every agent CLI on this machine.
// The extension does this itself at every start (extensions/chat/lib/skills-link.js, turn off with
// `aiChatPanel.linkBundledSkills`); this script does the same by hand, for example before the editor has ever run.
// Usage: node scripts/link-bundled-skills.mjs [--dry-run]
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { linkBundledSkills } = require(path.join(root, 'extensions', 'chat', 'lib', 'skills-link.js'));
const dryRun = process.argv.includes('--dry-run');
const { linked, repaired, kept } = linkBundledSkills({ bundledDir: path.join(root, 'extensions', 'chat', 'skills'), dryRun, log: (line) => console.log(line) });
console.log(dryRun ? 'dry run: nothing changed' : `${linked.length} linked, ${repaired.length} repaired, ${kept.length} left alone`);
