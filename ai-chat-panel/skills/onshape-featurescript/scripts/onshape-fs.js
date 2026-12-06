#!/usr/bin/env node
'use strict';
// Round-trip Onshape Feature Studios (FeatureScript) between a Git folder and an Onshape document.
// Zero dependencies (Node 18+). Run `node onshape-fs.js help`.
//
// Credentials: ONSHAPE_ACCESS_KEY and ONSHAPE_SECRET_KEY (API key pair from https://dev-portal.onshape.com/keys),
// or ~/.config/onshape/credentials.json {"accessKey": "...", "secretKey": "..."}. They are never printed or stored in the project.
// Project files: onshape.json (document, workspace, studios; commit it) and .onshape/state.json (last-seen hashes; keep it out of Git).

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { lintSource, formatFindings } = require('./fs-lint.js');

const CONFIG_FILE = 'onshape.json';
const STATE_DIR = '.onshape';
const DEFAULT_BASE = 'https://cad.onshape.com';
const DEFAULT_API = 'v10';

class CliError extends Error {
  constructor(message, code = 1) { super(message); this.exitCode = code; }
}

// ---------- helpers ----------

function normalize(text) { return String(text || '').replace(/\r\n/g, '\n'); }
function hash(text) { return crypto.createHash('sha256').update(normalize(text)).digest('hex'); }
function safeFileName(name) { return String(name).trim().replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '') || 'studio'; }
function featureIdentifier(name) {
  const words = String(name).replace(/[^A-Za-z0-9]+/g, ' ').trim().split(/\s+/).filter(Boolean);
  const id = words.map((w, i) => (i === 0 ? w[0].toLowerCase() + w.slice(1) : w[0].toUpperCase() + w.slice(1))).join('');
  return /^[A-Za-z]/.test(id) ? id : `feature${id}`;
}

/** https://cad.onshape.com/documents/<did>/w/<wid>/e/<eid> */
function parseOnshapeUrl(url) {
  let u;
  try { u = new URL(url); } catch { throw new CliError('Give the full Onshape document URL (https://cad.onshape.com/documents/<id>/w/<id>/e/<id>).'); }
  const m = /\/documents\/([0-9a-f]{24})\/([wvm])\/([0-9a-f]{24})(?:\/e\/([0-9a-f]{24}))?/i.exec(u.pathname);
  if (!m) throw new CliError('That URL does not contain /documents/<id>/w/<id>. Open the document in a workspace (not a version) and copy the address bar.');
  if (m[2].toLowerCase() !== 'w') throw new CliError('Only workspaces can be written to. Open the document\'s main workspace (a /w/ URL), not a version (/v/) or microversion (/m/).');
  return { baseUrl: u.origin, documentId: m[1], workspaceId: m[3], elementId: m[4] || '' };
}

