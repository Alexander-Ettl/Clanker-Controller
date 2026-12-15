#!/usr/bin/env node
'use strict';
require('./dev-ts-hook');
const mod = require('./clanker-ctl.ts');
if (require.main === module) mod.main();
module.exports = mod;
