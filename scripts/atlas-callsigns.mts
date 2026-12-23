import { COMPONENT_GROUPS } from '../apps/atlas/component-specimens.ts';
import { buildAtlasIconCatalog } from './atlas-icons.mts';

const numbers = ['zero','one','two','three','four','five','six','seven','eight','nine'];
const aliases = new Map([['alfa','alpha'], ['juliett','juliet'], ['fox trot','foxtrot']]);

// Resolve the entire transcript in order, preserving repeated requests for the same target.
export function resolveCallSigns(text: string, targets: Map<string,string>) {
  const words = new Set([...targets.keys()].map(sign => sign.split(' ')[0].toLowerCase()));
  const pattern = new RegExp(String.raw`\b(${[...words,...aliases.keys()].join('|')})[\s-]*(\d+|${numbers.join('|')})\b`,'gi');
  return Array.from(text.matchAll(pattern), ([,prefix,value]) => {
    const word = aliases.get(prefix.toLowerCase()) ?? prefix.toLowerCase();
    const digit = numbers.indexOf(value.toLowerCase());
    const sign = word[0].toUpperCase()+word.slice(1)+' '+(digit < 0 ? value : digit);
    return {sign, target:targets.get(sign)};
  });
}

if (import.meta.main) {
  const targets = new Map<string,string>();
  for (const group of COMPONENT_GROUPS) for (const s of group.items) {
    targets.set(s.callSign, `${group.title} / ${s.title} · ${s.id} · ${s.state} · ${s.selector}`);
  }
  for (const icon of buildAtlasIconCatalog(import.meta.dirname+'/..').entries) {
    targets.set(icon.callSign, `${icon.group} / ${icon.name} · ${icon.file}:${icon.line}`);
  }
  const matches = resolveCallSigns(process.argv.slice(2).join(' '),targets);
  if (!matches.length) {
    console.error('No Atlas references found. Try node scripts/atlas-callsigns.mts "Make Alpha seven wider and change Echo 1."');
    process.exitCode = 1;
  }
  for (const {sign,target} of matches) {
    console.log(sign+' — '+(target ?? 'Unassigned'));
    if (!target) process.exitCode = 1;
  }
}
