// A pretend GMGN server with made-up coins, shaped like the real responses.
import { createServer } from 'node:http';

export const MINTS = {
  clean: 'C1eanSmartBuy1111111111111111111111111111111',
  bundled: 'Bund1edCoin111111111111111111111111111111111',
  retrace: 'RetraceCoin11111111111111111111111111111111',
  fresh: 'FreshCoin1111111111111111111111111111111111',
  quiet: 'QuietRetrace111111111111111111111111111111',
  older: 'BoughtYesterday111111111111111111111111111',
};

const now = () => Math.floor(Date.now() / 1000);
const names = { [MINTS.clean]: 'SAMPLE-A', [MINTS.bundled]: 'SAMPLE-B', [MINTS.retrace]: 'SAMPLE-C', [MINTS.fresh]: 'SAMPLE-D', [MINTS.quiet]: 'SAMPLE-E', [MINTS.older]: 'SAMPLE-F' };
const wallet = (i, extra = {}) => ({
  address: `Ho1der${i}`, addr_type: 0, amount_percentage: 0.015, buy_amount_cur: 15_000_000,
  start_holding_at: now() - 3000 + i, sell_amount_percentage: 0, profit: 500, tags: [], maker_token_tags: [],
  native_transfer: { from_address: `Funder${i}` }, ...extra,
});

export function fakeData(path, q) {
  const mint = q.get('address');
  const bad = mint === MINTS.bundled;
  const mc = { [MINTS.clean]: 240_000, [MINTS.bundled]: 90_000, [MINTS.retrace]: 410_000, [MINTS.fresh]: 62_000 }[mint] ?? 100_000;
  if (path === '/v1/user/smartmoney') {
    const t = now() - 900;
    return { list: [MINTS.clean, MINTS.bundled].flatMap((m) => [1, 2, 3].map((i) => ({
      transaction_hash: `${m}-${i}`, maker: `Smart${i}`, side: 'buy', base_address: m,
      base_token: { symbol: names[m] }, amount_usd: 800, token_amount: 1000, timestamp: t + i,
    }))) };
  }
  if (path === '/v1/token/info') {
    return { symbol: names[mint], circulating_supply: '1000000000', creation_timestamp: now() - 3600, liquidity: '32000',
      price: { price: String(mc / 1e9), volume_24h: String(mint === MINTS.quiet ? 12_000 : 620_000) }, stat: { fresh_wallet_rate: '0.08', top_10_holder_rate: '0.18' }, dev: {} };
  }
  if (path === '/v1/token/security') {
    return { renounced_mint: true, renounced_freeze_account: true, burn_status: 'burn', top_10_holder_rate: '0.18',
      bundler_trader_amount_rate: bad ? '0.62' : '0.07', sell_tax: '' };
  }
  // Smart wallets that bought 20 hours ago: too old for the live feed, visible in the holder list.
  if (path === '/v1/market/token_top_holders' && q.get('tag') === 'smart_degen') {
    if (mint !== MINTS.older) return { list: [] };
    return { list: [1, 2, 3].map((i) => wallet(i, {
      address: `Early${i}`, tags: ['smart_degen'], start_holding_at: now() - 20 * 3600 + i,
      buy_amount_cur: 1000, buy_volume_cur: 700, sell_amount_percentage: 0,
    })) };
  }
  if (path === '/v1/market/token_top_holders' || path === '/v1/market/token_top_traders') {
    const rows = Array.from({ length: 12 }, (_, i) => wallet(i));
    if (bad) rows.push(wallet(99, { amount_percentage: 0.14, maker_token_tags: ['bundler'], start_holding_at: now() - 3600 }));
    rows.push({ address: 'Pool', addr_type: 2, amount_percentage: 0.4 });
    return { list: rows };
  }
  if (path === '/v1/market/rank' && q.get('order_by') === 'smart_degen_count') {
    return { code: 0, data: { rank: [{ address: MINTS.older, symbol: 'SAMPLE-F', market_cap: 100_000, smart_degen_count: 3 }] } };
  }
  if (path === '/v1/market/rank' && q.get('interval') === '1h') {
    return { code: 0, data: { rank: [{ address: MINTS.fresh, symbol: 'SAMPLE-D', market_cap: 62_000, creation_timestamp: now() - 1500,
      volume: 48_000, swaps: 640, holder_count: 310, buys: 390, sells: 250, smart_degen_count: 2 }] } };
  }
  if (path === '/v1/market/rank') {
    // The real route wraps the list in a second envelope.
    const rank = [
      { address: MINTS.quiet, symbol: 'SAMPLE-E', volume: 12_000, market_cap: 100_000 },
      { address: MINTS.retrace, symbol: 'SAMPLE-C', volume: 620_000, market_cap: 410_000 },
    ].filter((r) => r.volume >= Number(q.get('min_volume') || 0) && r.volume <= Number(q.get('max_volume') || Infinity));
    return { code: 0, data: { rank } };
  }
  if (path === '/v1/market/token_kline') {
    const start = Math.floor(now() / 900) * 900 - 16 * 900; // the last candle closed within the past 15 minutes
    // Runs 1 -> 5, fades to a low of 1.84 on shrinking volume, and holds there at 1.86 (0.785 retrace).
    const closes = [1, 1.6, 2.4, 3.5, 5, 4.2, 3.6, 3.0, 2.6, 2.3, 2.1, 1.95, 1.84, 1.85, 1.87, 1.86];
    return { list: closes.map((c, i) => ({
      time: (start + i * 900) * 1000, open: String(c), close: String(c), high: String(c), low: String(c),
      // volume is in dollars, amount in tokens (as GMGN sends them)
      volume: String((i < 6 ? 60_000 : 4_000) * (mint === MINTS.quiet ? 0.03 : 1)),
      amount: String(((i < 6 ? 60_000 : 4_000) * (mint === MINTS.quiet ? 0.03 : 1)) / c),
    })) };
  }
  if (path === '/v1/user/wallet_activity') return { activities: [] };
  return null;
}

export function startFake(port = 0) {
  const seen = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    seen.push({ path: url.pathname, query: url.searchParams, key: req.headers['x-apikey'] });
    const data = fakeData(url.pathname, url.searchParams);
    res.end(JSON.stringify(data ? { code: 0, data } : { code: 404, message: 'unknown route' }));
  });
  return new Promise((ok) => server.listen(port, '127.0.0.1', () => ok({ server, seen, url: `http://127.0.0.1:${server.address().port}` })));
}

if (process.argv[1]?.endsWith('fake-gmgn.js')) startFake(Number(process.argv[2]) || 9911).then((f) => console.log(f.url));
