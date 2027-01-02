// A stand-in for DEX Screener: the sample coins' figures, in its own format.
import { createServer } from 'node:http';
import { MINTS } from './fake-gmgn.js';

const price = { [MINTS.clean]: 0.00024, [MINTS.bundled]: 0.00009, [MINTS.retrace]: 0.00041, [MINTS.fresh]: 0.000062 };
export function fakePair(mint) {
  const p = price[mint] ?? 0.0001;
  return { chainId: 'solana', baseToken: { address: mint, symbol: 'SAMPLE' }, priceUsd: String(p), marketCap: p * 1e9, liquidity: { usd: 48_000 },
    txns: { h1: { buys: 120, sells: 105 }, h24: { buys: 3000, sells: 2800 } }, volume: { h1: 6000, h24: 620_000 }, priceChange: { h1: 2, h24: -18 }, pairCreatedAt: Date.now() - 30 * 3600_000 };
}
export function startDex(port = 0) {
  const server = createServer((req, res) => res.end(JSON.stringify(req.url.split('/').pop().split(',').map(fakePair))));
  return new Promise((ok) => server.listen(port, '127.0.0.1', () => ok({ server, url: `http://127.0.0.1:${server.address().port}` })));
}
