// Read-only client for GMGN OpenAPI. It never signs anything and cannot trade.
import { randomUUID } from 'node:crypto';
import dns from 'node:dns';
import { sleep, nowSec } from './util.js';

dns.setDefaultResultOrder('ipv4first'); // GMGN rejects IPv6

const CHAIN = 'sol';

// What a request really uses up. GMGN's own counts show one more than its listed weight: a
// weight 2 request leaves 2 of 5, and another weight 2 is then refused.
export const costOf = (weight) => Math.min(5, weight + 1);

// GMGN's free plan allows 5 a second. Besides the average rate, no more than `capacity` is
// spent inside any stretch of WINDOW_MS, so saved-up allowance never goes out in one burst.
const WINDOW_MS = 1050;
export class Limiter {
  constructor(rate = 4, capacity = 5) {
    Object.assign(this, { rate, capacity, tokens: capacity, last: Date.now(), blockedUntil: 0 });
    this.urgent = [];
    this.normal = [];
    this.low = []; // the backtest's requests: every other turn at most
    this.pumping = false;
    this.spent = []; // [time, weight] of the last moments
  }

  // `urgent` means someone is waiting on screen: it goes ahead of background scans.
  take(weight, urgent = false) {
    return new Promise((resolve) => {
      (urgent === 'low' ? this.low : urgent ? this.urgent : this.normal).push({ weight, resolve });
      if (!this.pumping) this.pump();
    });
  }

  async pump() {
    this.pumping = true;
    while (this.urgent.length || this.normal.length || this.low.length) {
      const now = Date.now();
      if (now < this.blockedUntil) { await sleep(this.blockedUntil - now); continue; }
      this.tokens = Math.min(this.capacity, this.tokens + ((now - this.last) / 1000) * this.rate);
      this.last = now;
      const queue = this.urgent.length ? this.urgent : this.low.length && (!this.normal.length || this.turn) ? this.low : this.normal;
      const { weight, resolve } = queue[0];
      this.spent = this.spent.filter(([at]) => now - at < WINDOW_MS);
      const lately = this.spent.reduce((a, [, w]) => a + w, 0);
      if (lately && lately + weight > this.capacity) { await sleep(WINDOW_MS - (now - this.spent[0][0]) + 5); continue; }
      if (this.tokens >= weight) {
        this.spent.push([now, weight]);
        this.tokens -= weight;
        queue.shift();
        if (queue !== this.urgent) { this.n = (this.n || 0) + 1; this.turn = this.n % 5 !== 0; } // four in five turns
        resolve();
      } else await sleep(Math.ceil(((weight - this.tokens) / this.rate) * 1000));
    }
    this.pumping = false;
  }

  block(untilMs) {
    this.blockedUntil = Math.max(this.blockedUntil, untilMs);
    this.tokens = 0;
    this.last = this.blockedUntil; // refill from empty, so no burst when the cooldown ends
  }
}

// Some routes wrap the payload a second time in {code, data}. Peel until real.
export function unwrap(x) {
  while (x && typeof x === 'object' && !Array.isArray(x) && 'code' in x && 'data' in x) {
    if (Number(x.code) !== 0) throw new Error(`GMGN error ${x.code}: ${x.message || x.error || ''}`);
    x = x.data;
  }
  return x;
}

export class Gmgn {
  constructor({ apiKey, host = 'https://openapi.gmgn.ai', limiter = new Limiter() }) {
    this.apiKey = apiKey;
    this.host = host;
    this.limiter = limiter;
  }

  // A short throttle is waited out and retried once, so one 429 does not abandon a sweep.
  async request(method, path, options = {}) {
    try {
      return await this.send(method, path, options);
    } catch (e) {
      if (!(e.retryInMs <= 60_000)) throw e;
      return this.send(method, path, options); // the limiter holds this until the cooldown is over
    }
  }

