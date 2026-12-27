'use strict';

// `npm test` gives all test files one temp folder and removes it afterwards. Many tests leave their folders behind, and
// where /tmp lives in memory (most Linux desktops) that adds up to hundreds of megabytes of RAM until the next restart.
// The name stays short: a Unix socket path may have at most 107 characters.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

let dir = '';

function globalSetup() {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cc-')));
  Object.assign(process.env, { TMPDIR: dir, TEMP: dir, TMP: dir });
}

function globalTeardown() {
  // A process that is still ending may hold a file on Windows; leftovers are no reason to fail the run.
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); } catch {}
}

module.exports = { globalSetup, globalTeardown };
