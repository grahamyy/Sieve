// Collects past data for two questions, at low priority: does a pool that is big for a coin's
// market cap say anything, and do wallets that made big test buys go on to launches?
import { readFileSync, appendFileSync, mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { num, first, toSec, nowSec, sleep, isMint } from './util.js';

const HOUR = 3600, SOL = 'So11111111111111111111111111111111111111112';
const g5 = (x) => (Number.isFinite(x) ? Number(x.toPrecision(5)) : null);
const lines = (f) => { try { return readFileSync(f, 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } }); } catch { return []; } };
const LOW = { urgent: 'low' };

export class Pull {
  constructor({ dir, api, rows }) {
    Object.assign(this, { dir, api, errors: {}, last: '', got: {}, at: nowSec() });
    mkdirSync(dir, { recursive: true });
    this.rows = readFileSync(rows, 'utf8').trim().split('\n').map((l) => { const [m, t] = l.split(','); return [m, +t]; });
  }
  f(name) { return join(this.dir, name); }
  add(name, x) { appendFileSync(this.f(name), `${JSON.stringify(x)}\n`); this.got[name] = (this.got[name] || 0) + 1; }
  status() { return { min: Math.round((nowSec() - this.at) / 60), got: this.got, left: this.left, errors: this.errors, last: this.last, stage: this.stage, mb: Math.round(process.memoryUsage().rss / 1e6) }; }

  // Runs one thing per item, a few at a time, and carries on after a failure.
  async each(name, todo, n, fn) {
    this.left ??= {};
    const list = [...todo];
    const work = async () => {
      while (list.length) {
        this.left[name] = list.length;
        const x = list.shift();
        try { await fn(x); } catch (e) {
          this.errors[name] = (this.errors[name] || 0) + 1; this.last = `${name}: ${e.message}`;
          if (/Rate limited/.test(e.message)) { list.push(x); await sleep(15_000); }
        }
      }
      this.left[name] = 0;
    };
    await Promise.all(Array.from({ length: n }, work));
  }
  start() {
    this.pools().catch((e) => { this.last = `pools: ${e.message}`; });
    this.tests().catch((e) => { this.last = `tests: ${e.message}`; });
  }

  async pools() {
    const sol = lines(this.f('sol.jsonl'));
    if (!sol.length) for (let to = nowSec(); to > 1794780000 - 4 * 86400; to -= 99 * HOUR) {
      const k = await this.api.candles(SOL, '1h', to - 99 * HOUR, to, 'low');
      this.add('sol.jsonl', k.map((x) => [toSec(num(x.time)), g5(num(x.close))]));
    }
    const have = new Set(lines(this.f('pools.jsonl')).map((x) => x.m + x.t));
    await this.each('pools', this.rows.filter(([m, t]) => !have.has(m + t)), 2, async ([m, t]) => {
      const k = await this.api.candles(m, '1h', t - 2 * HOUR, t + 97 * HOUR, 'low');
      this.add('pools.jsonl', { m, t, c: k.map((x) => [Math.round((toSec(num(x.time)) - t) / HOUR), g5(num(x.open)), g5(num(x.high)), g5(num(x.low)), g5(num(x.close)), Math.round(num(x.volume) ?? num(x.amount) ?? 0)]).sort((a, b) => a[0] - b[0]) });
    });
  }

  async info(m) {
    const i = await this.api.request('GET', '/v1/token/info', { query: { chain: 'sol', address: m }, ...LOW });
    return { m, made: toSec(num(i.creation_timestamp) || 0), open: toSec(num(i.open_timestamp) || 0), pad: first(i.launchpad_platform, i.launchpad), st: num(i.launchpad_status), ex: i.pool?.exchange, liq: g5(num(i.liquidity)), price: g5(num(i.price?.price)), sup: first(num(i.circulating_supply), num(i.total_supply)), ath: g5(num(i.ath_price)), dev: first(i.dev?.creator_address, i.dev?.address), devN: num(i.dev?.creator_created_count), br: g5(num(i.pool?.base_reserve)), qr: g5(num(i.pool?.quote_reserve)), qs: i.pool?.quote_symbol };
  }