function findProjectRoot(start = process.cwd()) {
  let dir = path.resolve(start);
  for (;;) {
    if (fs.existsSync(path.join(dir, CONFIG_FILE))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return '';
    dir = parent;
  }
}

function loadConfig(root) {
  if (!root) throw new CliError(`No ${CONFIG_FILE} found. Run \`onshape-fs init <document URL>\` in the project folder first.`);
  const config = JSON.parse(fs.readFileSync(path.join(root, CONFIG_FILE), 'utf8'));
  config.studios = config.studios || {};
  config.dir = config.dir || 'fs';
  return config;
}
function saveConfig(root, config) { fs.writeFileSync(path.join(root, CONFIG_FILE), `${JSON.stringify(config, null, 2)}\n`); }
function loadState(root) {
  try { return JSON.parse(fs.readFileSync(path.join(root, STATE_DIR, 'state.json'), 'utf8')); } catch { return { studios: {} }; }
}
function saveState(root, state) {
  fs.mkdirSync(path.join(root, STATE_DIR), { recursive: true });
  fs.writeFileSync(path.join(root, STATE_DIR, 'state.json'), `${JSON.stringify(state, null, 2)}\n`);
}

function loadCredentials(env = process.env, home = os.homedir()) {
  if (env.ONSHAPE_ACCESS_KEY && env.ONSHAPE_SECRET_KEY) return { accessKey: env.ONSHAPE_ACCESS_KEY, secretKey: env.ONSHAPE_SECRET_KEY, source: 'environment' };
  const file = path.join(home, '.config', 'onshape', 'credentials.json');
  try {
    const stat = fs.statSync(file);
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (data.accessKey && data.secretKey) {
      const loose = process.platform !== 'win32' && (stat.mode & 0o077) !== 0;
      return { accessKey: data.accessKey, secretKey: data.secretKey, baseUrl: data.baseUrl, source: file, loose };
    }
  } catch { /* fall through */ }
  throw new CliError('No Onshape API keys. Create a key pair at https://dev-portal.onshape.com/keys, then set ONSHAPE_ACCESS_KEY and ONSHAPE_SECRET_KEY in your shell, or write ~/.config/onshape/credentials.json ({"accessKey": "...", "secretKey": "..."}, chmod 600). Never put them in the project.', 4);
}

// ---------- Onshape REST ----------

class Onshape {
  constructor({ baseUrl, apiVersion, credentials, fetchImpl }) {
    this.baseUrl = String(baseUrl || DEFAULT_BASE).replace(/\/+$/, '');
    this.apiVersion = apiVersion || DEFAULT_API;
    this.auth = `Basic ${Buffer.from(`${credentials.accessKey}:${credentials.secretKey}`).toString('base64')}`;
    this.fetch = fetchImpl || globalThis.fetch;
  }

  async request(method, apiPath, { query, body } = {}) {
    const url = new URL(`${this.baseUrl}/api/${this.apiVersion}${apiPath}`);
    for (const [k, v] of Object.entries(query || {})) if (v !== undefined && v !== '') url.searchParams.set(k, v);
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const res = await this.fetch(url, {
        method,
        headers: { Authorization: this.auth, Accept: 'application/json;charset=UTF-8; qs=0.09', ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      if (res.status === 429 && attempt < 2) {
        const wait = Math.min(30, Number(res.headers.get('retry-after')) || 2 ** (attempt + 1));
        await new Promise((r) => setTimeout(r, wait * 1000));
        continue;
      }
      const text = await res.text();
      let data = null;
      try { data = text ? JSON.parse(text) : null; } catch { data = text; }
      if (!res.ok) {
        const detail = (data && (data.message || data.error)) || (typeof data === 'string' ? data.slice(0, 200) : '');
        const hint = res.status === 401 ? ' (check the API key pair and that it has read and write scopes)' : res.status === 403 ? ' (the key or your account lacks access to this document)' : res.status === 404 ? ' (wrong document, workspace or element id?)' : '';
        throw new CliError(`Onshape ${method} ${apiPath} failed: ${res.status}${detail ? ` ${detail}` : ''}${hint}`, 5);
      }
      return data;
    }
    throw new CliError('Onshape rate limit: try again in a minute.', 5);
  }

  listStudios(did, wid) { return this.request('GET', `/documents/d/${did}/w/${wid}/elements`, { query: { elementType: 'FEATURESTUDIO' } }); }
  getStudio(did, wid, eid) { return this.request('GET', `/featurestudios/d/${did}/w/${wid}/e/${eid}`); }
  updateStudio(did, wid, eid, current, contents) {
    return this.request('POST', `/featurestudios/d/${did}/w/${wid}/e/${eid}`, {
      body: { contents, serializationVersion: current.serializationVersion, sourceMicroversion: current.sourceMicroversion, rejectMicroversionSkew: false },
    });
  }
  createStudio(did, wid, name) { return this.request('POST', `/featurestudios/d/${did}/w/${wid}`, { body: { name } }); }
  featureSpecs(did, wid, eid) { return this.request('GET', `/featurestudios/d/${did}/w/${wid}/e/${eid}/featurespecs`); }
  partStudioFeatures(did, wid, eid) { return this.request('GET', `/partstudios/d/${did}/w/${wid}/e/${eid}/features`); }
  session() { return this.request('GET', '/users/sessioninfo'); }
}

function makeClient(config, { fetchImpl, env, home } = {}) {
  const credentials = loadCredentials(env, home);
  if (credentials.loose) process.stderr.write(`warning: ${credentials.source} is readable by other users; run chmod 600 on it.\n`);
  return new Onshape({ baseUrl: process.env.ONSHAPE_BASE_URL || config.baseUrl || credentials.baseUrl, apiVersion: process.env.ONSHAPE_API_VERSION || config.apiVersion, credentials, fetchImpl });
}

// ---------- commands ----------

function studioFile(root, config, key) { return path.join(root, config.dir, `${key}.fs`); }
function pickKeys(config, names, all) {
  const keys = Object.keys(config.studios);
  if (names.length) {
    const chosen = names.map((n) => keys.find((k) => k === n || k === n.replace(/\.fs$/, '') || config.studios[k].name === n));
    const missing = names.filter((_, i) => !chosen[i]);
    if (missing.length) throw new CliError(`Unknown studio: ${missing.join(', ')}. Known: ${keys.join(', ') || '(none; run list/pull --all)'}.`);
    return chosen;
  }
  if (!keys.length && !all) throw new CliError('No studios are linked yet. Run `list`, then `pull --all`.');
  return keys;
}
function stdVersionFrom(contents) { const m = /^\s*FeatureScript\s+(\d+)\s*;/m.exec(contents); return m ? m[1] : ''; }
function rememberStd(config, contents) { const v = stdVersionFrom(contents); if (v) config.stdVersion = v; }

async function cmdInit({ args, root = process.cwd(), flags }) {
  if (!args[0]) throw new CliError('Usage: init <Onshape document URL> [--dir fs]');
  const parsed = parseOnshapeUrl(args[0]);
  const existing = fs.existsSync(path.join(root, CONFIG_FILE)) ? JSON.parse(fs.readFileSync(path.join(root, CONFIG_FILE), 'utf8')) : {};
  const config = { ...existing, baseUrl: parsed.baseUrl, documentId: parsed.documentId, workspaceId: parsed.workspaceId, dir: flags.dir || existing.dir || 'fs', studios: existing.studios || {} };
  saveConfig(root, config);
  const ignore = path.join(root, '.gitignore');
  const current = fs.existsSync(ignore) ? fs.readFileSync(ignore, 'utf8') : '';
  if (!/^\.onshape\/?$/m.test(current)) fs.writeFileSync(ignore, `${current}${current && !current.endsWith('\n') ? '\n' : ''}.onshape/\n`);
  fs.mkdirSync(path.join(root, config.dir), { recursive: true });
  return `Linked ${parsed.baseUrl} document ${parsed.documentId} (workspace ${parsed.workspaceId}). Wrote ${CONFIG_FILE}; ${STATE_DIR}/ is git-ignored.\nNext: \`onshape-fs list\`, then \`onshape-fs pull --all\`.`;
}

async function cmdAuth({ client }) {
  await client.session();
  return `Authenticated against ${client.baseUrl}.`;
}

async function cmdList({ client, config, root }) {
  const elements = await client.listStudios(config.documentId, config.workspaceId);
  const lines = elements.map((e) => {
    const linked = Object.entries(config.studios).find(([, v]) => v.elementId === e.id);
    return `${e.id}  ${e.name}${linked ? `  -> ${path.join(config.dir, `${linked[0]}.fs`)}` : ''}`;
  });
  void root;
  return lines.length ? lines.join('\n') : 'No Feature Studios in this workspace.';
}

async function cmdPull({ client, config, root, args, flags }) {
  const state = loadState(root);
  const remote = await client.listStudios(config.documentId, config.workspaceId);
  if (flags.all) {
    for (const el of remote) {
      if (Object.values(config.studios).some((s) => s.elementId === el.id)) continue;
      let key = safeFileName(el.name);
      while (config.studios[key]) key += '_';
      config.studios[key] = { elementId: el.id, name: el.name };
    }
  }
  const keys = pickKeys(config, args, flags.all);
  const out = [];
  for (const key of keys) {
    const entry = config.studios[key];
    const file = studioFile(root, config, key);
    const known = state.studios[key];
    const local = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
    if (local !== null && known && hash(local) !== known.hash && !flags.force) {
      out.push(`skip  ${key}: local file has unpushed edits (use --force to overwrite, or push first)`);
      continue;
    }
    const studio = await client.getStudio(config.documentId, config.workspaceId, entry.elementId);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, normalize(studio.contents));
    rememberStd(config, studio.contents);
    state.studios[key] = { hash: hash(studio.contents), microversion: studio.sourceMicroversion, pulledAt: new Date().toISOString() };
    out.push(`pull  ${path.relative(root, file)}  (${studio.contents.split('\n').length} lines)`);
  }
  saveConfig(root, config);
  saveState(root, state);
  return out.join('\n');
}

async function studioStatus({ client, config, root, key, state }) {
  const entry = config.studios[key];
  const file = studioFile(root, config, key);
  const known = state.studios[key];
  const local = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
  const remote = await client.getStudio(config.documentId, config.workspaceId, entry.elementId);
  const localChanged = local !== null && (!known || hash(local) !== known.hash);
  const remoteChanged = !known || hash(remote.contents) !== known.hash;
  let label = 'in sync';
  if (local === null) label = 'not pulled';
  else if (localChanged && remoteChanged) label = hash(local) === hash(remote.contents) ? 'in sync (same content, state refreshed)' : 'CONFLICT (edited here and in Onshape)';
  else if (localChanged) label = 'local edits to push';
  else if (remoteChanged) label = 'Onshape has newer edits; pull';
  return { key, label, local, remote, localChanged, remoteChanged, known };
}

async function cmdStatus({ client, config, root, args }) {
  const state = loadState(root);
  const lines = [];
  for (const key of pickKeys(config, args, false)) {
    const s = await studioStatus({ client, config, root, key, state });
    lines.push(`${s.key.padEnd(28)} ${s.label}`);
  }
  return lines.join('\n');
}

async function cmdDiff({ client, config, root, args }) {
  const state = loadState(root);
  const parts = [];
  for (const key of pickKeys(config, args, false)) {
    const s = await studioStatus({ client, config, root, key, state });
    if (s.local === null) { parts.push(`${key}: not pulled`); continue; }
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'onshape-fs-'));
    const a = path.join(tmp, `onshape-${key}.fs`);
    const b = path.join(tmp, `local-${key}.fs`);
    fs.writeFileSync(a, normalize(s.remote.contents));
    fs.writeFileSync(b, normalize(s.local));
    const r = spawnSync('git', ['diff', '--no-index', '--no-color', '--', a, b], { encoding: 'utf8' });
    fs.rmSync(tmp, { recursive: true, force: true });
    parts.push(r.error ? `${key}: git not available for diff; ${s.label}` : (r.stdout.trim() || `${key}: identical`));
  }
  return parts.join('\n');
}

