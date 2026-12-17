'use strict';

const path = require('node:path');
module.exports = (request, { prompt }) => {
  const mode = /MODE:(ok|fail|hang)/.exec(prompt)?.[1] || 'ok';
  return { command: process.execPath, args: [path.join(__dirname, 'clanker-agent-fake.ts'), mode], env: {}, input: '' };
};
