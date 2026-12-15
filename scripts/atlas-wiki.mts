import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import MarkdownIt from 'markdown-it';

const root = fileURLToPath(new URL('../', import.meta.url));
const base = '/atlas/wiki/';
const md = new MarkdownIt({ html: false });
const escape = md.utils.escapeHtml;
const slug = text => text.toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '');
const plain = token => (token.children || []).map(child => child.type === 'softbreak' ? ' ' : child.content).join('');
const label = key => key.replaceAll('-', ' ').replace(/^./, c => c.toUpperCase());

export function buildWiki(wikiDir = path.join(root, 'docs/wiki')) {
  const pages = new Map(), files = new Map(), rows = [];
  const url = page => base + (page.key ? page.key + '/' : '');
  for (const name of fs.readdirSync(wikiDir, { recursive: true }).sort()) {
    const rel = name.split(path.sep).join('/');
    if (!rel.endsWith('.md')) continue;
    const key = rel === 'README.md' ? '' : rel.slice(0, -3);
    if (key && !/^[a-z0-9-]+(?:\/[a-z0-9-]+)+$/.test(key)) throw Error('Use subsystem/workflow.md: ' + rel);
    const file = path.join(wikiDir, name), source = fs.readFileSync(file, 'utf8');
    const tokens = md.parse(source, {}), sections = [], ids = new Set();
    let section;
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];
      if (token.type === 'heading_open') {
        const title = plain(tokens[i + 1]), id = slug(title);
        if (!id || ids.has(id)) throw Error('Ambiguous heading in ' + rel + ': ' + title);
        if ((sections.length === 0) !== (token.tag === 'h1')) throw Error('Start with one H1: ' + rel);
        ids.add(id);
        token.attrSet('id', id);
        section = { title, id, text: '' };
        sections.push(section);
        i++;
      } else if (section && ['inline', 'fence', 'code_block'].includes(token.type)) {
        section.text += (token.type === 'inline' ? plain(token) : token.content) + ' ';
      }
    }
    if (!sections.length || tokens[0]?.tag !== 'h1' || tokens[3]?.type !== 'paragraph_open') throw Error('Missing heading or summary: ' + rel);
    pages.set(file, { key, rel, file, source, tokens, sections, ids, title: sections[0].title, summary: plain(tokens[4]), group: label(key.split('/')[0]) });
  }
  const home = pages.get(path.join(wikiDir, 'README.md'));
  if (!home) throw Error('Missing wiki README.md');
  const chapters = [...pages.values()].filter(p => p.key);
  const groups = Map.groupBy(chapters, page => page.group);
  const groupId = group => 'workflows-' + slug(group);
  const directory = '<section class="directory" aria-label="Workflows">' +
    [...groups].map(([group, entries]) => '<section class="group"><h2 id="' + groupId(group) + '">' + escape(group) + '</h2>' +
      entries.map(chapter => '<a class="entry" href="' + url(chapter) + '"><strong>' + escape(chapter.title) +
        '</strong><span>' + escape(chapter.summary) + '</span></a>').join('') + '</section>').join('') + '</section>';
  const render = tokens => md.renderer.render(tokens, md.options, {});
  for (const page of pages.values()) {
    for (const token of page.tokens.flatMap(t => t.children || [])) {
      if (token.type !== 'link_open') continue;
      const href = token.attrGet('href');
      // External pages and Atlas routes (`/atlas/...`) pass through unchanged.
      if (/^(?:https?:\/\/|\/atlas\/)/.test(href)) continue;
      const [file, anchor] = decodeURIComponent(href).split('#');
      const target = file ? path.resolve(path.dirname(page.file), file) : page.file;
      const other = pages.get(target);
      if (other && (!anchor || other.ids.has(anchor))) {
        token.attrSet('href', url(other) + (anchor ? '#' + anchor : ''));
        continue;
      }
      const relative = path.relative(root, target).split(path.sep).join('/');
      const range = /^L(\d+)(?:-L(\d+))?$/.exec(anchor || '');
      if (other || !/^([a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_.-]+\.(?:[cm]?[jt]s|css|html|md|json|sh|ps1|py|rs)$/.test(relative) ||
          relative.split('/').includes('node_modules') || relative.startsWith('_work/') || !range || !fs.statSync(target, { throwIfNoEntry: false })?.isFile())
        throw Error(page.rel + ': invalid chapter link or evidence range ' + href);
      if (path.relative(root, fs.realpathSync(target)).startsWith('..')) throw Error('Evidence outside repository: ' + href);
      const lines = fs.readFileSync(target, 'utf8').split(/\r?\n/);
      const start = Number(range[1]), end = Number(range[2] || range[1]);
      if (start < 1 || end < start || end > lines.length) throw Error('Invalid line range: ' + href);
      const dest = 'evidence/' + relative + '/' + anchor + '.txt';
      files.set(dest, relative + '#' + anchor + '\n\n' + lines.slice(start - 1, end).map((line, i) => (start + i) + '  ' + line).join('\n'));
      token.attrSet('href', base + dest);
    }
    for (const s of page.sections) rows.push({ page: page.title, heading: s.title, text: s.text.trim(), url: url(page) + '#' + s.id });
    const content = page === home ? render(page.tokens.slice(0, 6)) + directory + render(page.tokens.slice(6)) : render(page.tokens);
    const groupLinks = page === home ? [...groups.keys()].map(group => '<a href="#' + groupId(group) + '">' + escape(group) + '</a>').join('') : '';
    const raw = 'raw/' + page.rel;
    files.set(raw, page.source);
    files.set((page.key ? page.key + '/' : '') + 'index.html', `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(page.title)} · Clanker Atlas</title><link rel="stylesheet" href="${base}wiki.css"><header><a href="/atlas/"><img src="/img/projects/clanker.svg" alt="">Clanker Atlas</a><span aria-hidden="true">/</span><a href="${base}">Wiki</a><a class="raw" href="${base + raw}">Markdown ↗</a></header>
<main><div class="search"><label for="query">Search the wiki</label><input id="query" type="search" placeholder="Search workflows, commands, or code…" autocomplete="off" aria-controls="results"><div id="results" hidden></div><p id="search-status" role="status"></p></div>
<div class="layout"><article>${content}</article>
<aside><nav aria-label="On this page"><strong>On this page</strong>${groupLinks}${page.sections.slice(1).map(s => '<a href="#' + s.id + '">' + escape(s.title) + '</a>').join('')}</nav><hr><a href="${base}catalog.md">Workflow catalog ↗</a></aside></div></main><script type="module" src="${base}search.js"></script></html>`);
  }
  files.set('catalog.md', [...pages.values()].map(p => '- [' + p.title + '](' + base + 'raw/' + p.rel + ') — ' + p.summary).join('\n') + '\n');
  files.set('search.json', JSON.stringify(rows));
  const searchSrc = fs.readFileSync(path.join(root, 'apps/atlas/wiki/search.ts'), 'utf8');
  const searchJs = esbuild.transformSync(searchSrc, { loader: 'ts', format: 'esm', target: 'es2022', sourcefile: 'search.ts' }).code;
  files.set('search.js', searchJs);
  files.set('wiki.css', fs.readFileSync(path.join(root, 'apps/atlas/wiki/wiki.css'), 'utf8'));
  return files;
}
