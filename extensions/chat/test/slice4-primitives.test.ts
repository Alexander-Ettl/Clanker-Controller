const test = require('node:test');
const assert = require('node:assert/strict');

const {
  SUPPORTED_TYPES,
  parseSpec,
  parsePartialSpec,
  prepareSpec,
  computeWordDiff,
} = require('../webview-src/scripts/clanker-ui-blocks.ts');

test('SUPPORTED_TYPES includes timeline, diff, and checklist', () => {
  assert.equal(SUPPORTED_TYPES.has('timeline'), true);
  assert.equal(SUPPORTED_TYPES.has('diff'), true);
  assert.equal(SUPPORTED_TYPES.has('checklist'), true);
});

test('timeline: validates and normalizes multi-track numeric, timecode, ISO date, and flat events', () => {
  // Multi-track numeric Gantt + milestone + per-item recovery
  const numericRes = prepareSpec({
    type: 'timeline',
    title: 'PLC Pick-and-Place Cycle',
    unit: 'ms',
    tracks: [
      {
        label: 'X-Axis Servo',
        items: [
          { label: 'Approach', start: 0, end: 120, status: 'done', note: 'S-curve accel' },
          { label: 'Pick trigger', start: 120, status: 'active' }, // milestone (no end)
          { label: '', start: 50, end: 90 }, // invalid: missing label -> skipped
        ],
      },
      {
        label: 'Gripper',
        items: [
          { label: 'Close', start: 115, end: 165, status: 'risk' },
          { label: 'Bad status falls back', start: 200, end: 260, status: 'unknown_status' },
        ],
      },
      {
        label: 'Empty Track',
        items: [{ label: 'Missing start' }],
      },
    ],
  });
  assert.equal(numericRes.ok, true);
  assert.equal(numericRes.normalized.mode, 'tracks');
  assert.equal(numericRes.normalized.axisKind, 'number');
  assert.equal(numericRes.normalized.minVal, 0);
  assert.equal(numericRes.normalized.maxVal, 260);
  assert.equal(numericRes.normalized.tracks.length, 2);
  assert.equal(numericRes.normalized.tracks[0].items.length, 2);
  assert.equal(numericRes.normalized.tracks[0].items[0].isMilestone, false);
  assert.equal(numericRes.normalized.tracks[0].items[1].isMilestone, true);
  assert.equal(numericRes.normalized.tracks[1].items[1].status, 'info');
  assert.ok(numericRes.skipped >= 3, 'invalid item + empty track should be counted in skipped');

  // Timecode HH:MM tracks (film shot-list / call-sheet)
  const timeRes = prepareSpec({
    type: 'timeline',
    title: 'Location Shoot Call-Sheet',
    tracks: [
      {
        label: 'Camera A',
        items: [
          { label: 'Scene 12 Wide', start: '07:30', end: '09:00', status: 'done' },
          { label: 'Scene 12 Close', start: '09:15', end: '10:30', status: 'active' },
        ],
      },
    ],
  });
  assert.equal(timeRes.ok, true);
  assert.equal(timeRes.normalized.axisKind, 'time');
  assert.equal(timeRes.normalized.tracks[0].items[0].startDisplay, '07:30');
  assert.equal(timeRes.normalized.tracks[0].items[0].endDisplay, '09:00');

  // ISO date tracks
  const dateRes = prepareSpec({
    type: 'timeline',
    title: 'Clinical Trial Schedule',
    tracks: [
      {
        label: 'Cohort A',
        items: [
          { label: 'Baseline', start: '2026-01-10', end: '2026-01-24', status: 'done' },
          { label: 'Dosing', start: '2026-01-24', end: '2026-03-01', status: 'active' },
        ],
      },
    ],
  });
  assert.equal(dateRes.ok, true);
  assert.equal(dateRes.normalized.axisKind, 'date');

  // Flat milestone events mode
  const eventsRes = prepareSpec({
    type: 'timeline',
    title: 'Case Chronology',
    events: [
      { label: 'Complaint filed', at: '2025-10-01', status: 'done', note: 'District Court' },
      { label: 'Discovery cutoff', at: '2026-02-15', status: 'risk' },
      { label: 'Missing timestamp' }, // skipped
    ],
  });
  assert.equal(eventsRes.ok, true);
  assert.equal(eventsRes.normalized.mode, 'events');
  assert.equal(eventsRes.normalized.events.length, 2);
  assert.equal(eventsRes.skipped, 1);

  // Empty timeline fails
  assert.equal(prepareSpec({ type: 'timeline', tracks: [], events: [] }).ok, false);
});

test('diff: validates and normalizes multi-clause items, before/after shorthand, and word diff', () => {
  const multiRes = prepareSpec({
    type: 'diff',
    title: 'MSA Redline',
    beforeLabel: 'Standard',
    afterLabel: 'Counterparty',
    items: [
      {
        id: 'clause-4.2',
        label: 'Clause 4.2 · Liability Cap',
        severity: 'HIGH',
        before: 'Liability capped at 12 months fees.',
        after: 'Liability is unlimited for all claims.',
        note: 'Escalation required',
      },
      {
        label: 'Clause 8.1 · Payment',
        before: 'Net 30 days',
        after: 'Net 45 days',
      },
      {
        label: 'Empty hunk',
        before: '   ',
        after: '',
      },
    ],
  });
  assert.equal(multiRes.ok, true);
  assert.equal(multiRes.normalized.beforeLabel, 'Standard');
  assert.equal(multiRes.normalized.afterLabel, 'Counterparty');
  assert.equal(multiRes.normalized.items.length, 2);
  assert.equal(multiRes.normalized.items[0].severity, 'high');
  assert.equal(multiRes.normalized.items[1].id, 'clause-2');
  assert.equal(multiRes.skipped, 1);

  // Shorthand before/after
  const shortRes = prepareSpec({
    type: 'diff',
    title: 'Torque Spec Rev B',
    before: 'Tighten M6 bolts to 8.5 Nm.',
    after: 'Tighten M6 bolts to 10.0 Nm with Loctite 243.',
  });
  assert.equal(shortRes.ok, true);
  assert.equal(shortRes.normalized.items.length, 1);
  assert.equal(shortRes.normalized.beforeLabel, 'Before');
  assert.equal(shortRes.normalized.afterLabel, 'After');

  // Empty diff fails
  assert.equal(prepareSpec({ type: 'diff', items: [] }).ok, false);
  assert.equal(prepareSpec({ type: 'diff', before: '  ', after: '' }).ok, false);

  // Word diff highlights exact changed spans
  const wd = computeWordDiff('Invoices are due Net 30 days.', 'Invoices are due Net 45 days.');
  assert.ok(wd.before.some((s) => s.op === 'del' && s.text.includes('30')));
  assert.ok(wd.after.some((s) => s.op === 'ins' && s.text.includes('45')));
  assert.ok(wd.before.some((s) => s.op === 'eq' && s.text.includes('Invoices')));
});

