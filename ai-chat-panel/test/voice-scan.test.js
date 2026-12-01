'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { scanProject } = require('../lib/voice-scan');

const project = (files) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-scan-'));
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), text);
  }
  return root;
};

test('a scan finds the project name, packages and its own identifiers, not ordinary words or API calls', async () => {
  const root = project({
    'package.json': JSON.stringify({ name: 'visor-app', dependencies: { astro: '^5', '@astrojs/tailwind': '^6', 'left-pad': '1' } }),
    'src/PlantSimulator.ts': 'export class PlantSimulator { runTick() { document.getElementById("x").addEventListener("click", handleBufferDeadlock); } }\nfunction handleBufferDeadlock() {}',
    'src/other.js': 'import { PlantSimulator } from "./PlantSimulator"; const sim = new PlantSimulator(); handleBufferDeadlock(sim); oneOffLocalName();',
    'node_modules/dep/index.js': 'class ShouldNeverAppear {} ShouldNeverAppear; ShouldNeverAppear;',
    '.env': 'SecretToken=abc',
  });
  try {
    const { terms, stats } = await scanProject(root, { name: 'Visor' });
    assert.equal(terms[0], 'Visor');
    for (const wanted of ['astro', 'astrojs', 'tailwind', 'PlantSimulator', 'handleBufferDeadlock']) assert.ok(terms.includes(wanted), `${wanted} in ${terms}`);
    for (const unwanted of ['getElementById', 'addEventListener', 'ShouldNeverAppear', 'oneOffLocalName', 'SecretToken', 'left']) assert.ok(!terms.includes(unwanted), `${unwanted} not in ${terms}`);
    assert.equal(stats.truncated, false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('a scan stops at its limits on a big project', async () => {
  const files = {};
  for (let index = 0; index < 40; index++) files[`src/file${index}.js`] = `class SharedWidgetThing {}\nSharedWidgetThing; helperThing${index}Value();\n`;
  const root = project(files);
  try {
    const capped = await scanProject(root, { limits: { files: 10, terms: 5 } });
    assert.equal(capped.stats.truncated, true);
    assert.ok(capped.stats.files <= 10);
    assert.ok(capped.terms.length <= 5);
    assert.ok(capped.terms.includes('SharedWidgetThing'));
    assert.equal((await scanProject(root, { limits: { fileBytes: 10 } })).stats.files, 0, 'files over the size cap are skipped');
    assert.deepEqual((await scanProject(path.join(root, 'missing'))).terms, []);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('a scan keeps doc proper nouns even when code uses them in lowercase, extracts project brand words, and skips noise', async () => {
  const root = project({
    'src/app.js': 'const clanker = 1; const antigravity = 2; const codex = 3; const cpu = 4; const dom = 5; console.log(clanker, antigravity, codex, cpu, dom);',
    'src/more.js': 'const x = { clanker: 1, antigravity: 2, codex: 3 }; const CPU = 1; const DOM = 2; const UTC = 3; SyntaxError; ResizeObserver;',
    'docs/a.md': 'We build Clanker Controller to drive Codex and Antigravity inside Dynamic Island.\nUses CPU and DOM metrics.\n',
    'docs/b.md': 'Inside Clanker Controller, both Codex and Antigravity run in Dynamic Island.\nChecking CPU and DOM stats.\n',
    'docs/c.md': 'Users open Clanker Controller for Codex and Antigravity with Dynamic Island.\nLogs CPU and DOM.\n',
    'docs/d.md': 'Switch between Codex and Antigravity directly in Clanker.\nAlso Clanker works offline.\n',
  });
  try {
    const { terms } = await scanProject(root, { name: 'Clanker Controller' });
    assert.equal(terms[0], 'Clanker Controller');
    for (const wanted of ['Clanker', 'Codex', 'Antigravity', 'Dynamic Island']) assert.ok(terms.includes(wanted), `${wanted} in ${terms}`);
    for (const unwanted of ['Controller', 'Island', 'CPU', 'DOM', 'UTC', 'SyntaxError', 'ResizeObserver']) assert.ok(!terms.includes(unwanted), `${unwanted} not in ${terms}`);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
