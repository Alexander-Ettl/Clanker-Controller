'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeComposerLayout, togglePin, pinnedSkills, DEFAULT_PINS } = require('../lib/composer-layout.js');

test('a first layout is the default bar plus the old + menu favorites', () => {
  assert.deepEqual(normalizeComposerLayout(null, { favorites: ['ponytail'] }), { pins: [...DEFAULT_PINS, 'skill:ponytail'], pinsRight: ['mic'], showSkillNames: true });
});

test('a stored layout keeps its order, drops unknown ids and duplicates, and ignores favorites', () => {
  const layout = normalizeComposerLayout({ pins: ['mic', 'bogus', 'skill:a', 'mic', 'skill:has space', 'perm'], showSkillNames: true }, { favorites: ['b'] });
  assert.deepEqual(layout, { pins: ['skill:a', 'perm'], pinsRight: ['mic'], showSkillNames: true }, 'an old layout moves dictate next to send');
  assert.deepEqual(normalizeComposerLayout({ pins: ['mic', 'model'], pinsRight: ['model', 'perm'] }), { pins: ['mic'], pinsRight: ['model', 'perm'], showSkillNames: true }, 'two ends, no item on both');
  assert.deepEqual(normalizeComposerLayout({ pins: [] }).pins, [], 'an empty bar is a valid choice');
});

test('togglePin appends, removes, honours an explicit state and refuses unknown ids', () => {
  let layout = normalizeComposerLayout({ pins: ['model'], pinsRight: ['mic'] });
  assert.deepEqual(togglePin(layout, 'mic', true), layout, 'pinning a pinned item keeps its end');
  assert.deepEqual(togglePin(layout, 'mic').pinsRight, []);
  layout = togglePin(layout, 'skill:x');
  assert.deepEqual(layout.pins, ['model', 'skill:x']);
  assert.deepEqual(togglePin(layout, 'skill:x', true).pins, ['model', 'skill:x']);
  assert.deepEqual(togglePin(layout, 'model').pins, ['skill:x']);
  assert.equal(togglePin(layout, 'nope'), layout);
  assert.deepEqual(pinnedSkills(layout), ['x']);
});
