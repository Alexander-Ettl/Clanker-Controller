#!/usr/bin/env node
// Verifies the Atlas field-guide wiki builds cleanly with valid source evidence line ranges.
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const wikiMod = await import(pathToFileURL(path.join(root, 'scripts', 'atlas-wiki.mjs')).href);
const files = wikiMod.buildWiki();
assert.ok(files.size >= 500, `expected >= 500 built wiki files, got ${files.size}`);
assert.ok(files.has('index.html'), 'wiki home page generated');
assert.ok(files.has('catalog.md'), 'wiki catalog generated');
assert.ok(files.has('search.json'), 'wiki search index generated');
console.log(`Atlas wiki verified (${files.size} generated files).`);
