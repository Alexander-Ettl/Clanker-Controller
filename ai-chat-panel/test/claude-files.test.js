'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { claudeFiles } = require('../lib/quota-sources.js');

test('Claude state: CLAUDE_CONFIG_DIR wins, then ~/.claude.json, then the synced folder', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-files-'));
  try {
    assert.equal(claudeFiles('/h', '/custom').state, path.join('/custom', '.claude.json'));
    assert.equal(claudeFiles(home, '').dir, path.join(home, 'Nextcloud', 'ClaudeConfig'), 'nothing installed here: the synced folder');
    fs.writeFileSync(path.join(home, '.claude.json'), '{}');
    assert.deepEqual(claudeFiles(home, ''), {
      dir: path.join(home, '.claude'), state: path.join(home, '.claude.json'), credentials: path.join(home, '.claude', '.credentials.json'),
    });
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});
