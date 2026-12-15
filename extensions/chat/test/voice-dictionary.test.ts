'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { addTerm, listEnabledTerms, vocabulary } = require('../lib/voice-dictionary.ts');

test('accepting a casing correction updates the saved spelling without creating a duplicate', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-dictionary-'));
  const paths = { dictionaryFile: path.join(dir, 'words.json') };
  try {
    addTerm(paths, 'simtalk');
    addTerm(paths, 'SimTalk');
    assert.deepEqual(listEnabledTerms(paths), ['simtalk'], 'ordinary duplicate additions preserve spelling');
    addTerm(paths, 'SimTalk', { replaceSpelling: true });
    assert.deepEqual(listEnabledTerms(paths), ['SimTalk']);
    assert.deepEqual(await vocabulary(paths, path.join(dir, 'missing.db')), ['SimTalk'], 'next recording uses the accepted spelling');
    assert.equal(JSON.parse(fs.readFileSync(paths.dictionaryFile, 'utf8')).terms.length, 1);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('dictionary write failures reach the caller', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-dictionary-'));
  try {
    const blocked = path.join(dir, 'blocked');
    fs.mkdirSync(blocked);
    assert.throws(() => addTerm({ dictionaryFile: blocked }, 'Tecnomatix'));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a pasted link never teaches the dictionary, in a corrected draft or a typed message', () => {
  const { learnedTerms } = require('../lib/voice-learn.ts');
  const link = 'https://github.com/acme-corp/retry-worker/pull/4821?diff=split www.fabrikam-cloud.de/docs/BackoffGuide mail@northwind-robotics.com';
  assert.deepEqual(learnedTerms('check the backoff', `check the backoff ${link}`), []);
  assert.deepEqual(learnedTerms('see tech no matrix', `see Tecnomatix ${link}`), ['Tecnomatix']);
});

test('voice dictionary: terms are added once, listed when enabled, and merged without repeats', async () => {
  const dictionary = require('../lib/voice-dictionary.ts');
  const dictionaryFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ai-chat-panel-dict-')), 'dict.json');
  assert.deepEqual(dictionary.listEnabledTerms({ dictionaryFile }), [], 'a missing file is an empty dictionary');
  dictionary.addTerm({ dictionaryFile }, 'Tecnomatix');
  dictionary.addTerm({ dictionaryFile }, 'tecnomatix ');
  assert.deepEqual(dictionary.listEnabledTerms({ dictionaryFile }), ['Tecnomatix']);
  assert.throws(() => dictionary.addTerm({ dictionaryFile }, ''), /empty/);
  assert.throws(() => dictionary.addTerm({ dictionaryFile }, 'x'.repeat(61)), /60/);
  process.env.OPENWHISPR_DB_PATH = path.join(os.tmpdir(), 'no-such-openwhispr.db');
  assert.deepEqual(await dictionary.vocabulary({ dictionaryFile }), ['Tecnomatix']);
  delete process.env.OPENWHISPR_DB_PATH;
});
