'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { configureCliTelemetry, cliTelemetry } = require('../lib/cli-telemetry.js');

test('telemetry respects CLI defaults unless explicitly turned off', () => {
  const all = ['codex', 'claude', 'gemini', 'copilot', 'grok', 'cloudflared'];
  for (const agent of all) assert.deepEqual(cliTelemetry(agent), { args: [], env: {} });
  configureCliTelemetry(() => undefined);
  for (const agent of all) assert.deepEqual(cliTelemetry(agent), { args: [], env: {} });
  configureCliTelemetry(() => false);
  assert.ok(cliTelemetry('codex').args.includes('analytics.enabled=false'));
  assert.equal(cliTelemetry('codex').env.DO_NOT_TRACK, '1');
  assert.equal(cliTelemetry('claude').env.DISABLE_TELEMETRY, '1');
  assert.equal(cliTelemetry('claude').env.DO_NOT_TRACK, '1');
  assert.deepEqual(cliTelemetry('gemini'), { args: ['--settings', '{"showFeedbackSurvey":false}'], env: { DO_NOT_TRACK: '1' } });
  assert.equal(cliTelemetry('copilot').env.COPILOT_TELEMETRY_DISABLED, 'true');
  assert.equal(cliTelemetry('copilot').env.COPILOT_INSTALLATION_TELEMETRY, 'false');
  assert.equal(cliTelemetry('copilot').env.GH_TELEMETRY, 'false');
  assert.equal(cliTelemetry('grok').env.GROK_TELEMETRY_ENABLED, 'false');
  assert.equal(cliTelemetry('grok').env.GROK_TELEMETRY_TRACE_UPLOAD, 'false');
  assert.equal(cliTelemetry('grok').env.GROK_EXTERNAL_OTEL, '0');
  assert.equal(cliTelemetry('grok').env.DISABLE_TELEMETRY, '1');
  assert.ok(cliTelemetry('cloudflared').args.includes('--no-autoupdate'));
  assert.equal(cliTelemetry('cloudflared').env.NO_AUTOUPDATE, 'true');
  configureCliTelemetry(() => true);
  for (const agent of all) assert.deepEqual(cliTelemetry(agent), { args: [], env: {} });
});
