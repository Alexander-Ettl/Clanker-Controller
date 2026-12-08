'use strict';

let readEnabled = () => true;

function configureCliTelemetry(readSetting) {
  readEnabled = readSetting;
}

function cliTelemetry(agent) {
  if (readEnabled() === false) {
    if (agent === 'codex') return {
      args: ['-c', 'analytics.enabled=false', '-c', 'otel.exporter=none', '-c', 'otel.metrics_exporter=none', '-c', 'otel.trace_exporter=none'],
      env: { DO_NOT_TRACK: '1' },
    };
    if (agent === 'claude') return {
      args: [],
      env: { DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1', CLAUDE_CODE_ENABLE_TELEMETRY: '0', DO_NOT_TRACK: '1' },
    };
    if (agent === 'gemini') return {
      args: ['--settings', '{"showFeedbackSurvey":false}'],
      env: { DO_NOT_TRACK: '1' },
    };
    if (agent === 'copilot') return {
      args: [],
      env: {
        COPILOT_TELEMETRY_DISABLED: 'true',
        COPILOT_INSTALLATION_TELEMETRY: 'false',
        COPILOT_OTEL_ENABLED: 'false',
        GH_TELEMETRY: 'false',
        DO_NOT_TRACK: '1',
      },
    };
    if (agent === 'grok') return {
      args: [],
      env: {
        GROK_TELEMETRY_ENABLED: 'false',
        GROK_TELEMETRY_TRACE_UPLOAD: 'false',
        GROK_EXTERNAL_OTEL: '0',
        DISABLE_TELEMETRY: '1',
        DISABLE_ERROR_REPORTING: '1',
        DO_NOT_TRACK: '1',
      },
    };
    if (agent === 'cloudflared') return {
      args: ['--no-autoupdate', '--management-diagnostics=false'],
      env: { NO_AUTOUPDATE: 'true' },
    };
  }
  return { args: [], env: {} };
}

module.exports = { configureCliTelemetry, cliTelemetry };
