'use strict';

/**
 * Clanker's settings as one plain JSON file, kept in step with the editor's `aiChatPanel.*` settings.
 *
 *   settings -> file: every change in Settings (or settings.json) rewrites the file.
 *   file -> settings: saving the file, from the editor or from an agent, applies it at once.
 *
 * The extension and the agents read the live editor settings, so an applied edit needs no restart.
 * A bad file changes nothing and reports why. Settings that grant power (PROTECTED) are only taken from an
 * explicit Import, never from a silent edit of the file, so an agent can't widen its own permissions.
 */

const fs = require('node:fs');
const path = require('node:path');

const FILE = 'clanker-settings.json';
const SCHEMA_FILE = 'clanker-settings.schema.json';
const PREFIX = 'aiChatPanel.';
const META_KEYS = new Set(['$schema', '_help']);
const PROTECTED = new Set(['aiChatPanel.permissionMode', 'aiChatPanel.verifyCommand', 'aiChatPanel.allowedVscodeCommands', 'aiChatPanel.policyHookEnabled', 'aiChatPanel.policyHookCommand', 'aiChatPanel.syncChatsThrough']);
const HELP = 'Edit a value and save: Clanker applies it at once. Set a value to null to reset it to its default. '
  + 'Allowed values are listed in clanker-settings.schema.json. permissionMode, verifyCommand, and allowedVscodeCommands are only applied from Settings > Developer > Import.';

const RECOMMENDED_SETTINGS = Object.freeze({
  enableEditorShortcuts: true,
  openChatOnStartup: true,
  oomGuard: true,
  autoUpdateClis: true,
  sessionWarmup: true,
  chatNames: 'groq',
  detailLevel: 2,
});

async function applyRecommendedSettings(config, target) {
  const applied = [], skipped = [], errors = [];
  for (const [key, value] of Object.entries(RECOMMENDED_SETTINGS)) {
    const inspected = config.inspect(key);
    if (!inspected) { errors.push(`${key} is unavailable.`); continue; }
    if (['globalValue', 'workspaceValue', 'workspaceFolderValue', 'globalLanguageValue', 'workspaceLanguageValue', 'workspaceFolderLanguageValue']
      .some(scope => inspected[scope] !== undefined)) {
      skipped.push(key);
      continue;
    }
    if (config.get(key) === value) continue;
    try { await config.update(key, value, target); applied.push(key); }
    catch (error) { errors.push(`${key}: ${error.message}`); }
  }
  return { ok: !errors.length, applied, skipped, errors };
}

/** The setting definitions from the extension's package.json, in file order. */
function schemaFrom(pkg) {
  const cfg = pkg?.contributes?.configuration;
  const props = (Array.isArray(cfg) ? Object.assign({}, ...cfg.map((c) => c.properties)) : cfg?.properties) || {};
  const out = {};
  for (const [key, def] of Object.entries(props)) if (key.startsWith(PREFIX)) out[key] = def;
  return out;
}

const typeOf = (value) => (value === null ? 'null' : Array.isArray(value) ? 'array' : Number.isInteger(value) ? 'integer' : typeof value);
const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** A problem with `value` for this definition, or ''. */
function problem(def, value) {
  const types = [].concat(def.type || []);
  if (types.length) {
    const got = typeOf(value);
    if (!types.some((t) => t === got || (t === 'number' && got === 'integer'))) return `must be ${types.join(' or ')}, not ${got}`;
  }
  if (def.enum && !def.enum.some((item) => sameJson(item, value))) return `must be one of ${def.enum.map((item) => JSON.stringify(item)).join(', ')}`;
  if (Array.isArray(value)) {
    if (def.items) {
      for (const [index, item] of value.entries()) {
        const why = problem(def.items, item);
        if (why) return `item ${index + 1} ${why}`;
      }
    }
    if (def.uniqueItems && new Set(value.map(item => JSON.stringify(item))).size !== value.length) return 'must contain unique items';
  }
  if (typeof value === 'number') {
    if (def.minimum !== undefined && value < def.minimum) return `must be at least ${def.minimum}`;
    if (def.maximum !== undefined && value > def.maximum) return `must be at most ${def.maximum}`;
  }
  return '';
}

