import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CONFIG } from '../config.js';
import { assess } from '../src/safety.js';
import { smartSignals, snapshotTrades, analyzeRetrace, freshMisses, freshStats, retraceCandidate } from '../src/lanes.js';
import { Gmgn, Limiter, unwrap } from '../src/gmgn.js';
import { Store } from '../src/store.js';
import { TradeLog } from '../src/tradelog.js';
import { isMint } from '../src/util.js';
import { Scanner } from '../src/scanner.js';
import { startFake, fakeData, MINTS } from './fake-gmgn.js';
import { FIELDS, applyRules, mergeRules, shows, valuesOf, upgradeRules, withoutPage } from '../src/filters.js';
import { createServer } from 'node:http';

const q = (address) => new URLSearchParams({ address });
const inputs = (mint) => ({
  mint,
  info: fakeData('/v1/token/info', q(mint)),
  security: fakeData('/v1/token/security', q(mint)),
  holders: fakeData('/v1/market/token_top_holders', q(mint)).list,
  traders: fakeData('/v1/market/token_top_traders', q(mint)).list,
});
for (const mint of Object.values(MINTS)) assert.ok(isMint(mint), `bad sample address ${mint}`);
const fails = (over) => assess({ ...inputs(MINTS.clean), ...over }, CONFIG.safety);

test('clean coin passes; the pool is not counted as a whale', () => {
  const r = assess(inputs(MINTS.clean), CONFIG.safety);
  assert.equal(r.verdict, 'pass', [...r.fails, ...r.unknown].join('; '));
});

test('bundled coin is rejected', () => {
  const r = assess(inputs(MINTS.bundled), CONFIG.safety);
  assert.equal(r.verdict, 'reject');
  assert.match(r.fails.join(), /Bundler/);
  assert.match(r.fails.join(), /Biggest holder/);
});

test('missing data is never treated as safe', () => {
  assert.equal(fails({ holders: [], traders: [] }).verdict, 'unverified');
  assert.equal(fails({ security: {}, listing: {} }).verdict, 'unverified');
});

test('a single holder over 5% is rejected', () => {
  const x = inputs(MINTS.clean);
  x.holders[0].amount_percentage = 0.051;
  assert.equal(assess(x, CONFIG.safety).verdict, 'reject');
});

test('big block-zero buys are rejected, including by wallets that already sold', () => {
  const x = inputs(MINTS.clean);
  x.traders.push({ address: 'Sniper', addr_type: 0, buy_amount_cur: 200_000_000, amount_percentage: 0,
    start_holding_at: x.info.creation_timestamp + 1 });
  assert.match(assess(x, CONFIG.safety).fails.join(), /Block-zero/);
});

test('wallets funded by one source are rejected as a cluster', () => {
  const x = inputs(MINTS.clean);
  x.holders.slice(0, 8).forEach((h) => { h.native_transfer = { address: 'OneFunder' }; });
  assert.match(assess(x, CONFIG.safety).fails.join(), /Same-funder/);
});

test('smart signal counts wallets that have not sold, up to the minimum asked for', () => {
  const now = 10_000;
  const two = { ...CONFIG.smart, minWallets: 2 };
  const buy = (maker) => ({ maker, side: 'buy', base_address: MINTS.clean, amount_usd: 500, token_amount: 100, timestamp: now - 900 });
  const sell = (maker, n) => ({ maker, side: 'sell', base_address: MINTS.clean, token_amount: n, timestamp: now - 100 });
  assert.equal(smartSignals([buy('a'), buy('b')], two, now).length, 1);
  assert.equal(smartSignals([buy('a'), buy('b'), sell('b', 80)], two, now).length, 0);
  assert.equal(smartSignals([buy('a'), buy('b'), sell('b', 10)], two, now).length, 1);
  assert.equal(smartSignals([buy('a'), buy('a')], two, now).length, 0);
  assert.equal(smartSignals([buy('a')], CONFIG.smart, now).length, 1);
  assert.equal(smartSignals([buy('a'), sell('a', 80)], CONFIG.smart, now).length, 0);
});

test('retrace: in the zone only after a real run, pullback and volume fade', () => {
  const candles = fakeData('/v1/market/token_kline', q(MINTS.retrace)).list;
  const r = analyzeRetrace(candles, CONFIG.retrace);
  assert.equal(r.ok, true);
  assert.ok(Math.abs(r.retrace - 0.785) < 0.001);
  assert.equal(analyzeRetrace(candles.slice(0, 8), CONFIG.retrace).ok, false);
  const loud = candles.map((k) => ({ ...k, volume: '60000' }));
  assert.equal(analyzeRetrace(loud, CONFIG.retrace).ok, false);
});

test('new lane excludes coins at or above the market cap ceiling', () => {
  const row = fakeData('/v1/market/rank', new URLSearchParams({ interval: '1h' })).data.rank[0];
  const now = Math.floor(Date.now() / 1000);
  assert.deepEqual(freshMisses(freshStats(row, now), CONFIG.fresh), []);
  assert.ok(freshMisses(freshStats({ ...row, market_cap: 150_000 }, now), CONFIG.fresh).length);
});

