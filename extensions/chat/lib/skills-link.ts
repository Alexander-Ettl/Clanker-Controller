// @ts-check
'use strict';

// Makes the skills bundled with the extension (skills/*/SKILL.md) visible to every agent CLI on this machine, so Claude Code,
// Codex, Antigravity, Copilot and Grok all know `clanker-ui-blocks`, `clanker-orchestrate` and the rest without a manual step.
// Each skill is linked into ~/.agents/skills and the `skills` folder of every agent home that exists.
//
// Safe by design: an existing entry is never replaced, except a link that dangles (its target is gone). A marketplace install
// changes the extension folder on every update and a test editor's temporary install disappears, so a dangling link to a
// bundled skill is how a stale one looks. A skill already present in ~/.agents/skills (managed by another tool) is left alone.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { skillHomes } = require('./skills-catalog.ts');
const { extensionRoot } = require('./paths.ts');

/** @param {string} file */
function lstat(file) {
  try { return fs.lstatSync(file); } catch { return null; }
}

/**
 * @param {{ bundledDir?: string, home?: string, env?: NodeJS.ProcessEnv, dryRun?: boolean, log?: (line: string) => void }} [options]
 * @returns {{ linked: string[], repaired: string[], kept: string[] }}
 */
function linkBundledSkills({ bundledDir = path.join(extensionRoot(), 'skills'), home = os.homedir(), env = process.env, dryRun = false, log = () => {} }: { bundledDir?: string; home?: string; env?: NodeJS.ProcessEnv; dryRun?: boolean; log?: (line: string) => void } = {}) {
  const result = { linked: [], repaired: [], kept: [] };
  let bundled;
  try { bundled = fs.realpathSync(bundledDir); } catch { return result; }
  const shared = path.join(home, '.agents', 'skills');
  const targets = [...new Set([shared, ...Object.values(skillHomes(home, env)).filter((dir) => fs.existsSync(dir)).map((dir) => path.join(dir, 'skills'))])];

  for (const entry of fs.readdirSync(bundled, { withFileTypes: true })) {
    if (!entry.isDirectory() || !fs.existsSync(path.join(bundled, entry.name, 'SKILL.md'))) continue;
    const source = path.join(bundled, entry.name);
    const managed = path.join(shared, entry.name);
    // Someone else (for example dev-sync) owns this skill in the shared folder: do not shadow it anywhere.
    if (lstat(managed) && fs.existsSync(managed) && !isOurLink(managed, bundled)) { result.kept.push(managed); log(`managed ${managed}`); continue; }
    for (const dir of targets) {
      const link = path.join(dir, entry.name);
      const existing = lstat(link);
      let repair = false;
      if (existing) {
        if (fs.existsSync(link)) { result.kept.push(link); continue; } // a real folder, or a link that works: never replaced
        if (!existing.isSymbolicLink()) { result.kept.push(link); continue; }
        repair = true;
      }
      try {
        if (!dryRun) {
          fs.mkdirSync(dir, { recursive: true });
          if (repair) fs.rmSync(link, { force: true });
          fs.symlinkSync(source, link, process.platform === 'win32' ? 'junction' : 'dir');
        }
        (repair ? result.repaired : result.linked).push(link);
        log(`${repair ? 'repaired' : 'linked'} ${link}`);
      } catch (error) {
        log(`could not link ${link}: ${/** @type {Error} */ (error)?.message || error}`);
      }
    }
  }
  return result;
}

/**
 * The skills of modules follow the module: linked while it is on, gone when it is switched off, removed or replaced by another version.
 * Only links that lead into the modules folder are ever taken away.
 */
function linkModuleSkills({ root, skillDirs, home = os.homedir(), env = process.env, log = () => {} }: { root: string; skillDirs: string[]; home?: string; env?: NodeJS.ProcessEnv; log?: (line: string) => void }): void {
  const wanted = new Set(skillDirs.flatMap((dir) => { try { return fs.readdirSync(dir).map((name: string) => path.join(dir, name)); } catch { return []; } }));
  const inside = path.resolve(root) + path.sep;
  for (const dir of [path.join(home, '.agents', 'skills'), ...Object.values(skillHomes(home, env)).map((agent) => path.join(agent as string, 'skills'))]) {
    let names: string[] = [];
    try { names = fs.readdirSync(dir); } catch { continue; }
    for (const name of names) {
      const link = path.join(dir, name);
      let target = '';
      try { target = path.resolve(dir, fs.readlinkSync(link)); } catch { continue; } // a real folder is not ours
      if (!target.startsWith(inside) || wanted.has(target)) continue;
      try { fs.rmSync(link, { force: true }); log(`removed ${link}`); } catch (error) { log(`could not remove ${link}: ${(error as Error).message}`); }
    }
  }
  for (const bundledDir of skillDirs) linkBundledSkills({ bundledDir, home, env, log });
}

/** @param {string} link @param {string} bundled */
function isOurLink(link, bundled) {
  try { return fs.realpathSync(link).startsWith(bundled + path.sep); } catch { return false; }
}

module.exports = { linkBundledSkills, linkModuleSkills };