  // Who was early and big in recent launches, good and bad, and what those wallets did in the two days before.
  async tests() {
    let list = lines(this.f('launches.jsonl'));
    if (!list.length) {
      const seen = new Map(), base = { chain: 'sol', direction: 'desc', limit: 100, filters: ['renounced', 'frozen'] };
      for (const [a, b] of [['360m', '1440m'], ['1440m', '2880m'], ['2880m', '4320m']]) for (const q of [{ interval: '24h', order_by: 'volume' }, { interval: '24h', order_by: 'history_highest_market_cap' }, { interval: '24h', order_by: 'volume', max_marketcap: 60_000 }, { interval: '24h', order_by: 'volume', max_marketcap: 20_000 }]) {
        const d = await this.api.request('GET', '/v1/market/rank', { query: { ...base, ...q, min_created: a, max_created: b }, weight: 3, ...LOW });
        for (const r of d?.rank ?? []) if (isMint(r.address)) seen.set(r.address, r);
      }
      const all = [...seen.values()].map((r) => ({ m: r.address, s: String(r.symbol || '').slice(0, 16), ath: g5(num(r.history_highest_market_cap)), mc: g5(num(r.market_cap)), made: toSec(num(r.creation_timestamp) || num(r.created_timestamp) || 0), open: toSec(num(r.open_timestamp) || 0), liq: g5(num(r.liquidity)), dev: r.creator, pad: first(r.launchpad_platform, r.launchpad), keys: undefined }));
      const mix = (l, n) => l.sort(() => Math.random() - 0.5).slice(0, n);
      list = [...mix(all.filter((x) => x.ath >= 400_000), 90).map((x) => ({ ...x, kind: 'big' })), ...mix(all.filter((x) => x.ath >= 60_000 && x.ath <= 150_000), 90).map((x) => ({ ...x, kind: 'small' }))].sort(() => Math.random() - 0.5);
      this.sample = { all: all.length, big: all.filter((x) => x.ath >= 400_000).length };
      for (const x of list) this.add('launches.jsonl', x);
    }
    const read = new Set(lines(this.f('early.jsonl')).map((x) => x.m));
    await this.each('early', list.filter((x) => !read.has(x.m)), 1, async (x) => {
      const d = await this.api.request('GET', '/v1/market/token_top_traders', { query: { chain: 'sol', address: x.m, limit: 100, order_by: 'buy_volume_cur', direction: 'desc' }, weight: 5, ...LOW });
      const w = (d?.list ?? []).map((r) => ({ a: r.address, ty: num(r.addr_type) || 0, st: toSec(num(r.start_holding_at) || 0), en: toSec(num(r.end_holding_at) || 0), buy: g5(num(r.buy_volume_cur)), sell: g5(num(r.sell_volume_cur)), n: (num(r.buy_tx_count_cur) || 0) + (num(r.sell_tx_count_cur) || 0), pr: g5(num(r.profit)), tg: [...(r.tags || []), ...(r.maker_token_tags || [])].join('|'), fu: r.native_transfer?.from_address || r.native_transfer?.address, made: toSec(num(r.created_at) || 0) }));
      this.add('early.jsonl', { m: x.m, w });
    });
    const early = lines(this.f('early.jsonl')), by = new Map(list.map((x) => [x.m, x])), done = new Set(lines(this.f('acts.jsonl')).map((x) => x.m + x.a)), todo = [];
    for (const { m, w } of early) {
      const L = by.get(m); if (!L?.made) continue;
      const pick = w.filter((x) => !x.ty && x.st >= L.made - 60 && x.st <= L.made + 600 && x.buy >= 300 && !/sandwich/.test(x.tg)).sort((a, b) => b.buy - a.buy).slice(0, 8).map((x) => x.a);
      if (L.dev && !pick.includes(L.dev)) pick.push(L.dev);
      for (const a of pick) if (!done.has(m + a)) todo.push({ m, a, made: L.made, dev: a === L.dev ? 1 : 0 });
    }
    await this.each('acts', todo.sort(() => Math.random() - 0.5), 2, async (x) => {
      const rows = []; let cursor, pages = 0;
      for (; pages < 4; pages++) {
        const d = await this.api.request('GET', '/v1/user/wallet_activity', { query: { chain: 'sol', wallet_address: x.a, limit: 100, type: ['buy', 'sell'], ...(cursor && { cursor }) }, weight: 3, ...LOW });
        const part = d?.activities ?? [];
        rows.push(...part.map((r) => [toSec(num(r.timestamp)), (r.event_type ?? r.type) === 'buy' ? 1 : 0, r.token?.address ?? r.token_address, g5(num(r.cost_usd)), g5(num(r.token_amount))]));
        cursor = d?.next; if (!cursor || !part.length || toSec(num(part[part.length - 1].timestamp)) < x.made - 48 * HOUR) { pages++; break; }
      }
      this.add('acts.jsonl', { ...x, pages, r: rows });
    });
    // What became of the coins those wallets bought big and sold within the hour.
    const coins = new Map();
    for (const x of lines(this.f('acts.jsonl'))) {
      const pos = new Map();
      for (const [t, buy, m, usd] of x.r.sort((a, b) => a[0] - b[0])) { if (!pos.has(m)) pos.set(m, { t, buy: 0 }); if (buy) pos.get(m).buy += usd || 0; }
      for (const [m, p] of pos) if (isMint(m) && p.buy >= 200 && p.t < x.made) coins.set(m, 1);
    }
    this.coinsSeen = coins.size;
    const known = new Set(lines(this.f('tested.jsonl')).map((x) => x.m));
    await this.each('tested', [...coins.keys()].filter((m) => !known.has(m)).sort(() => Math.random() - 0.5), 2, async (m) => this.add('tested.jsonl', await this.info(m)));
  }

