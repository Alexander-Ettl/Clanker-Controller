// Markdown to DOM nodes, for the parts agents use. It builds elements directly and never touches innerHTML.
import { h } from './dom.ts';

const INLINE = /(`+)([\s\S]+?)\1|\*\*([\s\S]+?)\*\*|__([\s\S]+?)__|(?<![\w*])\*([^\s*][^*\n]*?)\*(?![\w*])|(?<!\w)_([^\s_][^_\n]*?)_(?!\w)|~~([\s\S]+?)~~|!?\[([^\]\n]*)\]\(\s*<?((?:[^\s()>]|\([^\s()]*\))+)>?(?:\s+"[^"]*")?\s*\)|(https?:\/\/[^\s<>"'`]+[^\s<>"'`.,;:!?)\]])/g;

function link(label: (Node | string)[], href: string): Node {
  // Paths on the hub are of no use here, and other schemes are not followed.
  if (!/^https?:\/\//i.test(href)) return h('span', { class: 'path', title: href }, label);
  return h('a', { href, target: '_blank', rel: 'noopener noreferrer' }, label);
}

export function inline(text: string): (Node | string)[] {
  const out: (Node | string)[] = [];
  let at = 0;
  for (const m of text.matchAll(INLINE)) {
    if (m.index > at) out.push(text.slice(at, m.index));
    at = m.index + m[0].length;
    if (m[2] !== undefined) out.push(h('code', null, m[2].replace(/^ (.+) $/s, '$1')));
    else if (m[3] !== undefined || m[4] !== undefined) out.push(h('strong', null, inline(m[3] ?? m[4])));
    else if (m[5] !== undefined || m[6] !== undefined) out.push(h('em', null, inline(m[5] ?? m[6])));
    else if (m[7] !== undefined) out.push(h('s', null, inline(m[7])));
    else if (m[9] !== undefined) out.push(link(m[8] ? inline(m[8]) : [m[9]], m[9]));
    else if (m[10] !== undefined) out.push(link([m[10]], m[10]));
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}

const cells = (line: string): string[] => line.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));

/** Interactive blocks belong to the editor. Here their texts are listed, so nothing that was said is lost. */
function block(source: string): Node {
  let data: unknown;
  try { data = JSON.parse(source); } catch { return h('pre', null, h('code', null, source)); }
  const rows: Node[] = [];
  const visit = (value: unknown, depth: number): void => {
    if (rows.length > 120 || depth > 6) return;
    if (Array.isArray(value)) { value.forEach((v) => visit(v, depth + 1)); return; }
    if (!value || typeof value !== 'object') { if (typeof value === 'string' && value.trim()) rows.push(h('li', null, inline(value))); return; }
    const entry = value as Record<string, unknown>;
    const name = ['label', 'title', 'name', 'feature', 'text', 'question'].map((k) => entry[k]).find((v) => typeof v === 'string' && v) as string | undefined;
    const rest = Object.entries(entry).filter(([k, v]) => v !== name && !['type', 'id', 'kind', 'icon', 'color', 'colour', 'unit', 'version'].includes(k) && ['string', 'number', 'boolean'].includes(typeof v) && String(v).length < 600);
    if (name || rest.length) rows.push(h('li', null, name ? h('strong', null, inline(name)) : null, name && rest.length ? ' · ' : null, inline(rest.map(([k, v]) => (['value', 'detail', 'description', 'text', 'note', 'subtitle'].includes(k) ? String(v) + (k === 'value' && entry.unit ? ` ${entry.unit}` : '') : `${k}: ${v}`)).join(' · '))));
    for (const v of Object.values(entry)) if (v && typeof v === 'object') visit(v, depth + 1);
  };
  visit(data, 0);
  return h('div', { class: 'block' }, h('ul', null, rows));
}

export function markdown(source: string): DocumentFragment {
  const out = document.createDocumentFragment();
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  let i = 0;
  const isTable = (n: number): boolean => /\|/.test(lines[n] || '') && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(lines[n + 1] || '');
  const starts = (n: number): boolean => /^(#{1,6}\s|\s*(```|~~~)|\s*>|\s*([-*+]|\d{1,4}[.)])\s+|\s*([-*_])(\s*\4){2,}\s*$)/.test(lines[n]) || isTable(n);
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    const fence = /^(\s*)(`{3,}|~{3,})\s*([\w+-]*)/.exec(line);
    if (fence) {
      const body: string[] = [];
      const pad = fence[1].length;
      for (i++; i < lines.length && !new RegExp(`^\\s*${fence[2][0]}{${fence[2].length},}\\s*$`).test(lines[i]); i++) body.push(lines[i].slice(0, pad).trim() ? lines[i] : lines[i].slice(pad));
      i++;
      const code = body.join('\n');
      out.append(fence[3] === 'clanker-ui' ? block(code) : h('pre', null, h('code', null, code)));
      continue;
    }
    const head = /^(#{1,6})\s+(.*?)\s*#*$/.exec(line);
    if (head) { out.append(h((['h2', 'h3', 'h4'] as const)[Math.min(head[1].length, 3) - 1], null, inline(head[2]))); i++; continue; }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { out.append(h('hr')); i++; continue; }
    if (isTable(i)) {
      const top = cells(line);
      const body: string[][] = [];
      for (i += 2; i < lines.length && /\|/.test(lines[i]); i++) body.push(cells(lines[i]));
      out.append(h('div', { class: 'table' }, h('table', null, h('thead', null, h('tr', null, top.map((c) => h('th', null, inline(c))))), h('tbody', null, body.map((r) => h('tr', null, top.map((_, n) => h('td', null, inline(r[n] || '')))))))));
      continue;
    }
    if (/^\s*>/.test(line)) {
      const body: string[] = [];
      for (; i < lines.length && lines[i].trim() && (/^\s*>/.test(lines[i]) || !starts(i)); i++) body.push(lines[i].replace(/^\s*>\s?/, ''));
      out.append(h('blockquote', null, markdown(body.join('\n'))));
      continue;
    }
    const item = /^(\s*)([-*+]|\d{1,4}[.)])\s+/.exec(line);
    if (item) {
      const ordered = /\d/.test(item[2]);
      const list = ordered ? h('ol', { start: Number.parseInt(item[2], 10) }) : h('ul');
      const depth = item[1].length;
      while (i < lines.length) {
        const m = /^(\s*)([-*+]|\d{1,4}[.)])\s+(.*)$/.exec(lines[i]);
        if (!m || m[1].length > depth + 1 || m[1].length < depth || /\d/.test(m[2]) !== ordered) break;
        const body = [m[3]];
        const inside = m[1].length + 2;
        for (i++; i < lines.length; i++) {
          const next = lines[i];
          if (!next.trim()) {
            if (/^\s/.test(lines[i + 1] || '') && (lines[i + 1].search(/\S/) >= inside)) { body.push(''); continue; }
            break;
          }
          if (next.search(/\S/) >= inside) body.push(next.slice(inside));
          else if (starts(i)) break;
          else body.push(next.trim());
        }
        const task = /^\[([ xX])\]\s+/.exec(body[0]);
        if (task) body[0] = body[0].slice(task[0].length);
        const inner = markdown(body.join('\n'));
        // A single line needs no paragraph of its own.
        const only = inner.firstElementChild;
        const nodes = only?.tagName === 'P' ? [...only.childNodes, ...[...inner.childNodes].slice(1)] : [...inner.childNodes];
        list.append(h('li', { class: task ? 'task' : null }, task ? h('span', { class: task[1] === ' ' ? 'box' : 'box on' }) : null, nodes));
        while (i < lines.length && !lines[i].trim() && /^(\s*)([-*+]|\d{1,4}[.)])\s+/.test(lines[i + 1] || '')) i++;
      }
      out.append(list);
      continue;
    }
    const body = [line];
    for (i++; i < lines.length && lines[i].trim() && !starts(i); i++) body.push(lines[i]);
    const p = h('p');
    body.forEach((text, n) => { if (n) p.append(h('br')); p.append(...inline(text.trim())); });
    out.append(p);
  }
  return out;
}
