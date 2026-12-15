'use strict';

const { parentPort, workerData } = require('node:worker_threads');
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { loadModule } = require('./vendor/hunspell');
const { fold } = require('../webview-src/scripts/prose-mask.ts');
const { TECH_DICTIONARY } = require('./tech-dictionary.ts');

const dictionaries = [
  ['en_US', 'dictionary-en@4.0.0'],
  ['de_DE', 'dictionary-de@3.0.0'],
];
async function cached(name, pkg, type) {
  const file = path.join(workerData, `${name}.${type}`);
  try { return await fs.readFile(file); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const response = await fetch(`https://cdn.jsdelivr.net/npm/${pkg}/index.${type}`, { signal: AbortSignal.timeout(20000), redirect: 'error' });
  if (!response.ok) throw new Error(`Could not download ${name} (${response.status}).`);
  const data = Buffer.from(await response.arrayBuffer());
  if (!data.length || data.length > 12 * 1024 * 1024) throw new Error(`Invalid ${name} dictionary.`);
  const temp = `${file}.${randomUUID()}.tmp`;
  try { await fs.writeFile(temp, data); await fs.rename(temp, file); }
  finally { await fs.rm(temp, { force: true }).catch(() => {}); }
  return data;
}

let loading, retryAt = 0, lastError;
function load() {
  if (!loading && Date.now() < retryAt) return Promise.reject(lastError);
  loading ||= (async () => {
    await fs.mkdir(workerData, { recursive: true });
    const factory = await loadModule();
    return Promise.all(dictionaries.map(async ([name, pkg]) => {
      const [aff, dic] = await Promise.all(['aff', 'dic'].map(type => cached(name, pkg, type)));
      const engine = factory.create(factory.mountBuffer(aff, `${name}.aff`), factory.mountBuffer(dic, `${name}.dic`));
      if (typeof engine.addWord === 'function') {
        for (const term of TECH_DICTIONARY) {
          try { engine.addWord(term); } catch { /* ignore unsupported word form */ }
        }
      }
      return engine;
    }));
  })().catch(error => {
    loading = null;
    retryAt = Date.now() + 15000;
    lastError = error;
    throw error;
  });
  return loading;
}
const requests = new Set();
parentPort.on('message', async ({ id, check, suggest, cancel }) => {
  if (cancel) { requests.delete(id); return; }
  requests.add(id);
  try {
    const engines = await load();
    if (!requests.has(id)) return;
    const query = typeof suggest === 'string' ? suggest.replace(/’/g, "'") : '';
    const result = suggest
      ? [...new Set(engines.flatMap(engine => engine.suggest(query).slice(0, 5)))].slice(0, 10)
      : check.filter(word => {
          const ascii = word.replace(/’/g, "'");
          return !engines.some(engine => engine.spell(word) || (ascii !== word && engine.spell(ascii)) || engine.spell(fold(ascii)));
        });
    parentPort.postMessage({ id, result });
  } catch (error) { if (requests.has(id)) parentPort.postMessage({ id, error: error.message }); }
  finally { requests.delete(id); }
});
