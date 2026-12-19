import fs from 'node:fs';
import path from 'node:path';

export interface AtlasIcon { callSign: string; name: string; group: string; file: string; line: number; svg: string }
export interface AtlasIconCatalog { entries: AtlasIcon[]; dynamicLocations: number }
const pretty = (key: string) => key.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[-_]+/g, ' ').replace(/\b(?:svg|icons?)\b/gi, '').trim().toLowerCase().replace(/^./, c => c.toUpperCase());
const files = (dir: string): string[] => fs.readdirSync(dir, {withFileTypes:true}).flatMap(d => {
  const full = path.join(dir,d.name);
  return d.isDirectory() ? files(full) : /\.tsx?$/.test(d.name) && !d.name.endsWith('.d.ts') ? [full] : [];
});
const sourceGroups: Record<string,string> = {
  'agent-icons':'Provider marks', 'attachment-docs':'Documents & presentations', 'extension':'Composer & shell',
  'main':'Chat & conversation', 'inline-media':'Media player', 'apps-hub':'Apps & connectors',
  'clanker-ui-blocks':'Inline component controls', 'people':'People & agents', 'launcher':'Launcher & sidebar', 'cad-viewer':'CAD viewer', 'github-view':'GitHub',
  'rail-drag':'Navigation & drag', 'attachment-preview':'Attachment viewer', 'attachment-markup':'Markup tools',
};
const field = /(?:["']?([\w-]+)["']?\s*(?::|=)\s*(?:[\w$]+\(\s*)?['"`]?\s*)$/;
const iconGroups = /\bconst\s+([A-Z][A-Z_\d]*(?:ICONS?|SVG|MARKS?|GLYPHS?|LOGOS))\s*(?::[^=\n]+)?=\s*\{([\s\S]*?)^\s*\};/gm;
function safeShape(svg: string): boolean {
  // Accept static graphical markup only. Never export surrounding TS, interpolation or arbitrary SVG content.
  if (!/^<svg\b/i.test(svg) || !/<\/svg>$/.test(svg) || /\$\{|[{}\x60]|\\|(?:href|src)\s*=|\bon\w+\s*=|url\(\s*[^#]|<!|<\?/.test(svg)) return false;
  const tags = svg.match(/<[^<>]+>/g) ?? [];
  if (svg.replace(/<[^<>]+>/g, '').trim()) return false;
  return tags.every(t => /^<\/?(?:svg|g|path|circle|rect|line|polyline|polygon|ellipse|defs|clipPath|mask|linearGradient|radialGradient|stop|filter|feGaussianBlur|feMerge|feMergeNode|feOffset)\b/i.test(t));
}

export function buildAtlasIconCatalog(root: string): AtlasIconCatalog {
  const chat = path.join(root,'extensions/chat'), media = path.join(chat,'media');
  const entries: Omit<AtlasIcon, 'callSign'>[] = [], seen = new Set<string>(); let dynamicLocations = 0;
  function add(name: string, group: string, file: string, line: number, drawing: string) {
    const svg = drawing.replace(/\\(["'])/g, '$1').replace(/<!--[\s\S]*?-->/g,'').trim();
    if (!safeShape(svg)) { dynamicLocations++; return; }
    const key = group + '\0' + name + '\0' + svg;
    if (seen.has(key)) return; seen.add(key); entries.push({name, group, file, line, svg});
  }
  const rel = (filename:string) => path.relative(root, filename).split(path.sep).join('/');
  const sourceFiles = [...files(path.join(chat,'webview-src')), path.join(chat,'extension.ts'), ...files(path.join(chat,'lib','providers')), ...['secret-drop-panel.ts','secure-transfer-panel.ts','stage-manager.ts'].map(f=>path.join(chat,'lib',f))];
  for (const filename of sourceFiles) {
    const source = fs.readFileSync(filename,'utf8'), file = rel(filename), stem = path.basename(filename).replace(/\.tsx?$/,'');
    if (!source.includes('<svg') && stem !== 'clanker-ui-blocks') continue;
    const provider = file.includes('/lib/providers/');
    const group = provider ? 'Provider marks' : sourceGroups[stem] || pretty(stem);
    const registries = [...source.matchAll(iconGroups)].map(m=>({start:m.index!,end:m.index!+m[0].length,name:pretty(m[1])}));
    function record(at:number, drawing:string, explicit?:string) {
      const prefix = source.slice(Math.max(0,at-280), at), line = source.slice(0,at).split('\n').length;
      const registry = registries.find(m=>m.start<=at && at<m.end);
      const htmlControl = /<(?:button|span|div|i)\b([^<>]*)>\s*$/.exec(prefix)?.[1];
      const title = htmlControl?.match(/(?:aria-label|title)="([^"{}`$]+)"/)?.[1];
      const cls = drawing.match(/^<svg\b[^>]*\bclass=["']([^"'{}]+)["']/)?.[1]?.split(' ')[0];
      const contextLabel = prefix.match(/\blabel:\s*'([^']{1,60})'\s*,\s*icon:\s*['"]?$/)?.[1];
      const receiver = prefix.match(/\b([\w$]+)\.innerHTML\s*=\s*['"\x60]?$/)?.[1];
      const name = explicit || (provider ? stem : '') || contextLabel || receiver || prefix.match(field)?.[1] || title || htmlControl?.match(/\bid="([\w-]+)"/)?.[1] || cls;
      add(name ? (pretty(name) || name) : `Glyph · L${line}`, registry?.name && stem==='main' ? `${group} / ${registry.name}` : group, file, line, drawing);
    }
    for (const m of source.matchAll(/<svg\b(?:(?!<svg\b)[\s\S]){1,16000}?<\/svg>/gi)) record(m.index!, m[0]);
    // The Apps hub owns static brand/glyph tuples and the two SVG templates that consume them.
    if (stem === 'apps-hub') for (const registry of ['BRAND','GLYPH']) {
      const varName = registry.toLowerCase();
      const reg = new RegExp('const '+registry+'[^=]*=\\s*\\{([\\s\\S]*?)\\n\\s*\\};').exec(source);
      const tpl = new RegExp('if \\('+varName+'\\) return \\x60(<svg[^\\x60]+</svg>)\\x60').exec(source)?.[1];
      if (!reg || !tpl) continue;
      for (const row of reg[1].matchAll(/(\w+):\s*\['(#[\da-f]+|[\da-f]+)',\s*'([^'\n]+)'\]/gi)) {
        const drawing = tpl.replace(/\$\{(brand|glyph)\[([01])\]\}/g, (_token,_name,i)=>row[2+Number(i)]).replaceAll('${k}',row[1]);
        record(reg.index + reg[0].indexOf(row[0]),drawing,row[1]);
      }
    }
    // Read the native DOM constructor's root attributes; its literal call sites supply the paths.
    if (stem === 'clanker-ui-blocks') {
      const body = source.match(/function svgIcon\(paths\)\s*\{([\s\S]*?)return svg;/)?.[1];
      const attrs = [...(body||'').matchAll(/svg\.setAttribute\('([\w-]+)',\s*'([^']+)'\)/g)].map(m=>`${m[1]}="${m[2]}"`).join(' ');
      if (attrs) for (const m of source.matchAll(/svgIcon\(\[((?:\s*'[^'\n]*'\s*,?)+)\]\)/g)) {
        const paths = [...m[1].matchAll(/'([^']+)'/g)].map(p=>`<path d="${p[1]}"/>`).join('');
        const label = source.slice(Math.max(0,m.index!-140),m.index).match(/(\w+)\.appendChild\(\s*$/)?.[1];
        record(m.index!, `<svg ${attrs}>${paths}</svg>`,label);
      }
    }
    // Match only the project's literal-template constructors and all-static calls; no JS execution.
    for (const m of source.matchAll(/const\s+(\w+)\s*=\s*\(([^)\n]+)\)(?:\s*:\s*string)?\s*=>\s*`(<svg[^\x60\n]+<\/svg>)`/g)) {
      if (!/\$\{\w+\}/.test(m[3])) continue;
      const params = m[2].split(',').map(p=>p.trim().match(/^(\w+)(?:\s*:\s*\w+)?(?:\s*=\s*(\d+))?$/));
      if (params.some(p=>!p)) continue;
      const lit = "(?:'[^'\\n]*'|\\\"[^\\\"\\n]*\\\"|\x60[^\x60\\n]*\x60|\\d+)";
      const calls = new RegExp('\\b'+m[1]+'\\(\\s*('+lit+'(?:\\s*,\\s*'+lit+')*)\\s*\\)', 'g');
      const constants = new Map([...source.matchAll(/\bconst\s+(\w+)\s*=\s*'([^'\n]*)'\s*;/g)].map(v=>[v[1],v[2]]));
      for (const call of source.matchAll(calls)) {
        const args = [...call[1].matchAll(/'([^']*)'|"([^"]*)"|\x60([^\x60]*)\x60|(\d+)/g)].map(v=>{
          const arg = v[1]??v[2]??v[3]??v[4];
          return arg.replace(/\$\{(\w+)\}/g,(token:string,k:string)=>constants.get(k)??token);
        });
        const values = Object.fromEntries(params.map((p,i)=>[p![1],args[i]??p![2]]));
        const drawing = m[3].replace(/\$\{(\w+)\}/g,(token,key)=>values[key]??token);
        record(call.index!, drawing);
      }
    }
  }
  const contextFile = path.join(media,'context-icons.json'), context = fs.readFileSync(contextFile,'utf8');
  for (const [name,svg] of Object.entries(JSON.parse(context) as Record<string,string>)) {
    const line = context.slice(0,context.indexOf(JSON.stringify(name) + ':')).split('\n').length;
    add(pretty(name),'Project & context',rel(contextFile),line,svg);
  }
  for (const file of fs.readdirSync(media).sort()) {
    const filename = path.join(media,file);
    if (file.endsWith('.svg')) add(pretty(path.basename(file,'.svg')),'Extension identity',rel(filename),1,fs.readFileSync(filename,'utf8'));
    if (!file.endsWith('.css')) continue;
    const css = fs.readFileSync(filename,'utf8');
    for (const m of css.matchAll(/url\(\s*(["'])data:image\/svg\+xml,([\s\S]*?)\1\s*\)/g)) {
      const before = css.slice(0,m.index), line = before.split('\n').length;
      const prop = before.match(/([\w-]+)\s*:\s*$/)?.[1] ?? '';
      const selector = before.match(/([^{};]+)\{[^{}]*$/)?.[1].trim().split(/[,\n]/).at(-1)?.trim();
      const name = prop.startsWith('--') ? pretty(prop) : selector?.match(/[.#]([\w-]+)/)?.[1];
      let svg: string; try { svg = decodeURIComponent(m[2]); } catch { continue; }
      add(name ? pretty(name):`Glyph · L${line}`,'CSS controls & cursors',rel(filename),line,svg);
    }
  }
  entries.sort((a,b)=>a.group.localeCompare(b.group,'en')||a.name.localeCompare(b.name,'en')||a.file.localeCompare(b.file,'en')||a.line-b.line);
  // Each row pins a family and up to nine icon names. Append only. Repeated names
  // are variants in source order. Unnamed glyphs must survive line-number changes.
  const rows: Record<string,string[]> = JSON.parse(fs.readFileSync(path.join(root,'apps/atlas/icon-callsigns.json'),'utf8'));
  const signs = new Map<string,string[]>();
  for (const [word,[family,...names]] of Object.entries(rows)) {
    names.forEach((name,index) => {
      const key = family + '\0' + name;
      if (!signs.has(key)) signs.set(key,[]);
      signs.get(key)!.push(word + ' ' + (index + 1));
    });
  }
  const labelled = entries.map(entry => {
    const key = entry.group + '\0' + entry.name.replace(/^Glyph · L\d+$/, 'Glyph');
    const callSign = signs.get(key)?.shift();
    if (!callSign) throw new Error(`Add ${entry.group} / ${entry.name} to apps/atlas/icon-callsigns.json`);
    return {...entry, callSign};
  });
  return { entries: labelled, dynamicLocations };
}
