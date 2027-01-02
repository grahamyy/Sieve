// Which wallets are worth following, judged by their own past. For every buy a wallet made in a
// coin that is now over, two things are kept: what the wallet made, and what someone buying 15
// to 30 minutes after it made ("lead"). In testing the first said nothing about its next coins
// and the second did, so wallets are ranked on lead.
import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { num, toSec } from './util.js';

const HOUR = 3600;
const K = 5; // a short record counts for little: every wallet starts with five average buys
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
export const cap = (x, hi = 3) => Math.max(-1, Math.min(hi, x));

// Insiders, launch bots and sandwich bots: nobody can copy those.
const BAD = ['bundler', 'rat_trader', 'sniper', 'creator', 'dev_team', 'transfer_in', 'wash_trader', 'dev', 'sandwich_bot'];

// A coin's buyer list as GMGN sends it, as plain buys. Pools and tiny buys are left out.
export function buysOf(rows) {
  const out = new Map();
  for (const r of rows) {
    const start = toSec(num(r.start_holding_at) || 0), buy = num(r.buy_volume_cur), end = toSec(num(r.end_holding_at) || 0);
    if (!r.address || num(r.addr_type) || !(start > 0) || !(buy >= 50) || out.has(r.address)) continue;
    const tags = [...(r.tags || []), ...(r.maker_token_tags || [])];
    out.set(r.address, { a: r.address, start, end: end > start ? end : 0, buy, sell: num(r.sell_volume_cur) ?? 0, profit: num(r.profit), trades: (num(r.buy_tx_count_cur) || 0) + (num(r.sell_tx_count_cur) || 0), bad: tags.some((t) => BAD.includes(t)) ? 1 : 0 });
  }
  return [...out.values()];
}

// What the buyers of a coin say about it at time `t`. Shares and averages only: in the backtest the
// list holds a coin's biggest 100 buyers of all time, so a count would give away what was still to come.
// Each buy carries its wallet's record:
// rn and own (coins it was in, what it made), rl and lead (what its followers made).
export const isProven = (x) => x.rl >= 3 && x.lead > 0.08 && !x.bad;
export function buyerFacts(buys, t) {
  const inn = buys.filter((x) => x.start <= t - 60);
  if (!inn.length) return {};
  const holds = (x) => !x.end || x.end > t, recent = (x) => x.start > t - 4 * HOUR;
  const known = inn.filter((x) => x.rn >= 2), k4 = known.filter(recent), led = inn.filter((x) => x.rl >= 2 && !x.bad), led4 = led.filter(recent), lh = led.filter(holds), kh = known.filter(holds);
  const avg = (list, key, least) => (list.length >= least ? mean(list.map((x) => x[key])) : undefined);
  return {
    goodShare: known.length >= 5 ? inn.filter(isProven).length / known.length : undefined,
    good4Share: k4.length >= 3 ? k4.filter(isProven).length / k4.length : undefined,
    own4: avg(k4, 'own', 3), lead4: avg(k4, 'lead', 3), led4: avg(led4, 'lead', 2),
    ownAll: avg(known, 'own', 5), leadAll: avg(known, 'lead', 5), leadHold: avg(lh, 'lead', 3), ownHold: avg(kh, 'own', 3),
    stay: inn.filter(holds).length / inn.length, badShare: mean(inn.map((x) => x.bad)),
  };
}

export class WalletBook {
  constructor(file) {
    Object.assign(this, { file, at: 0, coins: {}, own: [0, 0], lead: [0, 0], w: new Map() });
    try {
      const d = JSON.parse(readFileSync(file, 'utf8'));
      Object.assign(this, { at: d.at, coins: d.coins, own: d.own, lead: d.lead, w: new Map(Object.entries(d.w)) });
    } catch (e) { if (e.code !== 'ENOENT') console.error(`[wallets] cannot read the wallet book: ${e.message}`); }
  }

  get size() { return this.w.size; }

  // The record of one wallet: how many coins, and how far its followers did above the average.
  of(a) {
    const r = this.w.get(a), mo = this.own[1] ? this.own[0] / this.own[1] : 0, ml = this.lead[1] ? this.lead[0] / this.lead[1] : 0;
    const [n = 0, own = 0, nl = 0, lead = 0, hit = 0] = r ?? [];
    return { rn: n, own: (own + K * mo) / (n + K) - mo, rl: nl, lead: (lead + K * ml) / (nl + K) - ml, hits: hit };
  }

  // Adds a coin that is over: each buy with `roi` (what the wallet made) and `net` (what a follower made).
  add(mint, buys, now) {
    if (this.coins[mint]) return;
    this.coins[mint] = now;
    for (const x of buys) {
      const r = this.w.get(x.a) ?? [0, 0, 0, 0, 0, 0];
      if (Number.isFinite(x.roi)) { r[0]++; r[1] += cap(x.roi); this.own[0] += cap(x.roi); this.own[1]++; }
      if (Number.isFinite(x.net)) { r[2]++; r[3] += cap(x.net); r[4] += x.good ? 1 : 0; this.lead[0] += cap(x.net); this.lead[1]++; }
      r[5] = Math.max(r[5], x.start);
      this.w.set(x.a, r);
    }
    this.at = now;
  }

  // The best wallets that have been active lately.
  best(now, { least = 4, days = 21, max = 40 } = {}) {
    return [...this.w].filter(([, r]) => r[2] >= least && now - r[5] < days * 86400)
      .map(([address, r]) => ({ address, ...this.of(address), last: r[5] })).filter((x) => x.lead > 0.08).sort((a, b) => b.lead - a.lead).slice(0, max);
  }

  save(now) {
    // Wallets seen once, long ago, say nothing and are dropped.
    for (const [a, r] of this.w) if (r[0] < 2 && r[2] < 2 && now - r[5] > 60 * 86400) this.w.delete(a);
    for (const [m, at] of Object.entries(this.coins)) if (now - at > 120 * 86400) delete this.coins[m];
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      const round = ([n, own, nl, lead, hit, last]) => [n, +own.toFixed(3), nl, +lead.toFixed(3), hit, last];
      writeFileSync(`${this.file}.tmp`, JSON.stringify({ at: this.at, coins: this.coins, own: this.own, lead: this.lead, w: Object.fromEntries([...this.w].map(([a, r]) => [a, round(r)])) }));
      renameSync(`${this.file}.tmp`, this.file);
    } catch (e) { console.error(`[wallets] cannot save the wallet book: ${e.message}`); }
  }
}