function reportNotices(res) {
  const lines = [];
  const list = res && (res.notices || res.messages || res.errors);
  if (Array.isArray(list)) {
    for (const n of list) lines.push(`      ${typeof n === 'string' ? n : (n.message || JSON.stringify(n))}`);
  }
  return lines;
}

async function pushOne({ client, config, root, key, state, flags }) {
  const file = studioFile(root, config, key);
  if (!fs.existsSync(file)) return `skip  ${key}: ${path.relative(root, file)} does not exist`;
  const local = fs.readFileSync(file, 'utf8');
  const findings = lintSource(local, path.relative(root, file));
  const errors = findings.filter((f) => f.severity === 'error');
  const header = errors.length || findings.length ? `${formatFindings(findings)}\n` : '';
  if (errors.length && !flags.force) throw new CliError(`${header}Not pushed: ${errors.length} lint error(s). Fix them, or push with --force.`, 6);
  const s = await studioStatus({ client, config, root, key, state });
  if (s.remoteChanged && s.known && hash(s.remote.contents) !== hash(local) && !flags.force) {
    throw new CliError(`${key}: Onshape has edits made since your last pull. Run \`diff ${key}\`, merge them into ${path.relative(root, file)} (pull --force overwrites your file), then push again. Use --force to overwrite Onshape.`, 3);
  }
  if (hash(local) === hash(s.remote.contents)) {
    state.studios[key] = { hash: hash(local), microversion: s.remote.sourceMicroversion, pulledAt: new Date().toISOString() };
    return `${header}same  ${key}: Onshape already has this content`;
  }
  const res = await client.updateStudio(config.documentId, config.workspaceId, config.studios[key].elementId, s.remote, normalize(local));
  const after = await client.getStudio(config.documentId, config.workspaceId, config.studios[key].elementId);
  state.studios[key] = { hash: hash(after.contents), microversion: after.sourceMicroversion, pulledAt: new Date().toISOString() };
  const lines = [`${header}push  ${key}  (microversion ${String(after.sourceMicroversion).slice(0, 8)}, std library ${after.libraryVersion ?? 'unknown'})`, ...reportNotices(res)];
  if (hash(after.contents) !== hash(local)) lines.push('      note: Onshape stored slightly different text than was sent (it may normalise whitespace); pull to see it.');
  try {
    const specs = await client.featureSpecs(config.documentId, config.workspaceId, config.studios[key].elementId);
    const list = Array.isArray(specs) ? specs : (specs && (specs.featureSpecs || specs.specs)) || [];
    lines.push(`      feature specs recognised: ${list.length}${list.length ? ` (${list.map((x) => x.featureType || x.name || x.typeName || '?').slice(0, 6).join(', ')})` : ''}`);
    if (!list.length && /\bdefineFeature\b/.test(local)) lines.push('      warning: no feature specs found although the file defines a feature; Onshape may have rejected it. Open the Feature Studio in Onshape to see the error.');
  } catch (e) { lines.push(`      (could not read feature specs: ${e.message})`); }
  return lines.join('\n');
}

