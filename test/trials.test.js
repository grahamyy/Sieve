import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Trials } from '../src/trials.js';

test('trials: every coin is written down once a day, followed, and settled by the rule, winners and losers alike', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'tr')), 'trials.jsonl'), rule = { target: 1, stop: 0.5 };
  const t = new Trials(file, rule), T = 1_800_000_000;
  assert.ok(t.add('A', 1, { lead: 0.2, bad: NaN }, T)); assert.ok(!t.add('A', 2, {}, T + 3600), 'not twice in a day');
  t.add('B', 1, { lead: 0 }, T); t.add('C', 1, {}, T);
  t.learn('B', { lead: 0.3 }, 'alpha');
  t.price('A', 2.1, T + 7200); t.price('A', 0.1, T + 80_000); // doubled first
  t.price('B', 0.2, T + 7200); t.price('B', 3, T + 80_000); // crashed through the stop first
  t.price('C', 1.1, T + 600); // then Sieve was off
  const back = new Trials(file, rule); assert.equal(back.open.size, 3);
  assert.equal(t.settle(T + 86_400), 3);
  const r = t.report([{ name: 'led', has: (f) => f.lead > 0.1 }, { name: 'alpha', has: (f, x) => x.lane === 'alpha' }]);
  assert.equal(r.all.n, 2, 'a day Sieve missed is not counted');
  assert.ok(Math.abs(r.all.net - (0.96 - 0.84) / 2) < 1e-3);
  assert.equal(r.signals[1].n, 1);
  assert.equal(new Trials(file, rule).done.length, 2);
  assert.ok(t.add('A', 1, {}, T + 90_000), 'again the next day');
});
