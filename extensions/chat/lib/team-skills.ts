'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOTS = ['skills', '.agents/skills'];
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_ENTRIES = 600;

function reviewTeamSkills(repo) {
  const files = [];
  const roots = [];
  let bytes = 0;
  let entries = 0;
  function scan(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : a.name === b.name ? 0 : 1)) {
      if (++entries > MAX_ENTRIES) throw new Error('This skill tree exceeds the review limit.');
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) { scan(file); continue; }
      if (!entry.isFile()) throw new Error('Team skill files must be regular files. Remove links and special files before review.');
      bytes += fs.statSync(file).size;
      if (bytes > MAX_BYTES) throw new Error('This skill tree exceeds the 2 MiB review limit.');
      const content = fs.readFileSync(file, 'utf8');
      if (/[\u0000\uFFFD]/.test(content)) throw new Error('Team skill files must be readable UTF-8 so their contents can be reviewed.');
      files.push({ name: path.relative(repo, file).split(path.sep).join('/'), content });
    }
  }
  for (const relative of ROOTS) {
    const dir = path.join(repo, relative);
    if (!fs.existsSync(dir)) continue;
    if (fs.realpathSync(dir) !== path.join(fs.realpathSync(repo), relative)) {
      // path.join normalizes the slash in .agents/skills on Windows.
      throw new Error('The team skill directory must be inside the checkout and cannot use symbolic links.');
    }
    const start = files.length;
    scan(dir);
    if (files.slice(start).some(file => file.name.slice(relative.length + 1).split('/').length === 2 && file.name.endsWith('/SKILL.md'))) roots.push(dir);
  }
  const manifest = Object.fromEntries(files.map(({ name, content }) => [name, crypto.createHash('sha256').update(content).digest('hex')]));
  const digest = crypto.createHash('sha256').update(JSON.stringify(manifest)).digest('hex');
  return { roots, files, manifest, digest };
}

function teamSkillsReviewText(review, previousFiles = []) {
  const previous = new Map<string, any>(previousFiles.map(file => [file.name, file.content]));
  const current = new Map<string, any>(review.files.map(file => [file.name, file.content]));
  const changes = [];
  for (const name of [...new Set([...previous.keys(), ...current.keys()])].sort()) {
    const before = previous.get(name);
    const after = current.get(name);
    if (before === after) continue;
    changes.push('', `── ${name} ──`);
    if (before === undefined) { changes.push('Added · see full contents below'); continue; }
    if (after === undefined) { changes.push('Removed'); continue; }
    const oldLines = before.split('\n');
    const newLines = after.split('\n');
    let start = 0;
    while (start < oldLines.length && oldLines[start] === newLines[start]) start++;
    let oldEnd = oldLines.length;
    let newEnd = newLines.length;
    while (oldEnd > start && newEnd > start && oldLines[oldEnd - 1] === newLines[newEnd - 1]) { oldEnd--; newEnd--; }
    changes.push([`Changed at line ${start + 1}`,
      ...oldLines.slice(start, oldEnd).map(line => '- ' + line),
      ...newLines.slice(start, newEnd).map(line => '+ ' + line)].join('\n'));
  }
  return ['Team skills review', '', 'Changes since the last trust decision', ...(changes.length ? changes : ['No changes']),
    '', 'Full file contents', ...review.files.flatMap(({ name, content }) => ['', `── ${name} ──`, content]),
  ].join('\n');
}

module.exports = { reviewTeamSkills, teamSkillsReviewText };
