import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { CONFIG } from '../config.js';
import { Dex, quoteOf } from '../src/dex.js';
import { Limiter } from '../src/gmgn.js';
import { Scanner } from '../src/scanner.js';
import { Store } from '../src/store.js';
import { nowSec } from '../src/util.js';

const mintOf = (i) => `Sieve${String(i).replace(/0/g, 'z')}`.padEnd(40, 'a');
const pair = (mint, price, usd, extra = {}) => ({ chainId: 'solana', baseToken: { address: mint, symbol: 'T' }, priceUsd: String(price), liquidity: usd === undefined ? undefined : { usd }, pairCreatedAt: 1_798_000_000_000, ...extra });

test('the deepest pool is quoted, and only pools that price this coin', () => {
  const m = mintOf(1);
  const q = quoteOf(m, [pair(m, 9, 20), pair(m, 2, 50_000), pair(mintOf(2), 7, 1e9), pair(m, 5, 1e9, { chainId: 'base' })]);
  assert.equal(q.price, 2);
  assert.equal(q.liquidity, 50_000);
  assert.equal(quoteOf(mintOf(3), []), undefined);
});

test('open alerts are priced 30 to a request, and GMGN is asked only about unknown coins', async (t) => {
  const prices = new Map(Array.from({ length: 65 }, (_, i) => [mintOf(i + 1), { price: 2, usd: 40_000 }]));
  const unknown = mintOf(65);
  prices.delete(unknown);
  const asked = [];
  const server = createServer((req, res) => {
    const mints = req.url.split('/').pop().split(',');
    asked.push(mints.length);
    res.end(JSON.stringify(mints.filter((m) => prices.has(m)).map((m) => pair(m, prices.get(m).price, prices.get(m).usd))));
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  t.after(() => server.close());
  const store = new Store(join(mkdtempSync(join(tmpdir(), 'sieve-dex-')), 'state.json'));
  for (let i = 1; i <= 65; i++) store.addSignal({ lane: 'retrace', mint: mintOf(i), symbol: 'T', price: 1, facts: { liquidity: 90_000 } }, nowSec() - 600);
  const gmgn = [];
  const scanner = new Scanner({ api: { info: async (m) => { gmgn.push(m); return { price: { price: '3' } }; } }, dex: new Dex({ host: `http://127.0.0.1:${server.address().port}`, gapMs: 0 }), store, config: CONFIG });
  await scanner.sweepOutcomes();
  assert.deepEqual(asked, [30, 30, 5]);
  assert.deepEqual(gmgn, [unknown]);
  const at = (i) => store.data.signals.find((s) => s.mint === mintOf(i));
  assert.equal(at(1).lastPrice, 2);
  assert.equal(at(65).lastPrice, 3);
  assert.equal(at(1).drained, undefined, 'GMGN said 90k at the alert; that is never compared with DEX Screener');

  // The price halves and the pool shrinks as it should: fine. Then the pool is emptied.
  Object.assign(prices.get(mintOf(1)), { price: 1, usd: 28_500 });
  await scanner.sweepOutcomes();
  assert.equal(at(1).drained, undefined);
  Object.assign(prices.get(mintOf(1)), { price: 50, usd: 40 });
  await scanner.sweepOutcomes();
  assert.match(at(1).drained, /Liquidity fell/);
  assert.equal(at(1).peak, 2, 'a price in an empty pool is not a new high');
});

test('a DEX Screener failure leaves the old prices alone', async () => {
  const store = new Store(join(mkdtempSync(join(tmpdir(), 'sieve-dex-')), 'state.json'));
  store.addSignal({ lane: 'fresh', mint: mintOf(1), symbol: 'T', price: 1, facts: {} }, nowSec() - 600);
  const scanner = new Scanner({ api: {}, dex: new Dex({ host: 'http://127.0.0.1:1', gapMs: 0 }), store, config: CONFIG });
  await scanner.run('outcomes');
  assert.ok(scanner.status.outcomes.error);
  assert.equal(store.data.signals[0].lastPrice, 1);
});

test('saved-up allowance is never spent in one burst', async () => {
  const limiter = new Limiter(4, 5);
  const from = Date.now(), at = [];
  await Promise.all([5, 1, 1].map((w) => limiter.take(w).then(() => at.push(Date.now() - from))));
  assert.ok(at[0] < 100 && at[1] >= 1400, String(at));
});
