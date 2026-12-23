'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const ui = require('../webview-src/scripts/clanker-ui-blocks.ts');

test('SUPPORTED_TYPES includes slider, sequence, and heatmap', () => {
  assert.equal(ui.SUPPORTED_TYPES.has('slider'), true);
  assert.equal(ui.SUPPORTED_TYPES.has('sequence'), true);
  assert.equal(ui.SUPPORTED_TYPES.has('heatmap'), true);
});

test('slider prepareSpec validates local paths and data URIs and rejects remote URLs under strict CSP', () => {
  const okLocal = ui.prepareSpec({
    type: 'slider',
    title: 'Before vs After',
    before: 'file:///tmp/before.png',
    after: { src: '/tmp/after.png', label: 'New' },
    beforeLabel: 'Old',
    initial: 35,
  });
  assert.equal(okLocal.ok, true);
  assert.equal(okLocal.normalized.before.src, '/tmp/before.png');
  assert.equal(okLocal.normalized.before.label, 'Old');
  assert.equal(okLocal.normalized.after.src, '/tmp/after.png');
  assert.equal(okLocal.normalized.after.label, 'New');
  assert.equal(okLocal.normalized.initial, 35);

  const okData = ui.prepareSpec({
    type: 'slider',
    before: 'data:image/png;base64,iVBORw0KGgo=',
    after: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
  });
  assert.equal(okData.ok, true);

  const blockedRemote = ui.prepareSpec({
    type: 'slider',
    before: 'https://example.com/a.png',
    after: '/tmp/b.png',
  });
  assert.equal(blockedRemote.ok, false);

  const blockedScript = ui.prepareSpec({
    type: 'slider',
    before: 'javascript:alert(1)',
    after: '/tmp/b.png',
  });
  assert.equal(blockedScript.ok, false);
});

test('sequence prepareSpec supports tuple shorthands, string actors, self-messages, and dividers', () => {
  const res = ui.prepareSpec({
    type: 'sequence',
    title: 'RPC Flow',
    actors: ['Webview', { id: 'host', label: 'Extension Host', detail: 'Node' }],
    messages: [
      ['Webview', 'host', 'sendTurn'],
      { divider: 'Execution' },
      { from: 'host', to: 'daemon', label: 'StartTurn', kind: 'async' },
      { from: 'daemon', to: 'daemon', label: 'Check cache' },
      { from: 'daemon', to: 'Webview', label: 'delta', kind: 'reply', status: 'done' },
    ],
  });
  assert.equal(res.ok, true);
  assert.equal(res.normalized.actors.length, 3); // daemon auto-registered
  assert.equal(res.normalized.messages.length, 5);
  assert.equal(res.normalized.messages[1].kind, 'divider');
  assert.equal(res.normalized.messages[3].from, res.normalized.messages[3].to);
  assert.equal(res.normalized.messages[4].status, 'ok');

  const tooFew = ui.prepareSpec({ type: 'sequence', actors: ['Solo'], messages: [] });
  assert.equal(tooFew.ok, false);
});

test('heatmap prepareSpec supports both 2D matrices and calendar date cells', () => {
  const matrix = ui.prepareSpec({
    type: 'heatmap',
    title: 'Pass Rate',
    xLabels: ['Mon', 'Tue', 'Wed'],
    yLabels: ['Unit', 'UI'],
    values: [[100, 95, null], [88, 92, 99]],
    unit: '%',
    scale: 'green',
  });
  assert.equal(matrix.ok, true);
  assert.equal(matrix.normalized.scale, 'positive');
  assert.equal(matrix.normalized.min, 88);
  assert.equal(matrix.normalized.max, 100);
  assert.equal(matrix.normalized.grid[0][2].value, null);

  const cal = ui.prepareSpec({
    type: 'heatmap',
    title: 'Daily Commits',
    cells: [
      { date: '2026-12-07', value: 4, note: '4 commits' },
      { date: '2026-12-09', value: 11 },
      { date: '2026-12-14', value: 7 },
    ],
  });
  assert.equal(cal.ok, true);
  assert.equal(cal.normalized.calendarMode, true);
  assert.equal(cal.normalized.yLabels.length, 7);
  assert.equal(cal.normalized.xLabels.length, 2);

  const empty = ui.prepareSpec({ type: 'heatmap', values: [] });
  assert.equal(empty.ok, false);
});

test('new blocks compose cleanly inside a group block', () => {
  const grp = ui.prepareSpec({
    type: 'group',
    layout: 'tabs',
    title: 'Release Diagnostics',
    items: [
      { type: 'sequence', title: 'Flow', actors: ['A', 'B'], messages: [['A', 'B', 'ping']] },
      { type: 'heatmap', title: 'Matrix', xLabels: ['M'], yLabels: ['Unit'], values: [[100]] },
    ],
  });
  assert.equal(grp.ok, true);
  assert.equal(grp.normalized.items.length, 2);
});
