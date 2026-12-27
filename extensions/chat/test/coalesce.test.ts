const test = require('node:test');
const assert = require('node:assert/strict');
const { coalesce } = require('../lib/coalesce.ts');

test('the first request runs at once, a burst becomes one later run that sees the last state', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let clock = 1000; let state = 0; const seen: number[] = [];
  const burst = coalesce(() => { seen.push(state); clock += 100; }, { now: () => clock });
  burst.request();
  assert.deepEqual(seen, [0]);
  for (state = 1; state < 40; state++) burst.request();
  assert.deepEqual(seen, [0], 'nothing more runs inside the burst');
  t.mock.timers.tick(399);
  assert.equal(seen.length, 1, 'a 100 ms run is followed by 400 ms of free time');
  t.mock.timers.tick(1);
  assert.deepEqual(seen, [0, 40]);
  clock += 5000;
  burst.request();
  assert.equal(seen.length, 3, 'a request after a quiet time runs at once again');
});

test('a run that throws does not block later ones, and nothing runs after dispose', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const clock = 0; let runs = 0;
  const burst = coalesce(() => { runs++; if (runs === 1) throw new Error('window closed'); }, { now: () => clock });
  assert.throws(() => burst.request());
  burst.request();
  t.mock.timers.tick(50);
  assert.equal(runs, 2);
  burst.request();
  burst.dispose();
  t.mock.timers.tick(5000);
  burst.request();
  assert.equal(runs, 2);
});
