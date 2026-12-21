import fs from 'node:fs';
import path from 'node:path';
import { COMPONENT_GROUPS } from '../apps/atlas/component-specimens.ts';
import type { Variant } from '../apps/atlas/component-variants.ts';

const directory = path.resolve(import.meta.dirname, '../apps/atlas/variants');
const specimens = new Map(COMPONENT_GROUPS.flatMap(g => g.items.map(s => [s.id, s] as const)));

// One snapshot for local review and Worker assets. Never import or execute a contribution.
export function readVariants(base = directory) {
  const variants: Variant[] = [];
  const errors: string[] = [];
  const entries = (dir: string) => fs.readdirSync(dir, { withFileTypes: true })
    .filter(e => !e.name.startsWith('.')).sort((a,b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  if (!fs.existsSync(base)) return { variants, errors };
  for (const folder of entries(base)) {
    const id = folder.name;
    if (id === 'README.md') continue;
    if (!folder.isDirectory() || !specimens.has(id)) {
      errors.push(id + ': expected a component ID directory');
      continue;
    }
    const names = new Set<string>();
    for (const file of entries(path.join(base, id))) {
      const key = id + '/' + file.name;
      try {
        const match = /^([a-z0-9]+(?:-[a-z0-9]+)*)\.(css|html)$/.exec(file.name);
        if (!match || !file.isFile()) throw Error('expected a regular file named design-name.css or design-name.html');
        const [,name,format] = match;
        if (names.has(name)) throw Error('duplicate design name');
        const source = fs.readFileSync(path.join(base, key), 'utf8').trim();
        if (!source) throw Error('empty design');
        if (format === 'html' && /<\s*\/?(?:html|head|body|script|meta|base|link|iframe|object|embed|form)\b|\son\w+\s*=/i.test(source)) {
          throw Error('use a static HTML fragment with inline styles');
        }
        if (/@import\b|url\(\s*['"]?(?:https?:|\/\/)|\b(?:src|href)\s*=\s*['"]?(?:https?:|\/\/)/i.test(source)) {
          throw Error('keep the preview self-contained');
        }
        names.add(name);
        variants.push({ id, file: file.name, source });
      } catch (error) {
        errors.push(key + ': ' + (error as Error).message);
      }
    }
  }
  return { variants, errors };
}

if (import.meta.main) {
  const { variants, errors } = readVariants();
  let last = '', n = 0;
  for (const {id,file} of variants) {
    if (id !== last) { last = id; n = 0; }
    console.log(specimens.get(id)!.callSign + ' · Variant ' + (++n) + ' · ' + id + '/' + file);
  }
  for (const error of errors) console.error(error);
  if (errors.length) process.exitCode = 1;
}