async function cmdPush({ client, config, root, args, flags }) {
  const state = loadState(root);
  const out = [];
  try {
    for (const key of pickKeys(config, args, false)) out.push(await pushOne({ client, config, root, key, state, flags }));
  } finally { saveState(root, state); }
  return out.join('\n');
}

async function cmdNew({ client, config, root, args, flags }) {
  const name = args.join(' ').trim();
  if (!name) throw new CliError('Usage: new <Feature Studio name> [--std <version>] [--feature <identifier>]');
  const std = flags.std || config.stdVersion;
  if (!std) throw new CliError('The FeatureScript std version is unknown. Run `pull --all` first, or pass --std <number> (the number in the first line of any Feature Studio, for example `FeatureScript 2960;`).');
  const key = safeFileName(name);
  if (config.studios[key]) throw new CliError(`A studio called ${key} is already linked.`);
  const featureName = flags.feature || featureIdentifier(name);
  const template = fs.readFileSync(path.join(__dirname, '..', 'templates', 'feature.fs'), 'utf8')
    .replace(/\{\{STD\}\}/g, std).replace(/\{\{NAME\}\}/g, name).replace(/\{\{FEATURE\}\}/g, featureName);
  const created = await client.createStudio(config.documentId, config.workspaceId, name);
  let eid = created && (created.id || created.elementId || created.featureStudioId);
  if (!eid) {
    const list = await client.listStudios(config.documentId, config.workspaceId);
    eid = (list.filter((e) => e.name === name).pop() || {}).id;
  }
  if (!eid) throw new CliError('Onshape created the studio but its id could not be read. Run `list` and `pull --all`.', 5);
  config.studios[key] = { elementId: eid, name };
  fs.mkdirSync(path.join(root, config.dir), { recursive: true });
  fs.writeFileSync(studioFile(root, config, key), template);
  saveConfig(root, config);
  const state = loadState(root);
  const first = await client.getStudio(config.documentId, config.workspaceId, eid);
  state.studios[key] = { hash: hash(first.contents), microversion: first.sourceMicroversion, pulledAt: new Date().toISOString() };
  saveState(root, state);
  const pushed = await pushOne({ client, config, root, key, state, flags });
  saveState(root, state);
  return `new   ${path.join(config.dir, `${key}.fs`)} -> Onshape element ${eid}\n${pushed}`;
}

