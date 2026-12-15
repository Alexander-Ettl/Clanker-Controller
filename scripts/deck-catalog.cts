'use strict';
// The model catalog the deck's copy of the chat page shows: the test fixture's, with Sonnet named the way the CLI names it,
// so the picker reads "Claude Sonnet High". Shared by build-deck-ui.mts and compare-deck-ui.mjs.
const path = require('node:path');
const panel = path.resolve(__dirname, '..', 'extensions', 'chat');
const { parseClaudeModels, parseCodexModels, parseAgyModels } = require(path.join(panel, 'lib', 'cli-tools.ts'));
const { setModelCatalog, setFavoriteModels } = require(path.join(panel, 'lib', 'model-catalog.ts'));
function seed() {
  const catalog = [
    ...parseClaudeModels(JSON.stringify({ type: 'control_response', response: { request_id: 'model-discovery', response: { models: [
      { value: 'default', resolvedModel: 'claude-opus-5-5', displayName: 'Opus 5.5', supportedEffortLevels: ['medium'] },
      { value: 'sonnet', resolvedModel: 'claude-sonnet-5-5', displayName: 'Sonnet', supportedEffortLevels: ['high'] },
    ] } } })),
    ...parseCodexModels(JSON.stringify({ models: [{ slug: 'gpt-6.1-sol', display_name: 'GPT-6.1-Sol', visibility: 'list', default_reasoning_level: 'high', supported_reasoning_levels: [{ effort: 'high' }] }] })),
    ...parseAgyModels('gemini-3.8-flash-high\tGemini 3.8 Flash (High)'),
  ];
  setModelCatalog(catalog); setFavoriteModels(catalog);
}
module.exports = { seed };
