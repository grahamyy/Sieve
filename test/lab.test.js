import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Lab } from '../src/lab.js';
import { outcome, pullback, legStart } from '../src/labfit.js';

const bar = (t, p, v = 5000, w = 0.02) => [t, p, p * (1 + w), p * (1 - w), p, v];
test('lab: a wallet that leads winners is found walking forward, and only from finished coins', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lab')), T = 1795000000 - (1795000000 % 3600);
  const coins = [], lines = ['mint,launch,seen,liq,vol24,old'];
  let seed = 5; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < 120; i++) {
    const launch = T + i * 6 * 3600, up = i % 3 === 0, m = `Coin${i}`;
    lines.push([m, launch, launch, 20000, 90000, 0].join(','));
    const c = []; let p = 0.0001;
    for (let b = 0; b < 200; b++) { p *= b < 20 ? 1 : 1 + (rnd() - 0.5) * 0.02 + (up ? 0.012 : -0.012); c.push(bar(launch + b * 900, p)); }
    const w = [[up ? 'Good' : 'Bad', 0, launch + 4 * 3600, launch + 20 * 3600, 0, 500, 900, 1, 1, 1, 1, up ? 800 : -400, 0, '', 0, '']];
    for (let j = 0; j < 8; j++) w.push([`W${Math.floor(rnd() * 20)}x`, 0, launch + 4 * 3600 + j, launch + 20 * 3600, 0, 200, 100, 1, 1, 1, 1, up ? 100 : -100, 0, '', 0, '']);
    coins.push(JSON.stringify({ m, c, w }));
  }
  writeFileSync(join(dir, 'coins.csv'), lines.join('\n')); writeFileSync(join(dir, 'coins3.jsonl'), coins.join('\n'));
  const lab = new Lab({ dir, api: {}, sample: join(dir, 'coins.csv'), hold: true });
  assert.equal(lab.status().done, 120); lab.full = true;
  const ask = (q) => lab.ask(new URLSearchParams(q));
  const good = await ask('of=buys&set=0&filter=rl>6,lead>0.3'), bad = await ask('of=buys&set=0&filter=rl>3,lead<-0.25');
  assert.ok(good.all.good > 0.9 && bad.all.good < 0.1, JSON.stringify([good, bad]));
  const first = lab.built.evs[0]; assert.equal(first.rn, 0);
  const all = await ask('of=hours&set=0&by=all&first=1');
  assert.ok(all.by.ret4 && all.by.lin);
  assert.ok((await ask('of=pulls&set=0')).all.n > 100);
  assert.ok((await ask('of=young&set=0')).all.n > 50);
  const b = await ask('of=book'); assert.ok(b.proven >= 1, JSON.stringify(b));
  const m = await ask('of=learn&on=0&test=0&trees=20&min=5&l2=2'); assert.ok(m.auc.good > 0.9, JSON.stringify(m).slice(0, 300));
  const live = new Lab({ dir, api: {}, sample: join(dir, 'coins.csv') });
  live.job(new URLSearchParams('job=a&of=buys&set=0'));
  for (let i = 0; i < 100 && live.jobs.a.running; i++) await new Promise((ok) => setTimeout(ok, 50));
  assert.ok(live.jobs.a.r?.all.n > 500, JSON.stringify(live.jobs.a)); await live.worker.terminate();
  await assert.rejects(ask('of=hours&set=2'));
  await assert.rejects(ask('of=learn&on=0&test=2'));
});
test('lab: the pullback is measured from the start of the last run, on both scales', () => {
  const c = [1, 4, 1.2, 1, 2, 8, 5, 3, 2.2, 2.1, 2.3].map((p, i) => ({ t: i * 900, o: p, h: p, l: p, c: p, v: 1 }));
  assert.equal(legStart(c, 5), 3);
  const r = pullback(c, 99 * 900);
  assert.ok(Math.abs(r.linDeep - 5.9 / 7) < 1e-9 && Math.abs(r.logDeep - Math.log(8 / 2.1) / Math.log(8)) < 1e-9);
  assert.equal(outcome(c, 4 * 900).good, 1);
});
