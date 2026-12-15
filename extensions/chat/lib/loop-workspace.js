'use strict';
require('./dev-ts-hook');
const mod = require('./loop-workspace.ts');
if (require.main === module && process.argv[2] === "--prepare") mod._runPrepareCli();
module.exports = mod;