  async send(method, path, { query = {}, body, weight = 1, urgent = false } = {}) {
    await this.limiter.take(costOf(weight), urgent);
    const url = new URL(path, this.host);
    for (const [k, v] of Object.entries(query)) {
      for (const item of [].concat(v)) url.searchParams.append(k, String(item));
    }
    url.searchParams.set('timestamp', String(nowSec()));
    url.searchParams.set('client_id', randomUUID());

    const res = await fetch(url, {
      method,
      headers: { 'X-APIKEY': this.apiKey, 'Content-Type': 'application/json', 'User-Agent': 'sieve-scanner/1.0' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20_000),
    });
    const text = await res.text();
    let json;
    try { json = JSON.parse(text); } catch { throw new Error(`${path}: HTTP ${res.status} (not JSON)`); }

    if (res.status === 429) {
      // Never retry inside a cooldown: GMGN extends the ban each time.
      const reset = Number(json.reset_at || res.headers.get('x-ratelimit-reset')) || nowSec() + 30;
      this.limiter.block(reset * 1000 + 1000);
      // What GMGN says about the limit, for the server log (no key or wallet data).
      console.error(`429 ${path} weight=${weight} ${json.error ?? json.code} "${json.message ?? ''}" limit=${res.headers.get('x-ratelimit-limit')} remaining=${res.headers.get('x-ratelimit-remaining')} reset_in=${reset - nowSec()}s`);
      const retryInMs = Math.max(0, (reset - nowSec()) * 1000);
      const error = new Error(`Rate limited by GMGN, pausing ${Math.ceil(retryInMs / 1000)}s`);
      throw Object.assign(error, { retryInMs });
    }
    if (res.status === 401 || res.status === 403) {
      throw new Error(`GMGN refused the request (${res.status}): ${json.message || json.error || 'check API key; IPv4 only'}`);
    }
    if (Number(json.code) !== 0) throw new Error(`${path}: ${json.message || json.error || `code ${json.code}`}`);
    return unwrap(json.data);
  }

  async smartTrades() {
    const d = await this.request('GET', '/v1/user/smartmoney', { query: { chain: CHAIN, limit: 200 } });
    return d?.list ?? [];
  }

  async topVolume(range = {}) {
    const d = await this.request('GET', '/v1/market/rank', {
      query: { chain: CHAIN, interval: '24h', order_by: 'volume', direction: 'desc', limit: 100, filters: ['renounced', 'frozen'], ...range },
      weight: 3,
    });
    return d?.rank ?? [];
  }

  // The coins with the most smart wallets in them over the last day.
  async smartCoins(range = {}) {
    const d = await this.request('GET', '/v1/market/rank', {
      query: { chain: CHAIN, interval: '24h', order_by: 'smart_degen_count', direction: 'desc', limit: 100, filters: ['renounced', 'frozen'], ...range },
      weight: 3,
    });
    return d?.rank ?? [];
  }

  // The busiest coins that already have a real pool, whatever their age.
  async activeCoins(range = {}) {
    const d = await this.request('GET', '/v1/market/rank', {
      query: { chain: CHAIN, interval: '6h', order_by: 'volume', direction: 'desc', limit: 100, filters: ['renounced', 'frozen'], ...range },
      weight: 3,
    });
    return d?.rank ?? [];
  }

  // Small, young coins ranked by the last hour's trading, with that hour's numbers.
  // (GMGN's new-coin list only reports 24h totals, so it cannot answer "last hour".)
  async newCoins(range = {}) {
    const d = await this.request('GET', '/v1/market/rank', {
      query: { chain: CHAIN, interval: '1h', order_by: 'volume', direction: 'desc', limit: 100, filters: ['renounced', 'frozen'], ...range },
      weight: 3,
    });
    return d?.rank ?? [];
  }

  async candles(address, resolution, fromSec, toSec, urgent = false) {
    // The API takes milliseconds here.
    const d = await this.request('GET', '/v1/market/token_kline', {
      query: { chain: CHAIN, address, resolution, from: fromSec * 1000, to: toSec * 1000 },
      weight: 2,
      urgent,
    });
    return d?.list ?? [];
  }

  info(address) { return this.request('GET', '/v1/token/info', { query: { chain: CHAIN, address } }); }
  security(address) { return this.request('GET', '/v1/token/security', { query: { chain: CHAIN, address } }); }

  async holders(address, extra = {}) {
    const d = await this.request('GET', '/v1/market/token_top_holders', {
      query: { chain: CHAIN, address, limit: 100, order_by: 'amount_percentage', direction: 'desc', ...extra },
      weight: 5,
    });
    return d?.list ?? [];
  }

  async traders(address, orderBy = 'buy_volume_cur') {
    const d = await this.request('GET', '/v1/market/token_top_traders', {
      query: { chain: CHAIN, address, limit: 100, order_by: orderBy, direction: 'desc' },
      weight: 5,
    });
    return d?.list ?? [];
  }

  async walletActivity(wallet) {
    const d = await this.request('GET', '/v1/user/wallet_activity', {
      query: { chain: CHAIN, wallet_address: wallet, limit: 30, type: ['buy', 'sell'] },
      weight: 3,
    });
    return d?.activities ?? [];
  }
}
