'use strict';
require('./dev-ts-hook');
const mod = require('./reaction-mcp.ts');
if (require.main === module) mod.serve();
module.exports = mod;
