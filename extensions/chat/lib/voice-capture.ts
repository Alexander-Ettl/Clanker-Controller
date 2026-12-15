'use strict';

// Shared native recording: Electron webviews cannot request microphone permissions.
// Installed packages bundle it at ./voice-router/lib (scripts/install-extension.mjs); a source checkout uses the sibling folder.
const fs = require('node:fs');
const path = require('node:path');
const { voiceRouterDir } = require('./paths.ts');

const libDir = path.join(voiceRouterDir(), 'lib');
const target = fs.existsSync(path.join(libDir, 'native-capture.cts'))
  ? path.join(libDir, 'native-capture.cts')
  : path.join(libDir, 'native-capture.cjs');
module.exports = require(target);