async function cmdSpecs({ client, config, args }) {
  const key = pickKeys(config, args, false)[0];
  const specs = await client.featureSpecs(config.documentId, config.workspaceId, config.studios[key].elementId);
  return JSON.stringify(specs, null, 2);
}

async function cmdFeatures({ client, config, flags }) {
  if (!flags.partstudio) throw new CliError('Usage: features --partstudio <elementId>');
  const res = await client.partStudioFeatures(config.documentId, config.workspaceId, flags.partstudio);
  const states = res.featureStates || {};
  const lines = (res.features || []).map((f) => {
    const st = states[f.message ? f.message.featureId : f.featureId] || {};
    return `${(st.featureStatus || '?').padEnd(8)} ${f.message ? f.message.name : f.name || ''}  [${f.message ? f.message.featureType : f.featureType || ''}]`;
  });
  return lines.length ? lines.join('\n') : 'No features in that Part Studio.';
}

async function cmdLint({ config, root, args }) {
  let files = args;
  if (!files.length) {
    const dir = path.join(root || process.cwd(), (config && config.dir) || 'fs');
    files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.fs')).map((f) => path.join(dir, f)) : [];
  }
  if (!files.length) throw new CliError('No .fs files to lint.');
  const all = files.flatMap((f) => lintSource(fs.readFileSync(f, 'utf8'), path.relative(process.cwd(), f)));
  const errors = all.filter((f) => f.severity === 'error').length;
  const text = all.length ? formatFindings(all) : `lint: ${files.length} file(s) clean`;
  if (errors) throw new CliError(`${text}\n${errors} error(s)`, 6);
  return text;
}

