import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CONFIG } from '../config.js';
import { Gmgn, Limiter } from '../src/gmgn.js';
import { Dex } from '../src/dex.js';
import { Scanner } from '../src/scanner.js';
import { Store } from '../src/store.js';
import { nowSec } from '../src/util.js';
import { readChart, whatNext, cleanCandles, BAR } from '../src/chartread.js';
import { alphaScore, alphaFacts } from '../src/alpha.js';
import { Winner, joined, winnerFacts } from '../src/winner.js';
import { startFake, MINTS } from './fake-gmgn.js';
import { startDex } from './fake-dex.js';

const T = 1_798_848_000;
const walk = (n, from = T - n * BAR, step = (i) => 1 + 0.02 * Math.sin(i)) => { let p = 1; return Array.from({ length: n }, (_, i) => { const o = p; p *= step(i); return [from + i * BAR, o, Math.max(o, p) * 1.01, Math.min(o, p) * 0.99, p, 100 + i]; }); };

test('the chart reading never uses a candle that had not closed', () => {
  const past = walk(150), future = walk(96, T, () => 1.1);
  const a = readChart(cleanCandles(past), T), b = readChart(cleanCandles([...past, ...future]), T);
  assert.deepEqual(a, b);
  const open = readChart(cleanCandles([...past, [T - 300, 9, 99, 9, 99, 1e9]]), T);
  assert.equal(open.price, a.price, 'a candle still open at the time is left out');
});

test('the exit rule: target, stop, a crash through the stop, and a tie counted as a loss', () => {
  const past = walk(20).map((k) => [k[0], 1, 1, 1, 1, 1]);
  const after = (...ks) => whatNext(cleanCandles([...past, ...ks.map((k, i) => [T + i * BAR, ...k, 1])]), T, { cost: 0 });
  assert.equal(after([1, 1.2, 0.9, 1.1], [1.1, 1.6, 1.1, 1.5]).good, 1);
  assert.equal(Math.round(after([1, 1.1, 0.65, 0.9]).net * 100), -30);
  assert.equal(after([1, 1.6, 0.6, 1]).good, 0, 'both in one candle is a loss');
  assert.ok(after([1, 1, 0.01, 0.01]).net < -0.9, 'a rug is not filled at the stop');
  assert.ok(after([1, 1, 1, 1], [0.2, 0.3, 0.1, 0.2]).net < -0.75);
});

test('the score is the sum of the card, and its reasons match its signs', () => {
  const model = { market: { good: [['age', [24], [-0.5, 0.3]]], crash: [['turnover', [5], [-0.4, 0.6]]] }, chart: { good: [['age', [24], [0, 0.2]]], crash: [] }, mix: 1, scale: [-1, 0, 1], bands: [{ from: 1, n: 1 }] };
  const old = alphaScore({ age: 100, turnover: 1 }, model), hot = alphaScore({ age: 2, turnover: 9 }, model);
  assert.ok(Math.abs(old.raw - 0.9) < 1e-9 && Math.abs(hot.raw + 1.1) < 1e-9);
  assert.ok(old.score > hot.score);
  const { pros, cons } = alphaFacts({ age: 2, turnover: 1 }, alphaScore({ age: 2, turnover: 1 }, model));
  assert.match(pros.join(), /Trades 1.0x/);
  assert.match(cons.join(), /2 hours old/);
});

const tiny = (cuts = [3]) => ({ base: 0, trees: [[['multiple', cuts[0], 0, 1], [-0.1], [0.1]]] });
function winnerFile(model = tiny()) {
  const file = join(mkdtempSync(join(tmpdir(), 'sieve-win-')), 'winnermodel.json');
  writeFileSync(file, JSON.stringify({ model, scale: Array.from({ length: 101 }, (_, i) => -0.2 + i * 0.003), mid: { multiple: 2, fromHigh: -0.3 }, use: ['multiple'] }));
  return new Winner(file);
}

test('the winner score: a place from 1 to 99, the best tenth is a pick, and reasons follow what moved it', () => {
  const w = winnerFile(), hot = w.score({ multiple: 9 }), cold = w.score({ multiple: 2 });
  assert.ok(w.ready && hot.place > cold.place && hot.pick === (hot.place >= 90) && cold.place >= 1 && hot.place <= 99);
  assert.match(w.reasons({ multiple: 9 }, hot.raw).pros.join(), /Ran 9.0x/);
  assert.equal(new Winner('/nowhere.json').ready, false, 'no file: Sieve runs without the score');
});

test('hourly candles are only used for the time before the 15-minute ones, and never a candle still open', () => {
  const recent = cleanCandles(walk(100)), hourly = Array.from({ length: 90 }, (_, i) => ({ t: T - (i + 1) * 3600, o: 1, h: 1.01, l: 0.99, c: 1, v: 10 })).reverse();
  const [c, all] = joined([...recent, { t: T, o: 9, h: 99, l: 9, c: 99, v: 1 }], hourly, T);
  assert.equal(c[c.length - 1].t + BAR, T);
  assert.ok(all.every((k, i) => !i || k.t > all[i - 1].t));
  assert.equal(all.filter((k) => k.t >= c[0].t).length, c.length);
  const f = winnerFacts(recent, hourly, T, hourly[0].t);
  assert.equal(f.ageH, 90); assert.ok(f.leg >= 1 && Number.isFinite(f.allLow));
});

test('an Alpha sweep lists a clean high scorer with its plan, turns low scorers away, and alerts once', async (t) => {
  const fake = await startFake(), dex = await startDex();
  t.after(() => { fake.server.close(); dex.server.close(); });
  const store = new Store(join(mkdtempSync(join(tmpdir(), 'sieve-alpha-')), 'state.json'));
  const sent = [], make = (winner) => new Scanner({ api: new Gmgn({ apiKey: 'k', host: fake.url, limiter: new Limiter(1000, 1000) }), dex: new Dex({ host: dex.url, gapMs: 0 }), store, config: structuredClone(CONFIG), notify: async (s) => sent.push(s), winner });
  const low = make(winnerFile(tiny([50])));
  await low.run('alpha');
  assert.equal(low.status.alpha.error, undefined);
  assert.ok(!store.data.signals.length && low.rejects.alpha.some((r) => /Winner score/.test(r.reasons[0])));
  const scanner = make(winnerFile());
  await scanner.run('alpha');
  assert.equal(scanner.status.alpha.error, undefined);
  const s = store.data.signals.find((x) => x.mint === MINTS.retrace);
  assert.equal(s.lane, 'alpha'); assert.ok(s.win.pick && s.score >= 90);
  assert.ok(Math.abs(s.plan.target / s.entry - 1.5) < 1e-9);
  const told = () => sent.filter((x) => x.mint === MINTS.retrace).length;
  assert.equal(told(), 1);
  await scanner.run('alpha'); assert.equal(told(), 1, 'one alert a day for a coin');
  store.recordPrice(s, s.entry * 1.6, nowSec());
  store.recordPrice(s, s.entry * 0.1, nowSec());
  assert.equal(s.result, 'target', 'whichever came first stands');
  assert.equal(store.scoreboard()[0].hit, 1);
  const without = make(undefined); await without.run('alpha');
  assert.equal(without.status.alpha.error, undefined, 'no score file is not an error');
});
