'use strict';
require('./dev-ts-hook');
const mod = require('./clanker-preview.ts');
if (require.main === module) mod.main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (err) => { console.error(err?.message || String(err)); process.exitCode = 1; });
module.exports = mod;