test('double envelope is unwrapped and errors are raised', () => {
  assert.deepEqual(unwrap({ code: 0, data: { rank: [1] } }), { rank: [1] });
  assert.throws(() => unwrap({ code: 5, data: null, message: 'no' }));
});

test('full sweep against the pretend API: right alerts, bundled coin blocked', async () => {
  const fake = await startFake();
  const dir = mkdtempSync(join(tmpdir(), 'sieve-'));
  try {
    const store = new Store(join(dir, 'state.json'));
    const api = new Gmgn({ apiKey: 'test-key', host: fake.url, limiter: new Limiter(1000, 1000) });
    const sent = [];
    const scanner = new Scanner({ api, store, config: CONFIG, notify: async (s) => sent.push(s) });
    await scanner.sweepSmart();
    await scanner.sweepRetrace();
    await scanner.sweepFresh();
    await scanner.sweepSmart(); // a repeat must not alert twice

    assert.deepEqual(sent.map((s) => `${s.lane}:${s.symbol}`).sort(), ['fresh:SAMPLE-D', 'retrace:SAMPLE-C', 'retrace:SAMPLE-E', 'smart:SAMPLE-A']);
    assert.equal(sent.find((s) => s.symbol === 'SAMPLE-C').highVolume, true);
    assert.equal(sent.find((s) => s.symbol === 'SAMPLE-E').highVolume, false);
    const bands = fake.seen.filter((r) => r.path === '/v1/market/rank' && r.query.get('interval') === '24h').map((r) => `${r.query.get('min_volume')}-${r.query.get('max_volume') ?? ''}`);
    assert.deepEqual(bands, ['50000-', '20000-50000', '5000-20000']);
    // The bundled coin must reach the safety gate and be turned away there.
    assert.ok(fake.seen.some((r) => r.path === '/v1/token/info' && r.query.get('address') === MINTS.bundled));
    assert.equal(scanner.cache.get(MINTS.bundled).safeties.smart.verdict, 'reject');
    const candle = fake.seen.find((r) => r.path === '/v1/market/token_kline');
    assert.ok(Number(candle.query.get('from')) > 1e12, 'candle times are sent in milliseconds');
    assert.ok(fake.seen.every((r) => r.key === 'test-key' && r.query.get('timestamp') && r.query.get('client_id')));

    const wallets = await scanner.learnWallets([MINTS.clean, MINTS.retrace]);
    assert.ok(wallets.length > 0 && wallets.every((w) => w.hits === 2 && w.address !== 'Pool'));
  } finally {
    fake.server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('36 hours of smart buys: filled in from holders, kept on disk, dropped once sold', async () => {
  const fake = await startFake();
  const dir = mkdtempSync(join(tmpdir(), 'sieve-'));
  try {
    const store = new Store(join(dir, 'state.json'));
    const api = new Gmgn({ apiKey: 'test-key', host: fake.url, limiter: new Limiter(1000, 1000) });
    const sent = [];
    const tradeLog = new TradeLog(join(dir, 'trades.jsonl'));
    const make = () => new Scanner({ api, store, config: CONFIG, notify: async (s) => sent.push(s), tradeLog });
    const scanner = make();
    await scanner.sweepBackfill();
    const counts = await scanner.sweepSmart();
    assert.equal(counts.waiting, 0);

    const older = store.data.signals.find((s) => s.symbol === 'SAMPLE-F');
    assert.equal(older.quiet, true);
    assert.ok(Math.abs(Date.now() / 1000 - older.lastBuy - 20 * 3600) < 60);
    assert.deepEqual(sent.map((s) => s.symbol), ['SAMPLE-A'], 'a 20-hour-old buy is listed without a phone alert');

    // A restart keeps the history.
    const again = make();
    assert.equal(again.trades.size, scanner.trades.size);
    const signals = smartSignals([...again.trades.values()], CONFIG.smart, Math.floor(Date.now() / 1000));
    assert.ok(signals.some((s) => s.mint === MINTS.older));

    // Reading the positions again replaces them rather than counting the buys twice.
    again.backfilled.clear();
    await again.sweepBackfill();
    assert.equal(again.trades.size, scanner.trades.size);

    // While one still holds the card stays; once all three have sold it comes off.
    const now = Math.floor(Date.now() / 1000) + 5;
    const sell = (i) => ({ transaction_hash: `sell${i}`, maker: `Early${i}`, side: 'sell', base_address: MINTS.older, token_amount: 1000, timestamp: now });
    again.keep([sell(1), sell(2)]);
    await again.sweepSmart();
    assert.ok(!older.exited);
    again.keep([sell(3)]);
    await again.sweepSmart();
    assert.equal(older.exited, true);
  } finally {
    fake.server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a coin one smart wallet holds is listed without a phone alert', async () => {
  const fake = await startFake();
  const dir = mkdtempSync(join(tmpdir(), 'sieve-'));
  try {
    const store = new Store(join(dir, 'state.json'));
    const api = new Gmgn({ apiKey: 'test-key', host: fake.url, limiter: new Limiter(1000, 1000) });
    const sent = [];
    const scanner = new Scanner({ api, store, config: CONFIG, notify: async (s) => sent.push(s) });
    const now = Math.floor(Date.now() / 1000);
    scanner.keep([{ transaction_hash: 'solo', maker: 'Solo', side: 'buy', base_address: MINTS.older, amount_usd: 500, token_amount: 100, timestamp: now - 900 }]);
    await scanner.sweepSmart();
    const card = store.data.signals.find((s) => s.mint === MINTS.older);
    assert.equal(card.facts.wallets, 1);
    assert.match(card.why[0], /^1 smart wallet bought and is still holding/);
    assert.equal(card.quiet, true);
    assert.ok(!sent.some((s) => s.mint === MINTS.older));
  } finally {
    fake.server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a quietly listed coin alerts once when a wallet buys again', () => {
  const store = new Store(join(tmpdir(), `sieve-quiet-${process.pid}.json`));
  const sig = { lane: 'smart', mint: MINTS.older, price: 1, lastBuy: 100 };
  assert.equal(store.addSignal({ ...sig, quiet: true }, 10_000, 129_600), true);
  assert.equal(store.addSignal({ ...sig, quiet: true }, 40_000, 129_600), false);
  assert.equal(store.data.signals.length, 1);
  assert.equal(store.addSignal({ ...sig, price: 2, lastBuy: 49_900, quiet: false }, 50_000, 129_600), true);
  assert.equal(store.data.signals[0].entry, 2);
  assert.equal(store.addSignal({ ...sig, price: 3, lastBuy: 49_900, quiet: false }, 50_100, 129_600), false);
});

test('the window is entered in hours and limits are explained', () => {
  assert.deepEqual(mergeRules(CONFIG, {}, { 'smart.windowMin': 24 * 60 }).changed, { 'smart.windowMin': 1440 });
  assert.match(mergeRules(CONFIG, {}, { 'smart.windowMin': 36 * 60 * 60 }).errors[0], /enter 0\.25 to 72 hours/);
});

test('volume floor is 5k, and a 50k+ highlight sticks', () => {
  const row = (volume) => ({ volume, market_cap: 100_000 });
  assert.equal(retraceCandidate(row(4_999), CONFIG.retrace), false);
  assert.equal(retraceCandidate(row(5_000), CONFIG.retrace), true);
  const store = new Store(join(tmpdir(), `sieve-hot-${process.pid}.json`));
  const sig = { lane: 'retrace', mint: MINTS.retrace, price: 1 };
  store.addSignal({ ...sig, volume24h: 60_000, highVolume: true }, 1000);
  store.addSignal({ ...sig, volume24h: 9_000, highVolume: false }, 2000);
  assert.equal(store.data.signals[0].highVolume, true);
  rmSync(store.file, { force: true });
});

test('outcomes are only recorded near their checkpoint', () => {
  const store = new Store(join(tmpdir(), `sieve-none-${process.pid}.json`));
  const s = { at: 0, entry: 1, peak: 1, trough: 1, after: {} };
  store.recordPrice(s, 2, 3600);
  assert.equal(s.after.h1, 1);
  assert.equal(s.after.m15, undefined);
});

test('after a throttle the limiter refills from empty instead of bursting', async () => {
  const limiter = new Limiter(20, 5);
  limiter.block(Date.now() + 100);
  const from = Date.now();
  await limiter.take(5); // 100ms cooldown, then 250ms to earn 5 at 20 a second
  assert.ok(Date.now() - from >= 330, `only waited ${Date.now() - from}ms`);
});

test('a short throttle is retried once; a long ban is not', async (t) => {
  let calls = 0, wait = 0;
  const server = createServer((req, res) => {
    if (++calls === 1) {
      res.writeHead(429);
      return res.end(JSON.stringify({ reset_at: Math.floor(Date.now() / 1000) + wait }));
    }
    res.end(JSON.stringify({ code: 0, data: { list: [1] } }));
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  t.after(() => server.close());
  const api = () => new Gmgn({ apiKey: 'k', host: `http://127.0.0.1:${server.address().port}`, limiter: new Limiter(1000, 1000) });

  wait = 1;
  assert.deepEqual(await api().smartTrades(), [1]);
  assert.equal(calls, 2);

  calls = 0;
  wait = 300;
  await assert.rejects(api().smartTrades(), /Rate limited/);
  assert.equal(calls, 1);
});

test('refresh scans one page only, joins a running scan and ignores rapid taps', async (t) => {
  const fake = await startFake();
  const dir = mkdtempSync(join(tmpdir(), 'sieve-'));
  t.after(() => { fake.server.close(); rmSync(dir, { recursive: true, force: true }); });
  const api = new Gmgn({ apiKey: 'k', host: fake.url, limiter: new Limiter(1000, 1000) });
  const scanner = new Scanner({ api, store: new Store(join(dir, 'state.json')), config: CONFIG });

  const first = scanner.refresh('fresh');
  assert.equal(scanner.status.fresh.running, true);
  assert.equal(scanner.refresh('fresh'), first);
  await first;
  assert.equal(scanner.status.fresh.running, undefined);
  assert.ok(scanner.status.fresh.okAt);
  assert.equal(scanner.refresh('fresh'), null);
  const paths = new Set(fake.seen.map((r) => r.path));
  assert.ok(paths.has('/v1/market/rank'));
  assert.ok(!paths.has('/v1/user/smartmoney') && !fake.seen.some((r) => r.query.get('interval') === '24h'), 'other pages were not scanned');
});

test('every filter field points at a real setting', () => {
  for (const [id, value] of Object.entries(valuesOf(CONFIG))) assert.equal(typeof value, 'number', id);
  assert.equal(new Set(FIELDS.map((f) => f.id)).size, FIELDS.length);
  assert.deepEqual(mergeRules(CONFIG, {}, valuesOf(CONFIG)), { changed: {}, errors: [] }, 'every default is within its own limits');
});

test('rules are validated, and going back to a default removes the change', () => {
  const set = mergeRules(CONFIG, {}, { 'fresh.maxMarketCap': 250_000, 'smart.minWallets': 3.4, 'made.up': 1 });
  assert.deepEqual(set, { changed: { 'fresh.maxMarketCap': 250_000, 'smart.minWallets': 3 }, errors: [] });
  assert.deepEqual(mergeRules(CONFIG, set.changed, { 'smart.minWallets': 1 }).changed, { 'fresh.maxMarketCap': 250_000 });
  assert.ok(mergeRules(CONFIG, {}, { 'fresh.safety.maxSingleHolder': 7 }).errors.length);
  assert.ok(mergeRules(CONFIG, {}, { 'fresh.safety.maxTop10': '0.5' }).errors.length);
  assert.ok(mergeRules(CONFIG, {}, { 'retrace.zoneLow': 0.9 }).errors.length, 'zone low above zone high');

  const live = structuredClone(CONFIG);
  applyRules(live, CONFIG, set.changed);
  assert.equal(live.fresh.maxMarketCap, 250_000);
  applyRules(live, CONFIG, {});
  assert.deepEqual(live, CONFIG);
});

test('each screen keeps its own safety limits', () => {
  const { changed } = mergeRules(CONFIG, {}, { 'fresh.safety.maxTop10': 0.6 });
  const live = structuredClone(CONFIG);
  applyRules(live, CONFIG, changed);
  assert.equal(live.fresh.safety.maxTop10, 0.6);
  for (const page of ['smart', 'retrace', 'check']) assert.equal(live[page].safety.maxTop10, 0.3, page);
  // A limit saved when they were shared carries over to every screen, once.
  const old = upgradeRules({ 'safety.maxTop10': 0.5, 'fresh.maxAgeMin': 60 });
  assert.equal(Object.keys(old).length, 6);
  assert.equal(old['retrace.safety.maxTop10'], 0.5);
  assert.deepEqual(upgradeRules(old), old);
  assert.deepEqual(Object.keys(withoutPage(old, 'fresh')).sort(), ['alpha.safety.maxTop10', 'check.safety.maxTop10', 'retrace.safety.maxTop10', 'smart.safety.maxTop10']);
});

test('loosening one screen\'s safety limits does not let coins into another', async () => {
  const fake = await startFake();
  const dir = mkdtempSync(join(tmpdir(), 'sieve-'));
  try {
    const config = structuredClone(CONFIG);
    const store = new Store(join(dir, 'state.json'));
    const scanner = new Scanner({
      api: new Gmgn({ apiKey: 'k', host: fake.url, limiter: new Limiter(1000, 1000) }),
      store, config, notify: async () => {},
    });
    const verdict = async (page) => (await scanner.inspect(MINTS.bundled, {}, { page })).safety.verdict;
    assert.equal(await verdict('fresh'), 'reject');
    const open = Object.fromEntries(Object.keys(config.fresh.safety).map((k) => [k, k.startsWith('min') ? 0 : 1e9]));
    Object.assign(config.fresh.safety, open, { blockZeroSeconds: 2, minClusterSize: 3 });
    scanner.rulesChanged(['fresh']);
    assert.equal(await verdict('fresh'), 'pass');
    assert.equal(await verdict('smart'), 'reject');
    assert.equal(await verdict('retrace'), 'reject');
  } finally {
    fake.server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('changed filters hide alerts that no longer fit', () => {
  const coin = { lane: 'fresh', facts: { marketCap: 60_000, topHolder: 0.03, holders: 200 } };
  assert.ok(shows(coin, {}));
  assert.ok(!shows(coin, { 'fresh.maxMarketCap': 50_000 }));
  assert.ok(!shows(coin, { 'fresh.safety.maxSingleHolder': 0.02 }));
  assert.ok(shows(coin, { 'retrace.safety.maxSingleHolder': 0.02 }), 'another screen\'s safety limit does not apply');
  assert.ok(!shows(coin, { 'fresh.minHolders': 300 }));
  assert.ok(shows(coin, { 'retrace.maxMarketCap': 50_000 }), 'another tab setting does not apply');
  assert.ok(shows(coin, { 'fresh.minSwaps1h': 1 }), 'no number: older alerts survive a change');
  assert.ok(shows({ lane: 'smart', facts: { wallets: 2, yours: 1 } }, { 'smart.minWallets': 4 }), 'your own wallet plus one still counts');
});

test('changed rules change what the scanner catches, and alerts carry their numbers', async (t) => {
  const fake = await startFake();
  const dir = mkdtempSync(join(tmpdir(), 'sieve-'));
  t.after(() => { fake.server.close(); rmSync(dir, { recursive: true, force: true }); });
  const config = structuredClone(CONFIG);
  const sent = [];
  const scanner = new Scanner({
    api: new Gmgn({ apiKey: 'k', host: fake.url, limiter: new Limiter(1000, 1000) }),
    store: new Store(join(dir, 'state.json')), config, notify: async (s) => sent.push(s),
  });
  applyRules(config, CONFIG, { 'fresh.maxMarketCap': 50_000 });
  scanner.rulesChanged();
  await scanner.sweepFresh();
  assert.equal(sent.length, 0, 'the 62k coin is above the new cap');

  applyRules(config, CONFIG, {});
  scanner.rulesChanged();
  await scanner.sweepFresh();
  await scanner.sweepSmart();
  await scanner.sweepRetrace();
  assert.ok(sent.length >= 3);
  for (const s of sent) assert.ok(shows(s, {}) && s.facts.topHolder !== undefined, s.lane);
  const fresh = sent.find((s) => s.lane === 'fresh');
  assert.equal(fresh.facts.holders, 310);
  assert.ok(shows(fresh, { 'fresh.minVolume1h': 40_000 }) && !shows(fresh, { 'fresh.minVolume1h': 60_000 }));
});

test('an on-screen request goes ahead of queued background scans', async () => {
  const limiter = new Limiter(50, 5);
  const order = [];
  await limiter.take(5); // empty the bucket
  const jobs = ['scan1', 'scan2'].map((n) => limiter.take(2).then(() => order.push(n)));
  jobs.push(limiter.take(2, true).then(() => order.push('chart')));
  await Promise.all(jobs);
  assert.deepEqual(order, ['chart', 'scan1', 'scan2']);
});

test('chart candles are tidy, shared between viewers and can be refused', async (t) => {
  const fake = await startFake();
  const dir = mkdtempSync(join(tmpdir(), 'sieve-'));
  t.after(() => { fake.server.close(); rmSync(dir, { recursive: true, force: true }); });
  const sent = [];
  const scanner = new Scanner({
    api: new Gmgn({ apiKey: 'k', host: fake.url, limiter: new Limiter(1000, 1000) }),
    store: new Store(join(dir, 'state.json')), config: CONFIG, notify: async (s) => sent.push(s),
  });
  const rows = await scanner.chart(MINTS.retrace, '1h');
  assert.equal(rows.length, 16);
  assert.ok(rows.every((r) => r.length === 6 && r[0] < 1e11), 'times are in seconds');
  assert.equal(await scanner.chart(MINTS.retrace, '1h'), rows);
  assert.equal(scanner.chart(MINTS.retrace, '4h', () => false), null);
  const asked = fake.seen.filter((r) => r.path === '/v1/market/token_kline');
  assert.equal(asked.length, 1);
  assert.equal(asked[0].query.get('resolution'), '1h');

  await scanner.sweepRetrace();
  const signal = sent.find((s) => s.symbol === 'SAMPLE-C');
  assert.equal(signal.supply, 1_000_000_000);
  assert.ok(signal.levels.high > signal.levels.fib && signal.levels.fib > signal.levels.low);
});

test('backtest replays past hours and scores what came next', async () => {
  const { replay, summarize } = await import('../src/study.js');
  const start = 1_700_000_000 - (1_700_000_000 % 3600);
  // Runs 1 -> 5, fades to 1.9, then doubles.
  const closes = [1, 1, 1, 1, 1.5, 2, 3, 4, 5, 4.5, 4, 3.5, 3, 2.6, 2.3, 2.1, 2, 1.95, 1.9, 1.9, 1.9, ...Array(30).fill(3.9)];
  const candles = closes.map((c, i) => ({ time: (start + i * 900) * 1000, open: String(c), close: String(c), high: String(c), low: String(c), amount: String(i < 9 ? 60_000 : 3_000) }));
  const samples = replay(candles, CONFIG.retrace);
  const inZone = samples.filter((s) => s.ok);
  assert.ok(inZone.length >= 1 && inZone.every((s) => s.good === 1 && s.f6 > 0.9), 'the fade to the zone is followed by the double');
  assert.ok(samples.every((s) => s.t % 3600 === 0 && s.t + 6 * 3600 <= start + (closes.length - 1) * 900), 'only finished hours are scored');
  const sum = summarize(samples.map((s) => ({ mint: 'x', ...s })));
  assert.equal(sum.tables.ok[1].n, inZone.length);
});

test('block zero counts what an early wallet could still hold, not everything it ever traded', async () => {
  const { blockZero } = await import('../src/safety.js');
  const base = { created: 1000, supply: 1000, seconds: 2, mint: MINTS.clean, holders: [] };
  const churner = { address: 'C', start_holding_at: 1001, buy_amount_cur: 120, sell_amount_percentage: 0.99, amount_percentage: 0.001 };
  assert.ok(blockZero({ ...base, traders: [churner] }).total < 0.02, 'bought and sold 12% of supply many times over, holds 0.1%');
  const gifted = { address: 'G', start_holding_at: 1000, buy_amount_cur: 0, amount_percentage: 0.04 };
  assert.equal(blockZero({ ...base, traders: [gifted] }).total, 0.04, 'handed 4% at launch without buying');
  const late = { address: 'L', start_holding_at: 1900, buy_amount_cur: 500, amount_percentage: 0.5 };
  assert.equal(blockZero({ ...base, traders: [late] }).total, 0);
});

test('program accounts are not whales, a filled launchpad coin is not failed on liquidity, near limits print apart', () => {
  const curve = { address: 'Curve', addr_type: 0, is_on_curve: false, amount_percentage: 0.55 };
  const onPad = { ...inputs(MINTS.clean).info, launchpad: 'pump', launchpad_status: 0 };
  const r = fails({ info: onPad, holders: [...inputs(MINTS.clean).holders, curve] });
  assert.ok(!r.fails.some((f) => f.startsWith('Biggest holder')), r.fails.join());
  // Once the coin has a pool, a program account holding supply is a holder like any other.
  const vault = fails({ holders: [...inputs(MINTS.clean).holders, curve] });
  assert.ok(vault.fails.some((f) => f.startsWith('Biggest holder 55%')), vault.fails.join());
  // A pool name is not a launchpad, and a remembered listing row cannot switch the liquidity check off.
  const pooled = fails({ info: { ...inputs(MINTS.clean).info, launchpad: null, launchpad_platform: 'pool_meteora', launchpad_status: 0, liquidity: '300' }, listing: { launchpad: 'pump', launchpad_status: 0 } });
  assert.ok(pooled.fails.some((f) => f.startsWith('Liquidity $300')), pooled.fails.join());
  const filled = fails({ info: { ...inputs(MINTS.clean).info, launchpad: 'pump', launchpad_status: 2, liquidity: '0' } });
  assert.ok(!filled.fails.some((f) => f.startsWith('Liquidity')), filled.fails.join());
  const near = fails({ security: { ...inputs(MINTS.clean).security, top_10_holder_rate: '0.3004' } });
  assert.ok(near.fails.includes('Top 10 holders 30.04% (max 30%)'), near.fails.join());
  assert.equal(near.hard, false);
  // On a launchpad only the curve itself is excused: a second program account is a holder.
  const stash = { address: 'Stash', addr_type: 0, is_on_curve: false, amount_percentage: 0.12 };
  assert.ok(fails({ info: onPad, holders: [...inputs(MINTS.clean).holders, curve, stash] }).fails.some((f) => f.startsWith('Biggest holder 12%')));
  assert.equal(near.checks.find((c) => c.name === 'Top 10 holders').status, 'fail');
  assert.equal(fails({ security: { ...inputs(MINTS.clean).security, renounced_mint: false } }).hard, true);
});

test('smart wallets: a re-entry is a holder, an add is the newest buy, old positions keep their adds', async (t) => {
  const now = Math.floor(Date.now() / 1000);
  const tr = (side, ago, token, usd = 500, maker = 'a') => ({ transaction_hash: `${side}${ago}`, maker, side, base_address: MINTS.clean, amount_usd: usd, token_amount: token, timestamp: now - ago });
  const back = smartSignals([tr('buy', 9000, 1000), tr('sell', 8000, 1000), tr('buy', 7000, 2000)], CONFIG.smart, now);
  assert.equal(back.length, 1, 'sold out then bought back bigger');
  assert.equal(back[0].wallets[0].bought, 2000);
  const added = smartSignals([tr('buy', 36000, 1000), tr('buy', 600, 500)], CONFIG.smart, now);
  assert.equal(added[0].lastBuy, now - 600);
  assert.equal(added[0].wallets[0].buys, 2);
  assert.equal(smartSignals([tr('buy', 9000, 1000), tr('sell', 8000, 1000)], CONFIG.smart, now).length, 0);

  const dir = mkdtempSync(join(tmpdir(), 'sieve-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const scanner = new Scanner({ api: {}, store: new Store(join(dir, 'state.json')), config: CONFIG });
  const signals = () => smartSignals([...scanner.trades.values()], CONFIG.smart, now);
  // A position three days old that added an hour ago: the holder list must not erase the add.
  scanner.addTrades([tr('buy', 3600, 1000)]);
  const holder = { address: 'a', buy_amount_cur: 11_000, buy_volume_cur: 4000, start_holding_at: now - 3 * 86400, sell_amount_percentage: 0 };
  scanner.addTrades(snapshotTrades(MINTS.clean, 'X', [holder], now - 1800));
  assert.equal(signals().length, 1, 'the add survives the holder snapshot');
  assert.equal(signals()[0].wallets[0].usd, 500, 'only the money put in inside the window counts');
  // Trimming the size of the add is 9% of the whole position, not an exit.
  scanner.addTrades([tr('sell', 600, 1000)]);
  assert.equal(signals().length, 1, 'a small trim of a long-held position is not a sale');
  scanner.addTrades(snapshotTrades(MINTS.clean, 'X', [{ ...holder, sell_amount_percentage: 0.9 }], now - 60));
  assert.equal(signals().length, 0, 'but it is once the holder list says most is sold');
  assert.equal(scanner.addTrades([tr('buy', 40 * 3600, 5)]).length, 0, 'a trade already too old is not reported as new');

  // A position that began inside the window keeps its adds when the holder list is read.
  const two = new Scanner({ api: {}, store: new Store(join(dir, 'two.json')), config: CONFIG });
  two.addTrades([tr('buy', 1200, 300, 300, 'b')]);
  two.addTrades(snapshotTrades(MINTS.clean, 'X', [{ address: 'b', buy_amount_cur: 1300, buy_volume_cur: 900, start_holding_at: now - 36_000 }], now - 60));
  const [b] = smartSignals([...two.trades.values()], CONFIG.smart, now);
  assert.equal(b.lastBuy, now - 1200, 'newest buy is still the add');
  assert.equal(b.wallets[0].usd, 900);
  // Wallets that left long ago, or only trimmed, are not counted as exits.
  two.addTrades(snapshotTrades(MINTS.clean, 'X', [
    { address: 'gone', buy_amount_cur: 50, start_holding_at: now - 12 * 86400, end_holding_at: now - 9 * 86400 },
    { address: 'left', buy_amount_cur: 50, buy_volume_cur: 400, start_holding_at: now - 7200, end_holding_at: now - 3600 },
  ], now - 30));
  assert.equal(smartSignals([...two.trades.values()], CONFIG.smart, now)[0].exits, 1);
});

test('retrace: still falling, one-candle spikes and silent hours are not setups', () => {
  const start = 1_700_000_000;
  const mk = (closes, vol = (i) => (i < 6 ? 60_000 : 4_000), highs = {}) => closes.map((c, i) => ({
    time: (start + i * 900) * 1000, open: String(c), close: String(c), high: String(highs[i] ?? c), low: String(c), amount: String(vol(i)) }));
  const falling = mk([1, 1.6, 2.4, 3.5, 5, 4.2, 3.6, 3.0, 2.6, 2.3, 2.1, 2.0, 1.95, 1.9, 1.88, 1.86]);
  const r = analyzeRetrace(falling, CONFIG.retrace);
  assert.ok(r.inZone && !r.ok && r.floorAgeMin === 0, 'a new low on the last candle');
  const spike = mk([1, 1, 1.2, 1.4, 1.5, 1.45, 1.45, 1.45, 1.45, 1.45, 1.45, 1.45], undefined, { 4: 3 });
  const sp = analyzeRetrace(spike, CONFIG.retrace);
  assert.ok(sp.inZone && !sp.sustained && !sp.ok, 'a wick to 3x with no closes near it');
  const lifted = mk([1, 1.6, 2.4, 3.5, 5, 4.2, 3.6, 3.0, 2.6, 2.3, 1.9, 1.85, 2.0, 2.2, 2.3, 2.35]);
  const up = analyzeRetrace(lifted, CONFIG.retrace);
  assert.ok(up.reclaim && up.ok && up.deepest > 0.78, 'dipped into the zone and is lifting out');
  // Candles with no trades are left out by GMGN: four candles spread over hours are not "the last hour".
  const gappy = falling.filter((_, i) => i < 12 || i === 15);
  assert.ok(analyzeRetrace(gappy, CONFIG.retrace).volumeVsPeak < 0.05);
});

test('social: links are rebuilt from checked pieces, flags and well-known holders are counted', async () => {
  const { socialOf } = await import('../src/social.js');
  const s = socialOf(
    { link: { twitter_username: 'good_coin', telegram: 'https://t.me/goodcoin', website: 'javascript:alert(1)' }, dev: { twitter_name_change_history: [1, 2], cto_flag: 1 } },
    { image_dup: 1 },
    [{ address: 'k', tags: ['kol'], twitter_username: '<b>ansem</b>' }, { address: 'gone', tags: ['kol'], end_holding_at: 5 }]);
  assert.equal(s.x, 'https://x.com/good_coin');
  assert.equal(s.tg, 'https://t.me/goodcoin');
  assert.equal(s.web, undefined);
  assert.equal(s.kols, 1);
  assert.ok(!s.line.includes('ansem') && s.line.includes('community takeover'), 'a name that is not a plain X handle is not shown');
  assert.deepEqual(s.flags, ['X account was renamed 2 times', 'Logo is also used by another coin']);
  // A link that cannot safely become a button still counts as the coin having socials.
  const odd = socialOf({ link: { twitter_username: '', website: 'http://coin.fun' } }, { twitter_username: 'i/communities/189', telegram: 'https://t.me/+AbC-dEf' });
  assert.deepEqual(odd.flags, []);
  assert.equal(odd.x, undefined);
  assert.equal(odd.tg, 'https://t.me/+AbC-dEf');
  assert.ok(odd.line.includes('X + Telegram + website'));
  assert.equal(socialOf({ dev: { cto_flag: 0 } }, { cto_flag: 1, twitter: 'x.com/good?s=21' }).line, 'community takeover · X');
  assert.doesNotThrow(() => socialOf({}, {}, [{ tags: 'kol' }, null]));
  assert.equal(socialOf({ link: { twitter_username: 'home' } }).x, undefined);
  assert.equal(socialOf({ link: { twitter_username: 'https://evilsite' } }).x, undefined);
  assert.deepEqual(socialOf({ link: { twitter_username: 'N/A', telegram: '-' } }).flags, ['No X, Telegram or website']);
  assert.equal(socialOf({ link: { website: 'https://pump.fun.claim-airdrop-rewards.xyz/' } }).host, '…aim-airdrop-rewards.xyz');
  assert.equal(socialOf({}, {}, [{ tags: ['kol'], twitter_username: 'ansem' }]).line, '1 well-known wallet holding (@ansem)');
  assert.equal(socialOf({ link: { twitter_username: 'https://evil.example/x' } }).x, undefined);
  assert.deepEqual(socialOf().flags, ['No X, Telegram or website']);
});

test('rejected coins are remembered with the limit they failed', async (t) => {
  const fake = await startFake();
  const dir = mkdtempSync(join(tmpdir(), 'sieve-'));
  t.after(() => { fake.server.close(); rmSync(dir, { recursive: true, force: true }); });
  const config = structuredClone(CONFIG);
  config.fresh.minVolume1h = 90_000;
  const scanner = new Scanner({ api: new Gmgn({ apiKey: 'k', host: fake.url, limiter: new Limiter(1000, 1000) }), store: new Store(join(dir, 'state.json')), config });
  await scanner.sweepFresh();
  assert.deepEqual(scanner.rejects.fresh.map((r) => [r.symbol, r.stage, r.reasons]), [['SAMPLE-D', 'listing', ['1h volume $48.0k (min $90.0k)']]]);
  await scanner.sweepSmart();
  const bundled = scanner.rejects.smart.find((r) => r.mint === MINTS.bundled);
  assert.ok(bundled.reasons.some((x) => x.startsWith('Bundler volume 62% (max 30%)')), bundled.reasons.join());
  assert.equal(scanner.cache.get(MINTS.bundled).partial, true, 'failed on the cheap answers, so the expensive ones were not asked');
  assert.ok(!fake.seen.some((r) => r.path === '/v1/market/token_top_holders' && r.query.get('address') === MINTS.bundled && !r.query.get('tag')));
});

test('retrace: the coin it missed is caught, from hourly candles and on a log chart', async () => {
  const { hourly, recent } = await import('./ainn.js');
  const { joinCandles } = await import('../src/lanes.js');
  const at = (t, cfg = CONFIG.retrace) => analyzeRetrace(joinCandles(hourly, recent.filter((k) => k.time + 900 <= t)), cfg, t);
  const low = at(1798833600); // Jan 1, 20:00 UTC, three hours after its low
  assert.ok(Math.abs(low.multiple - 8.3) < 0.1, 'the run starts at the last swing low, not at launch');
  assert.ok(low.ok && low.scale === 'log' && Math.abs(low.deepest - 0.687) < 0.002, JSON.stringify(low));
  // With only the last 25 hours, as before, its high is out of sight.
  const t = 1798833600, blind = analyzeRetrace([...hourly.filter((k) => k.time > t - 25 * 3600 && k.time + 3600 <= recent[0].time), ...recent.filter((k) => k.time + 900 <= t)], CONFIG.retrace, t);
  assert.ok(!blind.ok);
  // A zone that starts at .74 on both scales would only have seen it on the normal chart.
  assert.notEqual(at(1798833600, { ...CONFIG.retrace, zoneLow: 0.74 }).scale, 'log');
});
