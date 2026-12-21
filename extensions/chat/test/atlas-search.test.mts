import test from 'node:test';
import assert from 'node:assert/strict';
import { COMPONENT_GROUPS } from '../../../apps/atlas/component-specimens.ts';
import { createAtlasSearchIndex, entriesFromGroups } from '../../../apps/atlas/component-search.ts';

const index = createAtlasSearchIndex(entriesFromGroups(COMPONENT_GROUPS));

test('every component in Atlas carries invisible search tags', () => {
  const all = COMPONENT_GROUPS.flatMap(g => g.items);
  assert.ok(all.length >= 100, `expected >= 100 specimens, got ${all.length}`);
  for (const s of all) {
    assert.ok(Array.isArray(s.tags) && s.tags.length >= 4, `${s.callSign} (${s.id}) must have >= 4 invisible tags`);
  }
});

test('ranks natural-language query for non-interrupting inline prompts cleanly and fast', () => {
  const res = index.search('inline prompts that I sent without interrupting the agent');
  assert.ok(res.elapsedMs < 50, `search took ${res.elapsedMs.toFixed(2)}ms (must be well under 100ms)`);
  assert.equal(res.results[0]?.entry.id, 'queued-turn', 'Queued prompt (Foxtrot 1) must be #1');
  assert.equal(res.results[1]?.entry.id, 'paused-queue', 'Paused queue (Foxtrot 2) must be #2');
  assert.ok(res.results.length <= 5, `balanced cutoff should avoid noisy tail (got ${res.results.length})`);
  assert.ok(res.results[0].matchedTags.length > 0, 'surfaces matched invisible tags');
});

test('finds components by invisible tags absent from visible card text', () => {
  const cases: Array<[string, string]> = [
    ['429 out of credits', 'quota-antigravity'],
    ['viewcube xyz triad', 'file-cad'],
    ['waveform pill player', 'file-audio'],
    ['age encryption secret box', 'block-secure'],
    ['ctrl+f find bar', 'transcript-search'],
    ['gantt roadmap', 'block-timeline'],
    ['redline clause', 'block-diff'],
    ['clankerd daemon wedged', 'notice-daemon'],
    ['kpi sparkline', 'block-metric'],
    ['whisper dictation', 'voice-listening'],
    ['ripgrep grep', 'tool-search'],
    ['annotate draw on screenshot', 'file-image-open'],
  ];
  for (const [query, expectedId] of cases) {
    const { results, elapsedMs } = index.search(query);
    assert.ok(elapsedMs < 50, `"${query}" took ${elapsedMs}ms`);
    assert.equal(results[0]?.entry.id, expectedId, `"${query}" should rank ${expectedId} first (got ${results[0]?.entry.id})`);
  }
});

test('supports exact, glued, phonetic, and typo-tolerant queries without over-returning', () => {
  for (const q of ['Mike 7', 'mike7', 'mike seven']) {
    const { results } = index.search(q);
    assert.equal(results[0]?.entry.id, 'file-cad', `"${q}" -> file-cad`);
    assert.ok(results.length <= 2, `"${q}" should stay tightly focused (got ${results.length})`);
  }
  assert.equal(index.search('flochart').results[0]?.entry.id, 'block-flowchart');
  assert.equal(index.search('inline promt without interupting').results[0]?.entry.id, 'queued-turn');
});

test('keeps legitimate sibling families without dumping the entire catalog', () => {
  const charts = index.search('chart');
  assert.ok(charts.results.length >= 5 && charts.results.length <= 8, `expected 5..8 chart hits, got ${charts.results.length}`);
  const retries = index.search('network retry');
  const retryIds = retries.results.map(r => r.entry.id);
  for (const id of ['retry-countdown', 'poll', 'paused', 'retrying']) {
    assert.ok(retryIds.includes(id), `network retry results should include ${id} (got ${retryIds.join(', ')})`);
  }
});
