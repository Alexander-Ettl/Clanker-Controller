'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { releaseName } = require('../lib/release-name.ts');

test('a pre-release is named after the main release it leads to, and a main release keeps its number', () => {
  assert.deepEqual(['0.7.3', '0.7.12', '0.8.0', '0.6.6', '1.1.1'].map(releaseName), ['0.8.0-beta.3', '0.8.0-beta.12', '0.8.0', '0.6.6', '1.2.0-beta.1']);
});

test('the version in package.json has release notes under its name', () => {
  const { version } = require('../package.json');
  assert.ok(fs.existsSync(path.join(__dirname, '..', '..', '..', 'docs', 'release-notes', `v${releaseName(version)}.md`)), `docs/release-notes/v${releaseName(version)}.md`);
});
