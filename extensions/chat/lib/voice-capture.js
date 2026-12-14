'use strict';

// Shared native recording: Electron webviews cannot request microphone permissions.
// Installed packages bundle it at ./voice-router/lib (scripts/install-extension.mjs); a source checkout uses the sibling folder.
const path = require('node:path');
const { voiceRouterDir } = require('./paths.ts');

module.exports = require(path.join(voiceRouterDir(), 'lib', 'native-capture.cjs'));
