'use strict';

// Queries Antigravity's running language server for slash commands, reusing the
// shared multi-account LS discovery and Connect-RPC connection in `antigravity-quota.js`.

async function fetchAntigravitySlashCommands(options: number | { timeoutMs?: number } = 1500) {
  const timeoutMs = typeof options === 'number'
    ? options
    : (options && typeof options.timeoutMs === 'number' ? options.timeoutMs : 1500);
  const { callLanguageServer } = require('./antigravity-quota.ts');
  const payload = JSON.stringify({
    cascadeConfig: {
      plannerConfig: {
        planModel: 'MODEL_PLACEHOLDER_M16',
      },
    },
  });
  const res = await callLanguageServer('GetSlashCommands', { payload, timeoutMs });
  if (res && Array.isArray(res.commands)) {
    return res.commands
      .map((c) => ({
        name: c.name || c.info?.name,
        description: c.description || c.title || '',
        type: c.type || c.info?.type || '',
      }))
      .filter((c) => c.name);
  }
  return null;
}

function clearCachedConnection() {
  require('./antigravity-quota.ts').resetConnection();
}

module.exports = {
  clearCachedConnection,
  fetchAntigravitySlashCommands,
};
