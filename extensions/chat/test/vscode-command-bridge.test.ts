'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const bridge = require('../lib/vscode-command-bridge.ts');
const settingsFile = require('../lib/settings-file.ts');
const reactionMcp = require('../lib/reaction-mcp.ts');

test('VSCMD-01: allowlist matching, prefix filtering, and hard-deny overrides even wildcard allowlist', () => {
  const all = [
    'arduino.closeSerialMonitor',
    'arduino.upload',
    'vscode-serial-monitor.stopMonitoring',
    'workbench.action.problems.focus',
    'workbench.action.terminal.focus',
    'workbench.action.terminal.sendSequence',
    'workbench.action.files.deleteFile',
    'workbench.extensions.installExtension',
    'workbench.extensions.uninstallExtension',
    'aiChatPanel.openSettings',
    'editor.action.formatDocument',
  ];

  const listed = bridge.filterAllowedCommands(all, bridge.DEFAULT_ALLOWED_VSCODE_COMMANDS);
  assert.deepEqual(listed.commands, [
    'arduino.closeSerialMonitor',
    'arduino.upload',
    'vscode-serial-monitor.stopMonitoring',
    'workbench.action.problems.focus',
    'workbench.action.terminal.focus',
  ]);

  const arduinoOnly = bridge.filterAllowedCommands(all, bridge.DEFAULT_ALLOWED_VSCODE_COMMANDS, { prefix: 'arduino.' });
  assert.deepEqual(arduinoOnly.commands, ['arduino.closeSerialMonitor', 'arduino.upload']);

  // Even a wildcard `*` allowlist must NEVER permit hard-denied commands.
  const wildcard = bridge.filterAllowedCommands(all, ['*']);
  assert.ok(!wildcard.commands.includes('workbench.action.terminal.sendSequence'));
  assert.ok(!wildcard.commands.includes('workbench.action.files.deleteFile'));
  assert.ok(!wildcard.commands.includes('workbench.extensions.installExtension'));
  assert.ok(!wildcard.commands.includes('workbench.extensions.uninstallExtension'));
  assert.ok(!wildcard.commands.includes('aiChatPanel.openSettings'));
  assert.ok(wildcard.commands.includes('editor.action.formatDocument'));

  // Refusal names the setting to change for non-hard-denied commands.
  const unallowed = bridge.evaluateCommandPolicy('editor.action.formatDocument', bridge.DEFAULT_ALLOWED_VSCODE_COMMANDS);
  assert.equal(unallowed.allowed, false);
  assert.match(unallowed.reason, /aiChatPanel\.allowedVscodeCommands/);

  // Hard-denied command clearly states permanent refusal.
  const sendSeq = bridge.evaluateCommandPolicy('workbench.action.terminal.sendSequence', ['*']);
  assert.equal(sendSeq.allowed, false);
  assert.equal(sendSeq.hardDenied, true);
  assert.match(sendSeq.reason, /permanently disallowed/i);
});

test('VSCMD-01: args validation, permissionMode prompts, session pattern caching, timeout, and audit log', async () => {
  const auditStore = bridge.createAuditStore();
  const auditEvents = [];
  const sessionPatterns = new Set();

  // Bad args (non-array)
  const badArgs = await bridge.executeAllowedCommand({
    id: 'arduino.closeSerialMonitor',
    args: 'not-an-array',
    executeCommand: async () => 'ok',
    auditStore,
    onAudit: (e) => auditEvents.push(e),
    agent: 'codex',
  });
  assert.equal(badArgs.ok, false);
  assert.match(badArgs.error, /array/i);
  assert.equal(auditEvents.at(-1).decision, 'invalid-args');

  // Asking mode prompts once and caches pattern when user selects 'pattern'
  let promptCalls = 0;
  let execCalls = 0;
  const runAsk = (id) => bridge.executeAllowedCommand({
    id,
    args: [{ port: '/dev/ttyACM0' }],
    permissionMode: 'ask',
    sessionPatterns,
    confirmFn: async ({ matchedPattern }) => {
      promptCalls++;
      assert.equal(matchedPattern, 'arduino.*');
      return 'pattern';
    },
    executeCommand: async (cmdId, arg0) => {
      execCalls++;
      return { closed: cmdId, port: arg0.port };
    },
    auditStore,
    onAudit: (e) => auditEvents.push(e),
    agent: 'claude',
  });

  const r1 = await runAsk('arduino.closeSerialMonitor');
  assert.equal(r1.ok, true);
  assert.deepEqual(r1.result, { closed: 'arduino.closeSerialMonitor', port: '/dev/ttyACM0' });
  assert.equal(promptCalls, 1);

  const r2 = await runAsk('arduino.upload');
  assert.equal(r2.ok, true);
  assert.equal(promptCalls, 1, 'second matching command reuses session pattern approval');
  assert.equal(execCalls, 2);

  // Timeout enforcement
  const timedOut = await bridge.executeAllowedCommand({
    id: 'workbench.action.problems.focus',
    timeoutMs: 500,
    executeCommand: () => new Promise(() => {}),
    auditStore,
    onAudit: (e) => auditEvents.push(e),
    agent: 'gemini',
  });
  assert.equal(timedOut.ok, false);
  assert.match(timedOut.error, /timed out/i);
  assert.equal(auditEvents.at(-1).decision, 'error');
  assert.ok(auditStore.list().length >= 4);
});

test('VSCMD-01: allowedVscodeCommands is protected in settings-file, application-scoped, and hard-denies task/debug/terminal bypasses', () => {
  assert.ok(settingsFile.PROTECTED.has('aiChatPanel.allowedVscodeCommands'));
  assert.ok(reactionMcp.INSPECT_TOOL.inputSchema.properties.target.enum.includes('vscode.commands'));
  assert.ok(reactionMcp.APPLY_TOOL.inputSchema.properties.op.enum.includes('vscode.command'));
  const pkg = require('../package.json');
  assert.equal(pkg.contributes.configuration.properties['aiChatPanel.allowedVscodeCommands'].scope, 'application');
  for (const dangerous of [
    'workbench.action.terminal.paste',
    'workbench.action.terminal.newWithCommand',
    'workbench.action.tasks.reRunTask',
    'workbench.action.tasks.build',
    'workbench.action.debug.start',
    'deleteFolder',
    'workbench.files.action.deleteFile',
    'workbench.action.openSettingsJson',
  ]) {
    const res = bridge.evaluateCommandPolicy(dangerous, ['*']);
    assert.equal(res.allowed, false, `${dangerous} must be hard-denied`);
    assert.equal(res.hardDenied, true, `${dangerous} must set hardDenied`);
  }
  const t0 = Date.now();
  assert.equal(bridge.globToRegExp('a**********b').test('a' + 'x'.repeat(100) + 'c'), false);
  assert.ok(Date.now() - t0 < 200, 'repeated wildcards must not cause catastrophic backtracking');
});