async function cmdUrl({ config, args }) {
  const key = pickKeys(config, args, false)[0];
  return `${config.baseUrl}/documents/${config.documentId}/w/${config.workspaceId}/e/${config.studios[key].elementId}`;
}

const HELP = `onshape-fs: sync Onshape Feature Studios with a Git folder

  init <document URL> [--dir fs]    link this folder to an Onshape document (workspace URL)
  auth                              check the API keys
  list                              Feature Studios in the document
  pull [name...|--all] [--force]    download studios into <dir>/<name>.fs
  status [name...]                  compare local, last pull and Onshape
  diff [name...]                    Onshape vs local diff
  push [name...] [--force]          lint, check for newer Onshape edits, upload, report feature specs
  new <name> [--std N] [--feature id]  create a studio from the template and upload it
  specs [name]                      raw feature specs Onshape parsed from the studio
  features --partstudio <id>        status (OK / WARNING / ERROR) of each feature in a Part Studio
  lint [file...]                    offline checks, no network
  url [name]                        link to open the studio in Onshape

Keys: ONSHAPE_ACCESS_KEY, ONSHAPE_SECRET_KEY (or ~/.config/onshape/credentials.json). Optional: ONSHAPE_BASE_URL, ONSHAPE_API_VERSION.
Exit codes: 0 ok, 1 usage, 3 conflict with newer Onshape edits, 4 no keys, 5 Onshape API error, 6 lint errors.`;

const COMMANDS = {
  init: { run: cmdInit, config: false, network: false },
  auth: { run: cmdAuth, config: true, network: true },
  list: { run: cmdList, config: true, network: true },
  pull: { run: cmdPull, config: true, network: true },
  status: { run: cmdStatus, config: true, network: true },
  diff: { run: cmdDiff, config: true, network: true },
  push: { run: cmdPush, config: true, network: true },
  new: { run: cmdNew, config: true, network: true },
  specs: { run: cmdSpecs, config: true, network: true },
  features: { run: cmdFeatures, config: true, network: true },
  lint: { run: cmdLint, config: 'optional', network: false },
  url: { run: cmdUrl, config: true, network: false },
};

function parseArgs(argv) {
  const args = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const name = a.slice(2);
      if (['all', 'force'].includes(name)) flags[name] = true;
      else flags[name] = argv[++i];
    } else args.push(a);
  }
  return { args, flags };
}

async function main(argv, { fetchImpl, cwd = process.cwd(), env = process.env, home = os.homedir() } = {}) {
  const [name, ...rest] = argv;
  if (!name || name === 'help' || name === '--help') return HELP;
  const command = COMMANDS[name];
  if (!command) throw new CliError(`Unknown command "${name}". Run \`onshape-fs help\`.`);
  const { args, flags } = parseArgs(rest);
  let root = findProjectRoot(cwd) || '';
  let config = null;
  if (command.config === true) { config = loadConfig(root); } else if (command.config === 'optional' && root) { config = loadConfig(root); }
  const client = command.network ? makeClient(config, { fetchImpl, env, home }) : null;
  return command.run({ args, flags, root: name === 'init' ? cwd : root, config, client });
}

if (require.main === module) {
  main(process.argv.slice(2)).then((text) => { if (text) process.stdout.write(`${text}\n`); }, (err) => {
    process.stderr.write(`${err.message}\n`);
    process.exit(err instanceof CliError ? err.exitCode : 1);
  });
}

module.exports = { main, parseOnshapeUrl, loadCredentials, Onshape, CliError, hash, featureIdentifier, safeFileName };