/** JSON.parse's message, with "line N, column M" added when this Node doesn't say it, so the user can find the typo. */
function parseError(text, error) {
  if (/line \d+/.test(error.message)) return error.message;
  const found = /position (\d+)/.exec(error.message);
  if (!found) return error.message;
  const before = text.slice(0, Number(found[1]));
  return `${error.message} (line ${before.split('\n').length}, column ${before.length - before.lastIndexOf('\n')})`;
}

/** Check a file's text against the definitions. Nothing is applied. `values` maps key -> value, null meaning reset. */
function validate(text, schema) {
  let input;
  try { input = JSON.parse(text); } catch (error) { return { ok: false, errors: [`Not valid JSON: ${parseError(text, error)}`], values: {} }; }
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, errors: ['The file must be one JSON object of settings.'], values: {} };
  const errors = [];
  const values = {};
  for (const [key, value] of Object.entries(input)) {
    if (META_KEYS.has(key)) continue;
    const def = schema[key];
    if (!def) { errors.push(`${key}: no such setting`); continue; }
    if (value === null) { values[key] = null; continue; }
    const why = problem(def, value);
    if (why) errors.push(`${key}: ${why}`); else values[key] = value;
  }
  return { ok: errors.length === 0, errors, values };
}

/** The JSON Schema the editor uses to complete and check the file. */
function jsonSchema(schema) {
  const properties = { $schema: { type: 'string' }, _help: { type: 'string' } };
  for (const [key, def] of Object.entries(schema) as [string, any][]) {
    const { type, enum: options, default: fallback, minimum, maximum, items, uniqueItems, markdownDescription, description } = def;
    properties[key] = { type: [].concat(type || []).concat('null'), ...(options ? { enum: [...options, null] } : {}), ...(minimum !== undefined ? { minimum } : {}), ...(maximum !== undefined ? { maximum } : {}), ...(items ? { items } : {}), ...(uniqueItems ? { uniqueItems } : {}), default: fallback, description: description || markdownDescription || '' };
  }
  return { $schema: 'http://json-schema.org/draft-07/schema#', title: 'Clanker Controller settings', type: 'object', properties, additionalProperties: false };
}

