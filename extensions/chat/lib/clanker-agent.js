'use strict';
require('./dev-ts-hook');
const mod = require('./clanker-agent.ts');
if (require.main === module) mod.main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
module.exports = mod;
