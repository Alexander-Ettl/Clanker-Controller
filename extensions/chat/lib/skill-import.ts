'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { skillHomes, parseSkillText } = require('./skills-catalog.ts');

const REPO = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;
const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SHA = /^[a-f0-9]{40}$/;
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_FILES = 80;
function portableSegment(value) {
  return value && !/[\x00-\x1f<>:"/\\|?*]/.test(value) && !/[. ]$/.test(value)
    && !/^\.(?:git|clanker)$/i.test(value) && !/^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i.test(value);
}

function parseImport(input) {
  const tokens = String(input).trim().split(/\s+/).map(token => token.replace(/^(["'])(.*)\1$/, '$2'));
  let source = tokens.shift();
  let skill;
  if (source === 'npx' || source === 'bunx') {
    if (tokens[0] === '-y' || tokens[0] === '--yes') tokens.shift();
    if (!/^skills(?:@latest)?$/.test(tokens.shift() || '') || tokens.shift() !== 'add') throw Error('Use a GitHub or skills.sh link, or a supported skills add command.');
    source = tokens.shift();
    while (tokens.length) {
      const arg = tokens.shift();
      if (['--skill', '-s'].includes(arg) && !skill) skill = tokens.shift() || '!';
      else if (!['--yes', '-y', '--global', '-g'].includes(arg)) throw Error('This install option is unsupported. Paste the skill link instead.');
    }
  } else if (tokens.length) throw Error('Paste one skill link or install command.');
  if (!source || (skill && !NAME.test(skill))) throw Error('Enter a valid source and skill name.');
  if (!source.includes('://')) source = `https://github.com/${source}`;
  if (/(?:^|\/)\.{1,2}(?:\/|$)|%2e|\\/i.test(source)) throw Error('Invalid source path.');
  const url = new URL(source);
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.search || url.hash) throw Error('Use a public HTTPS GitHub or skills.sh link.');
  const [owner, repoRaw, kind, ref, ...parts] = url.pathname.split('/').slice(1).filter(Boolean).map(decodeURIComponent);
  const repo = repoRaw?.replace(/\.git$/, '');
  if (!REPO.test(owner || '') || !REPO.test(repo || '') || repo === '.' || repo === '..') throw Error('The link must identify a GitHub repository.');
  if (url.hostname === 'skills.sh' && NAME.test(kind || '') && !ref) return { owner, repo, skill: skill || kind };
  if (url.hostname !== 'github.com') throw Error('Supported sources are GitHub and skills.sh.');
  if (!kind) return { owner, repo, skill };
  if (!['tree', 'blob'].includes(kind) || !portableSegment(ref) || parts.some(part => !portableSegment(part))) throw Error('Open the skill folder on GitHub and copy its link.');
  if (kind === 'blob' && parts.pop() !== 'SKILL.md') throw Error('Select a skill folder or its SKILL.md file.');
  return { owner, repo, skill, ref, folder: kind === 'tree' && !parts.length ? undefined : parts.join('/') };
}

function pinnedSkillSource(owner, repo, commit, folder) {
  const file = [...(folder ? folder.split('/') : []), 'SKILL.md'].map(encodeURIComponent).join('/');
  return `https://github.com/${owner}/${repo}/blob/${commit}/${file}`;
}

function readSharedSkill(uri) {
  if (uri.path !== '/skills/import' || uri.fragment || uri.query.length > 3600) return null;
  const query = new URLSearchParams(uri.query);
  const encoded = query.get('source');
  if (query.size !== 1 || !/^[A-Za-z0-9_-]{1,1600}$/.test(encoded || '')) return null;
  const input = Buffer.from(encoded, 'base64url').toString('utf8');
  if (input.length > 1200 || !input.startsWith('https://github.com/')) return null;
  try {
    const { owner, repo, ref, folder } = parseImport(input);
    if (!SHA.test(ref || '') || folder === undefined) return null;
    const source = pinnedSkillSource(owner, repo, ref, folder);
    return input === source ? source : null;
  } catch { return null; }
}

async function json(url, fetchImpl) {
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(15000), redirect: 'error', headers: { Accept: 'application/json', 'User-Agent': 'Clanker-Controller' } });
  if (!response.ok) throw Error(response.status === 403 || response.status === 429 ? 'The source is rate-limited. Try again later.' : `Source request failed (HTTP ${response.status}).`);
  return response.json();
}

const LISTS = { 'all-time': 'all-time', trending: 'trending' };
const num = value => Number.isFinite(value) && value >= 0 ? Math.round(value) : undefined;

// Search (by text) or browse a skills.sh ranking. Every item carries the install count the catalog reports, so the
// panel can sort and filter on real numbers instead of names alone.
async function discoverOnline(request, fetchImpl = fetch) {
  const { query = '', list = 'all-time', page = 0 } = typeof request === 'string' ? { query: request } : request || {};
  const text = String(query).trim().slice(0, 100);
  const url = text
    ? new URL('https://skills.sh/api/search')
    : new URL(`https://skills.sh/api/skills/${LISTS[list] || 'all-time'}/${Math.min(Math.max(Number.isSafeInteger(page) ? page : 0, 0), 9)}`);
  if (text) url.search = new URLSearchParams({ q: text, limit: '100' }).toString();
  const result = await json(url, fetchImpl);
  if (!Array.isArray(result.skills)) throw Error('The skills.sh catalog returned an unexpected response. You can still import a GitHub link.');
  const skills = result.skills.slice(0, 200).flatMap(item => {
    if (!item || typeof item.source !== 'string' || typeof item.skillId !== 'string') return [];
    const source = `https://skills.sh/${item.source}/${item.skillId}`;
    try { parseImport(source); } catch { return []; }
    const weekly = Array.isArray(item.weeklyInstalls) ? item.weeklyInstalls.slice(-8).map(num) : [];
    return [{
      name: item.skillId, repo: item.source, source,
      installs: num(item.installs),
      ...(weekly.length > 1 && weekly.every(value => value !== undefined) ? { weekly } : {}),
      ...(num(item.change) !== undefined ? { today: num(item.change) } : {}),
      ...(item.isOfficial === true ? { official: true } : {}),
    }];
  });
  return { skills, hasMore: !text && result.hasMore === true && (Number.isSafeInteger(page) ? page : 0) < 9 };
}

const repoCache = new Map();
const REPO_TTL = 6 * 60 * 60 * 1000;
// Stars, last push and licence for the repositories behind discovery results. GitHub allows 60 anonymous reads an
// hour, so answers are cached and the first rate-limit reply ends the batch; whatever was fetched still shows.
async function repoStats(repos, { fetchImpl = fetch, env = process.env, now = Date.now() } = {}) {
  const stats = {};
  const pending = [];
  for (const repo of new Set<any>(repos)) {
    const [owner, name, ...rest] = String(repo).split('/');
    if (rest.length || !REPO.test(owner || '') || !REPO.test(name || '')) continue;
    const cached = repoCache.get(repo);
    if (cached && now - cached.at < REPO_TTL) { if (cached.value) stats[repo] = cached.value; } else pending.push(repo);
  }
  const token = env.GITHUB_TOKEN || env.GH_TOKEN;
  let limited = false;
  for (let index = 0; index < pending.length && !limited; index += 6) {
    await Promise.all(pending.slice(index, index + 6).map(async repo => {
      try {
        const response = await fetchImpl(`https://api.github.com/repos/${repo}`, { signal: AbortSignal.timeout(10000), redirect: 'error',
          headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Clanker-Controller', ...(token ? { Authorization: `Bearer ${token}` } : {}) } });
        if (response.status === 403 || response.status === 429) { limited = true; return; }
        if (!response.ok) { repoCache.set(repo, { at: now, value: null }); return; }
        const data: any = await response.json();
        const value = {
          stars: num(data.stargazers_count), forks: num(data.forks_count),
          pushed: typeof data.pushed_at === 'string' ? data.pushed_at : undefined,
          license: typeof data.license?.spdx_id === 'string' && data.license.spdx_id !== 'NOASSERTION' ? data.license.spdx_id : undefined,
          archived: data.archived === true || undefined,
        };
        repoCache.set(repo, { at: now, value });
        stats[repo] = value;
      } catch { /* an unreachable repository just shows no stars */ }
    }));
  }
  return { stats, limited };
}

async function previewImport(input, { fetchImpl = fetch, home = os.homedir(), env = process.env } = {}) {
  const { owner, repo, skill, ref, folder } = parseImport(input);
  const base = `https://api.github.com/repos/${owner}/${repo}`;
  const version = ref || (await json(base, fetchImpl)).default_branch;
  if (typeof version !== 'string' || !version) throw Error('The repository has no usable default branch.');
  const commit = (await json(`${base}/commits/${encodeURIComponent(version)}`, fetchImpl)).sha;
  if (!SHA.test(commit || '')) throw Error('Could not pin this skill to a Git commit.');
  const tree = await json(`${base}/git/trees/${commit}?recursive=1`, fetchImpl);
  if (tree.truncated || !Array.isArray(tree.tree)) throw Error('This repository is too large to inspect through GitHub.');
  const raw = `https://raw.githubusercontent.com/${owner}/${repo}/${commit}/`;
  const read = async entry => {
    if (!SHA.test(entry.sha || '') || !Number.isSafeInteger(entry.size) || entry.size < 0 || entry.size > MAX_BYTES
      || !entry.path.split('/').every(portableSegment)) throw Error('Unsupported skill file.');
    const response = await fetchImpl(raw + entry.path.split('/').map(encodeURIComponent).join('/'), { redirect: 'error', signal: AbortSignal.timeout(15000) });
    if (!response.ok || !response.body) throw Error(`Could not download ${entry.path}.`);
    const chunks = [];
    let length = 0;
    for await (const chunk of response.body) {
      length += chunk.byteLength;
      if (length > entry.size) throw Error(`File size differs from the preview for ${entry.path}.`);
      chunks.push(chunk);
    }
    const data = Buffer.concat(chunks);
    const sha = createHash('sha1').update(`blob ${length}\0`).update(data).digest('hex');
    if (length !== entry.size || sha !== entry.sha) throw Error(`Content differs from GitHub’s tree for ${entry.path}.`);
    return data;
  };
  const manifests = tree.tree.filter(entry => entry.type === 'blob' && /^100(?:644|755)$/.test(entry.mode)
    && entry.path.split('/').at(-1) === 'SKILL.md')
    .map(entry => ({ entry, folder: entry.path.slice(0, -'SKILL.md'.length).replace(/\/$/, '') }))
    .filter(candidate => folder === undefined || candidate.folder === folder);
  let candidates = manifests;
  if (skill) {
    candidates = manifests.filter(candidate => (candidate.folder.split('/').at(-1) || repo) === skill);
    if (!candidates.length) {
      // skills.sh indexes frontmatter names, which may differ from the directory names.
      if (manifests.length > 40) throw Error('Too many skills to resolve by name. Paste the exact SKILL.md link.');
      for (let index = 0; index < manifests.length; index += 6) {
        const batch = await Promise.all(manifests.slice(index, index + 6).map(async item => {
          if (item.entry.size > 65536) return null;
          const data = await read(item.entry);
          return parseSkillText(data.toString('utf8')).name === skill ? { ...item, data } : null;
        }));
        candidates.push(...batch.filter(Boolean));
      }
    }
  }
  if (candidates.length > 1) return { choices: candidates.slice(0, 80).map(entry => ({
    name: entry.folder || 'Repository root',
    input: `https://github.com/${owner}/${repo}/blob/${commit}/${entry.folder.split('/').filter(Boolean).map(encodeURIComponent).concat('SKILL.md').join('/')}`,
  })) };
  if (!candidates.length) throw Error('No matching SKILL.md found. Paste its exact GitHub link.');
  const selected = candidates[0].folder;
  const prefix = selected ? selected + '/' : '';
  const files = tree.tree.filter(entry => entry.path.startsWith(prefix) && entry.type !== 'tree')
    .map(entry => ({ ...entry, path: entry.path.slice(prefix.length) }));
  if (files.length > MAX_FILES || files.some(entry => entry.type !== 'blob' || !/^100(?:644|755)$/.test(entry.mode)
    || !SHA.test(entry.sha || '') || !Number.isSafeInteger(entry.size) || entry.size < 0 || !entry.path.split('/').every(portableSegment))
    || files.reduce((total, entry) => total + entry.size, 0) > MAX_BYTES) throw Error('The skill exceeds the import limit or contains links, submodules, or unsupported filenames.');
  const occupied = new Map();
  for (const file of files) {
    const parts = file.path.split('/');
    for (let i = 1; i <= parts.length; i++) {
      const relative = parts.slice(0, i).join('/');
      const key = relative.toLowerCase();
      const previous = occupied.get(key);
      if (previous && (previous.path !== relative || previous.file || i === parts.length)) throw Error('The skill contains conflicting filenames.');
      occupied.set(key, { path: relative, file: i === parts.length });
    }
  }
  const manifest = files.find(entry => entry.path === 'SKILL.md');
  const data = candidates[0].data || await read({ ...manifest, path: prefix + manifest.path });
  const meta = parseSkillText(data.toString('utf8'));
  const name = meta.name;
  if (!NAME.test(name || '') || name.length > 64 || !meta.description || !portableSegment(name)) throw Error('SKILL.md needs a valid skill name and description.');
  const canonical = path.join(home, '.agents', 'skills', name);
  const destinations = Object.entries(skillHomes(home, env)).map(([agent, directory]) => ({ agent, path: path.join(directory, 'skills', name) }));
  return {
    review: { name, description: meta.description, source: pinnedSkillSource(owner, repo, commit, selected), canonical, destinations, instructions: data.toString('utf8').slice(0, 12000), files: files.map(entry => entry.path) },
    install: async () => {
      const unique = [...new Set(destinations.map(item => item.path))].filter(item => item !== canonical);
      for (const target of [canonical, ...unique]) {
        const exists = await fs.lstat(target).then(() => true, error => { if (error.code !== 'ENOENT') throw error; return false; });
        if (exists) throw Error(`A skill already exists at ${target}.`);
      }
      // Download verified bytes before creating any agent-visible entry.
      const supportingFiles = files.filter(entry => entry !== manifest);
      const content = [];
      for (let index = 0; index < supportingFiles.length; index += 6) {
        const batch = await Promise.all(supportingFiles.slice(index, index + 6).map(async entry => ({
          entry, bytes: await read({ ...entry, path: prefix + entry.path }),
        })));
        content.push(...batch);
      }
      content.push({ entry: manifest, bytes: data }); // show the skill to folder scanners only after its supporting files
      const linked = [];
      await fs.mkdir(path.dirname(canonical), { recursive: true });
      await fs.mkdir(canonical); // exclusive: never replace an existing skill or concurrent import
      try {
        for (const { entry, bytes } of content) {
          const output = path.join(canonical, entry.path);
          await fs.mkdir(path.dirname(output), { recursive: true });
          await fs.writeFile(output, bytes, { flag: 'wx', mode: entry.mode === '100755' ? 0o755 : 0o644 });
        }
        for (const target of unique) {
          await fs.mkdir(path.dirname(target), { recursive: true });
          await fs.symlink(canonical, target, process.platform === 'win32' ? 'junction' : 'dir');
          linked.push(target);
        }
      } catch (error) {
        for (const target of linked.reverse()) await fs.unlink(target).catch(() => {});
        await fs.rm(canonical, { recursive: true, force: true });
        throw error;
      }
    },
  };
}

module.exports = { parseImport, previewImport, discoverOnline, repoStats, readSharedSkill };