function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.tmp`;
  fs.writeFileSync(temporary, text);
  fs.renameSync(temporary, file);
}

/**
 * @param {{ dir: string, schema: object, get: (key: string) => any, set: (key: string, value: any) => Promise<void>,
 *   onResult?: (result: object) => void, log?: (message: string) => void, debounceMs?: number }} options
 */
function createSettingsFile({ dir, schema, get, set, onResult = (_result?: any) => {}, log = (_message?: any) => {}, debounceMs = 200 }: Record<string, any>) {
  const file = path.join(dir, FILE);
  const schemaFile = path.join(dir, SCHEMA_FILE);
  let lastWritten = null;
  let timer = null;
  let watcher = null;
  let applying: Promise<any> = Promise.resolve();

  const values = () => Object.fromEntries(Object.keys(schema).map((key) => [key, get(key)]));
  const render = () => `${JSON.stringify({ $schema: `./${SCHEMA_FILE}`, _help: HELP, ...values() }, null, 2)}\n`;
  const read = () => { try { return fs.readFileSync(file, 'utf8'); } catch { return null; } };
  /** Does this text hold exactly the current settings (ignoring layout and the meta keys)? */
  const inStep = (text) => {
    const check = validate(text, schema);
    if (!check.ok) return false;
    const live = values();
    return Object.keys(live).every((key) => (key in check.values ? check.values[key] !== null && sameJson(check.values[key], live[key]) : false));
  };

  function write() {
    const text = render();
    lastWritten = text;
    writeAtomic(file, text);
    const wanted = `${JSON.stringify(jsonSchema(schema), null, 2)}\n`;
    let had = null;
    try { had = fs.readFileSync(schemaFile, 'utf8'); } catch { /* first run */ }
    if (had !== wanted) writeAtomic(schemaFile, wanted);
  }

  /** Settings -> file. Leaves a file with a typo alone so it can be fixed. */
  function sync() {
    const current = read();
    if (current !== null && current.trim() && !validate(current, schema).ok) return false;
    if (current !== null && inStep(current)) return false;
    try { write(); return true; } catch (error) { log(`Settings file: could not write (${error.message})`); return false; }
  }

  /** Text -> settings. `trusted` is an explicit Import, which may also change PROTECTED settings. */
  function applyText(text, { trusted = false, source = 'file' } = {}) {
    const run = async () => {
      const check = validate(text, schema);
      if (!check.ok) return { ok: false, source, applied: [], skipped: [], errors: check.errors };
      const applied = [];
      const skipped = [];
      const errors = [];
      for (const [key, value] of Object.entries(check.values)) {
        const next = value === null ? undefined : value;
        const change = next !== undefined && !sameJson(next, get(key));
        // null resets to the default; it is a change only when the key currently differs from it.
        const resets = next === undefined && !sameJson(get(key), schema[key].default);
        if (!change && !resets) continue;
        if (PROTECTED.has(key) && !trusted) { skipped.push(key); continue; }
        try { await set(key, next); applied.push(key); } catch (error) { errors.push(`${key}: ${error.message}`); }
      }
      // The file must never claim a protected value that isn't in force, nor keep a null that was applied.
      if (skipped.length || applied.length) sync();
      return { ok: errors.length === 0, source, applied, skipped, errors };
    };
    applying = applying.then(run, run);
    return applying;
  }

  async function onFileEvent() {
    const text = read();
    if (text === null || !text.trim() || text === lastWritten) return;
    const result = await applyText(text);
    if (result.applied.length || result.skipped.length || !result.ok) {
      log(`Settings file: applied ${result.applied.join(', ') || 'nothing'}${result.skipped.length ? `; held ${result.skipped.join(', ')}` : ''}${result.errors.length ? `; ${result.errors.join('; ')}` : ''}`);
      onResult({ action: 'watch', ...result });
    }
  }

  function start() {
    sync();
    try {
      watcher = fs.watch(dir, (_event, name) => {
        if (name !== FILE) return;
        clearTimeout(timer);
        timer = setTimeout(() => void onFileEvent(), debounceMs);
      });
      watcher.on('error', () => {});
    } catch (error) { log(`Settings file: not watching (${error.message})`); }
  }

  function dispose() { clearTimeout(timer); watcher?.close(); watcher = null; }

  /** A file that no longer parses or checks is moved aside and rewritten from the live settings. Returns where it went, or null. */
  function repair(now = Date.now()) {
    const current = read();
    if (current === null || !current.trim() || validate(current, schema).ok) return null;
    const aside = `${file}.broken-${new Date(now).toISOString().replace(/[:.]/g, '-')}`;
    fs.renameSync(file, aside);
    write();
    return aside;
  }

  /** Every setting back to its default. The values being replaced are saved first, in a file Import can read. */
  async function resetAll(now = Date.now()) {
    const backup = path.join(dir, `clanker-settings.backup-${new Date(now).toISOString().replace(/[:.]/g, '-')}.json`);
    fs.writeFileSync(backup, render());
    const result = await applyText(JSON.stringify(Object.fromEntries(Object.keys(schema).map((key) => [key, null]))), { trusted: true, source: 'reset' });
    return { ...result, backup };
  }

  return { file, schemaFile, start, dispose, sync, repair, resetAll, applyText, text: () => { sync(); return read() ?? render(); }, values };
}

module.exports = { FILE, SCHEMA_FILE, PREFIX, PROTECTED, HELP, schemaFrom, validate, jsonSchema, createSettingsFile, applyRecommendedSettings };
