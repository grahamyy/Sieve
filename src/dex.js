// Prices and pool figures from DEX Screener: free, no key, 30 coins in one request.
// Used to follow coins already listed, so GMGN's small allowance is left for finding them.
import { num, toSec, isMint, sleep } from './util.js';

const HOST = 'https://api.dexscreener.com';
const PER_CALL = 30;
const GAP_MS = 1100; // at most about 55 requests a minute, well under what they allow

// The pool worth quoting: the deepest one in which this coin is the thing being priced.
export function quoteOf(mint, pairs) {
  const mine = pairs.filter((p) => p?.chainId === 'solana' && p.baseToken?.address === mint && num(p.priceUsd) > 0);
  const depth = (p) => num(p.liquidity?.usd) ?? -1;
  const p = mine.sort((a, b) => depth(b) - depth(a) || (num(b.volume?.h24) || 0) - (num(a.volume?.h24) || 0))[0];
  if (!p) return undefined;
  const side = (w) => ({ buys: num(p.txns?.[w]?.buys) ?? 0, sells: num(p.txns?.[w]?.sells) ?? 0, usd: num(p.volume?.[w]) ?? 0, change: num(p.priceChange?.[w]) });
  return {
    mint, symbol: String(p.baseToken.symbol || '').slice(0, 24),
    price: num(p.priceUsd),
    liquidity: num(p.liquidity?.usd), // a launchpad curve has none
    marketCap: num(p.marketCap) ?? num(p.fdv),
    pool: p.pairAddress,
    openedAt: Math.min(...mine.map((x) => toSec(num(x.pairCreatedAt) || Infinity))),
    m5: side('m5'), h1: side('h1'), h6: side('h6'), h24: side('h24'),
  };
}

export class Dex {
  constructor({ host = HOST, gapMs = GAP_MS } = {}) {
    Object.assign(this, { host, gapMs, next: 0, calls: 0, refused: 0 });
  }

  // A Map of coin -> quote. Coins DEX Screener does not know are left out.
  async quotes(mints) {
    const list = [...new Set(mints)].filter(isMint);
    const out = new Map();
    for (let i = 0; i < list.length; i += PER_CALL) {
      const part = list.slice(i, i + PER_CALL);
      const pairs = await this.get(`/tokens/v1/solana/${part.join(',')}`);
      for (const mint of part) { const q = quoteOf(mint, pairs); if (q) out.set(mint, q); }
    }
    return out;
  }

  async get(path) {
    const at = Math.max(Date.now(), this.next);
    this.next = at + this.gapMs;
    await sleep(at - Date.now());
    this.calls += 1;
    const res = await fetch(new URL(path, this.host), { headers: { Accept: 'application/json', 'User-Agent': 'sieve-scanner/1.0' }, signal: AbortSignal.timeout(15_000) });
    if (!res.ok) {
      this.refused += 1;
      if (res.status === 429) this.next = Date.now() + 60_000;
      throw new Error(`DEX Screener answered ${res.status}`);
    }
    const json = await res.json();
    return Array.isArray(json) ? json : Array.isArray(json?.pairs) ? json.pairs : [];
  }
}
