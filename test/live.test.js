import test from 'node:test';
import assert from 'node:assert/strict';
import { tradeOf, LiveWallets } from '../src/live.js';

const W = 'Wa11et1111111111111111111111111111111111111', COIN = 'CoinMint11111111111111111111111111111111111';
const tx = ({ tokens = [0, 500], lamports = [3e9, 1.99e9], err = null } = {}) => ({
  blockTime: 1_800_000_000, transaction: { signatures: ['sig'], message: { accountKeys: [{ pubkey: W }, { pubkey: 'x' }] } },
  meta: { err, fee: 10_000_000, preBalances: [lamports[0], 1], postBalances: [lamports[1], 1],
    preTokenBalances: [{ owner: W, mint: COIN, uiTokenAmount: { uiAmountString: String(tokens[0]) } }], postTokenBalances: [{ owner: W, mint: COIN, uiTokenAmount: { uiAmountString: String(tokens[1]) } }] },
});

test('live: a followed wallet\'s buy and sale are read from its balances; transfers and failures are not trades', () => {
  const buy = tradeOf(tx(), W, 150);
  assert.equal(buy.side, 'buy'); assert.equal(buy.base_address, COIN); assert.ok(Math.abs(buy.amount_usd - 150) < 0.01, 'one SOL, fee left out');
  assert.equal(tradeOf(tx({ tokens: [500, 0], lamports: [1e9, 3e9] }), W, 150).side, 'sell');
  assert.equal(tradeOf(tx({ lamports: [1e9, 0.99e9] }), W, 150), null, 'an airdrop');
  assert.equal(tradeOf(tx({ err: {} }), W, 150), null);
});

test('live: it subscribes each wallet, reports its trade, and never puts the key in an error', async () => {
  const sent = [], got = []; let ws;
  class Socket { constructor(url) { ws = this; this.url = url; setTimeout(() => this.onopen(), 1); } send(x) { sent.push(JSON.parse(x)); } close() { this.onclose(); } }
  const live = new LiveWallets({ key: 'secret-key', wallets: () => [W], solUsd: async () => 150, onTrade: (t) => got.push(t), Socket, fetcher: async () => ({ ok: true, json: async () => ({ result: tx() }) }) });
  const run = live.listen();
  await new Promise((ok) => setTimeout(ok, 10));
  assert.deepEqual(sent[0].params[0], { mentions: [W] });
  ws.onmessage({ data: JSON.stringify({ id: 1, result: 77 }) });
  ws.onmessage({ data: JSON.stringify({ params: { subscription: 77, result: { value: { signature: 'sig', err: null } } } }) });
  await new Promise((ok) => setTimeout(ok, 10));
  const used = live.used;
  ws.onmessage({ data: JSON.stringify({ params: { subscription: 77, result: { value: { signature: 'dust', err: null, logs: ['Program log: Instruction: Transfer'] } } } }) });
  await new Promise((ok) => setTimeout(ok, 10)); assert.ok(live.used - used < 0.1, 'spam is not read');
  assert.equal(got.length, 1); assert.equal(live.status().following, 1);
  ws.onerror(new Error('wss://x?api-key=secret-key')); assert.ok(!JSON.stringify(live.status()).includes('secret-key'));
  ws.close(); await run;
});

test('live: it stays inside the free Helius plan', () => {
  const live = new LiveWallets({ key: 'k', wallets: () => [W], solUsd: async () => 150, onTrade: () => {} }), T = 1_800_000_000;
  assert.ok(live.spend(24_000, T)); assert.ok(!live.spend(2_000, T), 'the day is used up');
  assert.ok(live.spend(1, T + 86_400), 'a new day starts over'); assert.ok(25_000 * 31 < 1_000_000);
});
