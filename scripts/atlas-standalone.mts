#!/usr/bin/env node
// Reads and checks the static standalone-app versions in apps/atlas/standalone/sites (see its README).
// Usage: node scripts/atlas-standalone.mts check [slug ...]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const standaloneDir = path.join(root, 'apps', 'atlas', 'standalone');

export const SCREENS = ['home', 'chat', 'files', 'write', 'pdf', 'photo', 'video', 'context', 'agents', 'signature'] as const;
// The order in Atlas: from closest to a plain chat to furthest from it.
export const ORDER = ['quiet', 'lanes', 'bench', 'morning', 'sources', 'page', 'shelf', 'island', 'windows', 'table'];

export interface StandaloneSite {
  slug: string;
  title: string;
  idea: string;
  theme: 'light' | 'dark';
  signature: string;
  notes: Record<string, string>;
  /** Short per-screen summary of what changed in v2 (optional). */
  changes?: Record<string, string>;
  /** Screens that exist, so Atlas can show a version while it is still being built. */
  built: string[];
}

const FRAME = '<script src="../../kit/frame.js" defer></script>';

/** Problems a person would see as a broken page: missing files, dead links, outside resources, extra scripts. */
function checkPage(dir: string, screen: string): string[] {
  const file = path.join(dir, `${screen}.html`);
  if (!fs.existsSync(file)) return [`${screen}.html is missing`];
  const html = fs.readFileSync(file, 'utf8');
  const problems: string[] = [];
  const say = (text: string): void => { problems.push(`${screen}.html: ${text}`); };
  if (!/<html[^>]+lang="en"[^>]*data-theme="(light|dark)"/.test(html)) say('<html> needs lang="en" and data-theme');
  if (!/<title>[^<]+<\/title>/.test(html)) say('no <title>');
  if (!html.includes(FRAME)) say(`needs exactly ${FRAME}`);
  if ((html.match(/<script\b/g) ?? []).length > 1) say('only frame.js may be loaded as a script');
  if (/\son[a-z]+\s*=\s*["']/i.test(html)) say('inline event handler');
  if (/(?:src|href)\s*=\s*["'](?:https?:)?\/\//i.test(html) || /url\(\s*["']?(?:https?:)?\/\//i.test(html)) say('loads something from the internet');
  if (/["'(]data:[^"')]{4096,}/.test(html)) say('data URL over 4 KB');
  const ids = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
  const icons = iconIds();
  for (const [, ref] of html.matchAll(/(?:src|href|poster)\s*=\s*"([^"]+)"/g)) {
    if (!ref || /^(https?:|mailto:|data:)/.test(ref)) continue;
    const [target = '', hash] = ref.split('#');
    if (!target) { if (hash && !ids.has(hash)) say(`link to missing #${hash}`); continue; }
    const clean = target.split('?')[0] ?? '';
    const full = path.resolve(dir, clean);
    if (!full.startsWith(standaloneDir + path.sep)) { say(`${ref} leaves the standalone folder`); continue; }
    if (!fs.existsSync(clean.endsWith('.js') ? full.replace(/\.js$/, '.ts') : full)) say(`missing file ${ref}`);
    if (clean.endsWith('icons.svg') && hash && !icons.has(hash)) say(`no icon named ${hash}`);
  }
  return problems;
}

let iconCache: Set<string> | undefined;
function iconIds(): Set<string> {
  iconCache ??= new Set([...fs.readFileSync(path.join(standaloneDir, 'kit', 'icons.svg'), 'utf8').matchAll(/<symbol id="([^"]+)"/g)].map((m) => m[1] ?? ''));
  return iconCache;
}

/** Every screen has to be reachable by clicking, starting at home.html. */
function unreachable(dir: string, screens: readonly string[]): string[] {
  const seen = new Set(['home']);
  const queue = ['home'];
  for (let next = queue.pop(); next; next = queue.pop()) {
    const file = path.join(dir, `${next}.html`);
    if (!fs.existsSync(file)) continue;
    for (const [, name] of fs.readFileSync(file, 'utf8').matchAll(/href="([a-z]+)\.html(?:[?#][^"]*)?"/g)) {
      if (name && screens.includes(name) && !seen.has(name)) { seen.add(name); queue.push(name); }
    }
  }
  return screens.filter((s) => !seen.has(s)).map((s) => `${s}.html cannot be reached by clicking from home.html`);
}

/** What the brief already says about a version whose site.json is not written yet. */
function fromBrief(slug: string): Pick<StandaloneSite, 'slug' | 'title' | 'idea' | 'theme' | 'signature'> {
  const file = path.join(standaloneDir, 'briefs', `${slug}.md`);
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  return {
    slug,
    title: text.match(/^# (.+)$/m)?.[1] ?? slug,
    idea: text.match(/^\*\*Idea:\*\* (.+)$/m)?.[1] ?? '',
    theme: /^\*\*Native theme:\*\* light/m.test(text) ? 'light' : 'dark',
    signature: text.match(/\*\*Signature screen:\*\* "([^"]+?),?"/)?.[1] ?? '',
  };
}

export function checkSite(slug: string, sitesDir = path.join(standaloneDir, 'sites')): { site?: StandaloneSite; problems: string[] } {
  const dir = path.join(sitesDir, slug);
  const problems: string[] = [];
  // The fit study is a pilot beyond the shared comparison set.
  const screens = fs.existsSync(path.join(dir, 'engineering.html')) ? [...SCREENS, 'engineering'] : SCREENS;
  const built = screens.filter((s) => fs.existsSync(path.join(dir, `${s}.html`)));
  let site: StandaloneSite | undefined;
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(dir, 'site.json'), 'utf8')) as Partial<StandaloneSite>;
    if (!raw.title || !raw.idea || !raw.signature || (raw.theme !== 'light' && raw.theme !== 'dark')) problems.push('site.json needs title, idea, theme and signature');
    const notes = raw.notes ?? {};
    for (const s of screens) if (!notes[s]) problems.push(`site.json has no note for ${s}`);
    const changes = raw.changes && typeof raw.changes === 'object' ? raw.changes : undefined;
    site = { slug, title: raw.title ?? slug, idea: raw.idea ?? '', theme: raw.theme === 'light' ? 'light' : 'dark', signature: raw.signature ?? '', notes, ...(changes ? { changes } : {}), built };
  } catch (error) {
    problems.push(`site.json: ${error instanceof Error ? error.message : String(error)}`);
    if (built.length) site = { ...fromBrief(slug), notes: {}, built };
  }
  const css = path.join(dir, 'site.css');
  if (!fs.existsSync(css)) problems.push('site.css is missing');
  else if (/@import|url\(\s*["']?(?:https?:)?\/\//i.test(fs.readFileSync(css, 'utf8'))) problems.push('site.css loads something from outside');
  for (const s of screens) problems.push(...checkPage(dir, s));
  problems.push(...unreachable(dir, screens));
  return { site, problems };
}

function readSitesFolder(sitesDir: string, prefix = ''): { sites: StandaloneSite[]; errors: string[] } {
  const slugs = fs.existsSync(sitesDir) ? fs.readdirSync(sitesDir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name) : [];
  const rank = (slug: string): number => (ORDER.includes(slug) ? ORDER.indexOf(slug) : ORDER.length);
  slugs.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  const sites: StandaloneSite[] = [];
  const errors: string[] = [];
  for (const slug of slugs) {
    const { site, problems } = checkSite(slug, sitesDir);
    if (site) sites.push(site);
    errors.push(...problems.map((p) => `${prefix}${slug}: ${p}`));
  }
  return { sites, errors };
}

export function readStandalone(sitesDir = path.join(standaloneDir, 'sites')): {
  screens: readonly string[];
  sites: StandaloneSite[];
  sitesV2: StandaloneSite[];
  errors: string[];
} {
  const v1 = readSitesFolder(sitesDir);
  const v2Dir = path.join(path.dirname(sitesDir), 'sites-v2');
  const v2 = fs.existsSync(v2Dir) ? readSitesFolder(v2Dir, 'v2/') : { sites: [], errors: [] };
  return { screens: SCREENS, sites: v1.sites, sitesV2: v2.sites, errors: [...v1.errors, ...v2.errors] };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const rawArgs = process.argv.slice(2).filter((a) => a !== 'check');
  const onlyV2 = rawArgs.includes('--v2');
  const onlyV1 = rawArgs.includes('--v1');
  const slugs = rawArgs.filter((a) => a !== '--v1' && a !== '--v2');
  const v1Dir = path.join(standaloneDir, 'sites');
  const v2Dir = path.join(standaloneDir, 'sites-v2');
  let errors: string[];
  if (slugs.length) {
    const targetDirs: Array<[string, string]> = onlyV2 ? [[v2Dir, 'v2/']] : onlyV1 ? [[v1Dir, '']] : [[v1Dir, ''], ...(fs.existsSync(v2Dir) ? [[v2Dir, 'v2/'] as [string, string]] : [])];
    errors = targetDirs.flatMap(([dir, prefix]) => slugs.flatMap((s) => checkSite(s, dir).problems.map((p) => `${prefix}${s}: ${p}`)));
  } else if (onlyV2) {
    errors = readSitesFolder(v2Dir, 'v2/').errors;
  } else if (onlyV1) {
    errors = readSitesFolder(v1Dir).errors;
  } else {
    errors = readStandalone().errors;
  }
  console.log(errors.length ? errors.join('\n') : 'Standalone versions are complete.');
  process.exitCode = errors.length ? 1 : 0;
}