  // A file as packed text: 14 bits a character, so a page of it carries a lot.
  async page(name, part, from, size) {
    if (!/^[a-z0-9]+\.jsonl$/.test(name)) return 'no';
    this.packs ??= new Map();
    const key = `${name}:${from}`;
    if (!this.packs.has(key) || !part) {
      let raw;
      if (name === 'wallets.jsonl') raw = this.wallets();
      else { const f = [this.f(name), join(this.dir, '..', name)].find((x) => existsSync(x)); if (!f) return 'none'; raw = readFileSync(f, 'utf8').split('\n').slice(from).join('\n'); }
      this.packs.clear(); this.packs.set(key, deflateRawSync(raw, { level: 9 }));
    }
    const b = this.packs.get(key), per = Math.floor((Math.min(size, 44_000) * 14) / 8 / 7) * 7, s = b.subarray(part * per, (part + 1) * per);
    let out = `${b.length} ${s.length} ${Math.ceil(b.length / per)}\n`, acc = 0, bits = 0;
    for (const x of s) { acc = (acc << 8) | x; bits += 8; if (bits >= 14) { bits -= 14; out += String.fromCharCode(0x4e00 + ((acc >> bits) & 0x3fff)); acc &= (1 << bits) - 1; } }
    if (bits) out += String.fromCharCode(0x4e00 + ((acc << (14 - bits)) & 0x3fff));
    return out;
  }

  // From the earlier collection: early buys of $200 or more by wallets that show up in two coins or more.
  wallets() {
    const rows = [], count = new Map(), coins = [];
    const text = readFileSync(this.f('coins3.jsonl'), 'utf8').split('\n');
    for (const l of text) {
      let x; try { x = JSON.parse(l); } catch { continue; }
      if (!x.c?.length) continue;
      const t0 = x.c[0][0], i = coins.length, hi = (h) => x.c.filter((k) => k[0] < t0 + h * HOUR).reduce((a, k) => Math.max(a, k[2]), 0);
      coins.push([x.m, t0, x.c[0][1], hi(1), hi(24), x.c[x.c.length - 1][4], x.c[x.c.length - 1][0] - t0]);
      for (const w of x.w) if (!w[1] && w[2] > 0 && w[5] >= 200 && w[2] <= t0 + HOUR) { rows.push([w[0], i, w[2] - t0, w[3] ? w[3] - w[2] : -1, Math.round(w[5]), Math.round(w[6] ?? 0), w[7] + w[8], Math.round(w[11] ?? 0), /sniper/.test(w[13]) | (/bundler/.test(w[13]) << 1) | (/creator|dev/.test(w[13]) << 2) | (/sandwich/.test(w[13]) << 3) | (/smart_degen/.test(w[13]) << 4), w[15]]); count.set(w[0], (count.get(w[0]) || 0) + 1); }
    }
    const ids = new Map(), id = (a) => { if (!ids.has(a)) ids.set(a, ids.size); return ids.get(a); };
    return [JSON.stringify(coins), ...rows.filter((r) => count.get(r[0]) >= 2).map((r) => JSON.stringify([id(r[0]), ...r.slice(1)])), JSON.stringify([...ids.keys()].map((a) => a.slice(0, 8)))].join('\n');
  }
}