test('checklist: validates and normalizes items, severities, checked defaults, and per-item recovery', () => {
  const res = prepareSpec({
    type: 'checklist',
    title: 'DFM Pre-Flight',
    items: [
      { id: 'draft', label: 'Draft angle >= 1.5 deg', detail: 'SPI-B2 texture', checked: true, severity: 'blocker', badge: 'CAD' },
      { label: 'Nominal wall 2.2 mm', severity: 'WARN' },
      { label: 'Gate location cleared', severity: 'info' },
      { label: '   ' }, // invalid -> skipped
      null, // invalid -> skipped
    ],
  });
  assert.equal(res.ok, true);
  assert.equal(res.normalized.items.length, 3);
  assert.equal(res.normalized.items[0].checked, true);
  assert.equal(res.normalized.items[0].severity, 'blocker');
  assert.equal(res.normalized.items[0].badge, 'CAD');
  assert.equal(res.normalized.items[1].checked, false);
  assert.equal(res.normalized.items[1].severity, 'warn');
  assert.equal(res.normalized.items[1].id, 'item-2');
  assert.equal(res.skipped, 2);

  assert.equal(prepareSpec({ type: 'checklist', items: [] }).ok, false);
});

test('security: rejects forbidden prototype keys across timeline, diff, and checklist', () => {
  // Root own __proto__ key parsed via JSON.parse
  const protoTimeline = parseSpec('{"type":"timeline","__proto__":{"polluted":true},"events":[{"label":"A","at":"1"}]}');
  assert.equal(protoTimeline.ok, true);
  assert.equal(prepareSpec(protoTimeline.spec).ok, false);

  const protoDiff = parseSpec('{"type":"diff","constructor":{"polluted":true},"before":"a","after":"b"}');
  assert.equal(protoDiff.ok, true);
  assert.equal(prepareSpec(protoDiff.spec).ok, false);

  const protoChecklist = parseSpec('{"type":"checklist","items":[{"label":"Check","prototype":{"x":1}}]}');
  assert.equal(protoChecklist.ok, true);
  assert.equal(prepareSpec(protoChecklist.spec).ok, false);

  // Forbidden item id on diff & checklist is rejected/skipped
  const badDiffIds = prepareSpec({
    type: 'diff',
    items: [
      { id: '__proto__', label: 'Bad 1', before: 'a', after: 'b' },
      { id: 'constructor', label: 'Bad 2', before: 'a', after: 'b' },
      { id: 'prototype', label: 'Bad 3', before: 'a', after: 'b' },
    ],
  });
  assert.equal(badDiffIds.ok, false);

  const badCheckIds = prepareSpec({
    type: 'checklist',
    items: [
      { id: '__proto__', label: 'Bad 1' },
      { id: 'constructor', label: 'Bad 2' },
      { id: 'ok-1', label: 'Safe item' },
    ],
  });
  assert.equal(badCheckIds.ok, true);
  assert.equal(badCheckIds.normalized.items.length, 1);
  assert.equal(badCheckIds.normalized.items[0].id, 'ok-1');
  assert.equal(badCheckIds.skipped, 2);
});

test('group composition and streaming partial healing work for timeline, diff, and checklist', () => {
  const grp = prepareSpec({
    type: 'group',
    layout: 'stack',
    title: 'Release Sign-Off Workspace',
    items: [
      {
        type: 'timeline',
        title: 'Milestones',
        events: [{ label: 'Freeze', at: 'T-24h', status: 'done' }],
      },
      {
        type: 'diff',
        title: 'Spec Delta',
        before: 'Timeout: 5s',
        after: 'Timeout: 12s',
      },
      {
        type: 'checklist',
        title: 'Gate Checks',
        items: [{ label: 'Thermal soak passed', severity: 'blocker' }],
      },
    ],
  });
  assert.equal(grp.ok, true);
  assert.equal(grp.normalized.items.length, 3);
  assert.deepEqual(grp.normalized.items.map((i) => i.type), ['timeline', 'diff', 'checklist']);

  // Partial streaming JSON for checklist heals cleanly once first item is complete
  const partialRaw = '{"type":"checklist","title":"Triage","items":[{"label":"Airway patent","checked":true,"severity":"blocker"},{"label":"SpO2 che';
  const parsedPartial = parsePartialSpec(partialRaw);
  assert.equal(parsedPartial.ok, true);
  assert.equal(parsedPartial.partial, true);
  const prepPartial = prepareSpec(parsedPartial.spec);
  assert.equal(prepPartial.ok, true);
  assert.ok(prepPartial.normalized.items.length >= 1);
});
