// The backtest behind the Alpha screen. It fetches the old candles of coins picked by a
// public data set at the time (so coins that died since are included), and of coins smart
// wallets bought, then measures which signals came before good and bad outcomes.
import { readFileSync, appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { cleanCandles, readChart, whatNext } from './chartread.js';
import { MARKET } from './marketcard.js';
import { num, toSec, nowSec, sleep, isMint, IGNORED_MINTS } from './util.js';

const HOUR = 3600;
const g5 = (x) => Number(x.toPrecision(5));
const pack = (rows) => cleanCandles(rows).map((k) => [k.t, g5(k.o), g5(k.h), g5(k.l), g5(k.c), Math.round(k.v)]);
const readLines = (file) => { try { return readFileSync(file, 'utf8').split('\n').flatMap((l) => { try { return l ? [JSON.parse(l)] : []; } catch { return []; } }); } catch { return []; } };

export class Lab {
  constructor({ dir, api, sample, trades }) {
    Object.assign(this, { api, trades, dir });
    mkdirSync(dir, { recursive: true });
    this.fileA = join(dir, 'past2.jsonl'); // GMGN sends at most 100 candles, so before and after are asked for separately
    this.fileB = join(dir, 'smart.jsonl');
    const [head, ...rows] = readFileSync(sample, 'utf8').trim().split('\n').map((l) => l.trim().split(','));
    this.sample = rows.map((r) => Object.fromEntries(head.map((h, i) => [h, i ? (r[i] === '' ? undefined : Number(r[i])) : r[0]])));
    this.a = new Map(readLines(this.fileA).map((x) => [`${x.m}:${x.t}`, JSON.stringify(x.c)])); // kept as text: far less memory
    this.b = new Map(readLines(this.fileB).map((x) => [x.m, x]));
    this.errors = 0; this.lastError = '';
  }

  status() { return { past: this.a.size, of: this.sample.length, empty: [...this.a.values()].filter((c) => c.length < 300).length, smart: this.b.size, errors: this.errors, lastError: this.lastError }; }

  async collect(gapMs = 1800, smartCoins = 300) {
    const smart = this.smartTodo(smartCoins);
    const jobs = [];
    const past = this.sample.filter((s) => !this.a.has(`${s.token_address}:${s.t}`));
    // One in four requests goes to the smart-wallet coins until they are done.
    while (past.length || smart.length) { jobs.push(...past.splice(0, 3).map((s) => ['a', s])); if (smart.length) jobs.push(['b', smart.shift()]); }
    for (const [kind, job] of jobs) {
      const began = Date.now();
      try { await (kind === 'a' ? this.fetchPast(job) : this.fetchSmart(job)); } catch (e) {
        this.errors++; this.lastError = e.message;
        if (/Rate limited/.test(e.message)) await sleep(20_000);
      }
      await sleep(Math.max(0, gapMs - (Date.now() - began)));
    }
  }

  async fetchPast(s) {
    const [was, next] = await Promise.all([this.api.candles(s.token_address, '15m', s.t - 25 * HOUR, s.t - 1, true), this.api.candles(s.token_address, '15m', s.t, s.t + 24.5 * HOUR, true)]);
    const before = pack(was).filter((k) => k[0] < s.t), after = pack(next).filter((k) => k[0] >= s.t);
    const c = [...before, ...after];
    this.a.set(`${s.token_address}:${s.t}`, JSON.stringify(c));
    appendFileSync(this.fileA, `${JSON.stringify({ m: s.token_address, t: s.t, c })}\n`);
  }

  // Coins with live smart-wallet buys old enough to know what came next, in a fixed shuffled order.
  smartTodo(max) {
    const by = new Map();
    for (const t of this.trades()) {
      if (t.side === 'hold' || !isMint(t.base_address) || IGNORED_MINTS.has(t.base_address)) continue;
      if (!by.has(t.base_address)) by.set(t.base_address, []);
      by.get(t.base_address).push([toSec(num(t.timestamp)), t.side === 'buy' ? 1 : -1, Math.round(num(t.amount_usd) || 0), t.maker.slice(0, 8)]);
    }
    const old = nowSec() - 7 * HOUR;
    const key = (m) => [...m].reduce((a, ch) => (a * 31 + ch.charCodeAt(0)) >>> 0, 7);
    return [...by].filter(([m, l]) => !this.b.has(m) && l.some((x) => x[1] === 1 && x[0] < old && x[2] >= 100))
      .sort((a, b) => key(a[0]) - key(b[0])).slice(0, Math.max(0, max - this.b.size)).map(([m, l]) => ({ m, l: l.sort((x, y) => x[0] - y[0]) }));
  }

  async fetchSmart({ m, l }) {
    const now = nowSec();
    const x = { m, l, at: now, c: pack(await this.api.candles(m, '15m', now - 70 * HOUR, now, true)) };
    this.b.set(m, x);
    appendFileSync(this.fileB, `${JSON.stringify(x)}\n`);
  }

  // One row per past entry: what was known then, and what came next.
  rowsPast(set, rule) {
    const ruleKey = JSON.stringify(rule ?? {});
    if (this.cached?.key !== ruleKey || this.cached.size !== this.a.size) {
      const rows = [];
      for (const s of this.sample) {
        const raw = this.a.get(`${s.token_address}:${s.t}`);
        if (!raw) continue;
        const c = cleanCandles(JSON.parse(raw));
        const f = readChart(c, s.t), y = f && whatNext(c, s.t, rule);
        if (!f || !y) continue;
        const tx = s.buys_1h + s.sells_1h;
        const row = {
          set: s.set, mint: s.token_address, t: s.t, ...f,
          age: s.age_hours, liq: s.liquidity_usd, turnover: s.volume_24h_usd / s.liquidity_usd, tx, buyShare: s.buys_1h / tx,
          ticket: s.volume_24h_usd / 24 / tx, lp: s.lp_locked, top10: s.top10_pct, holders: s.holders, insider: s.insider_pct,
          bundler: s.bundler_pct, fresh: s.fresh_wallet_pct, dev: s.dev_pct, r24: s.r24h, ch1: s.c1, ch24: s.c24, y,
        };
        row.mkGood = cardScore(MARKET.good, row);
        row.mkCrash = cardScore(MARKET.crash, row);
        row.market = row.mkGood - row.mkCrash;
        rows.push(row);
      }
      this.cached = { key: ruleKey, size: this.a.size, rows };
    }
    return this.cached.rows.filter((r) => set === undefined || r.set === set);
  }

  // One row per coin-hour in which smart wallets were buying, and a comparison hour when they were not.
  rowsSmart(rule) {
    const rows = [];
    for (const { m, l, c: raw, at } of this.b.values()) {
      const c = cleanCandles(raw);
      const first = l[0][0];
      for (let t = Math.ceil((first + 60) / HOUR) * HOUR; t <= at - (rule?.hours ?? 6) * HOUR; t += HOUR) {
        const f = readChart(c, t), y = f && whatNext(c, t, { hours: 6, ...rule });
        if (!f || !y || f.active < 0.5) continue;
        const win = (h) => l.filter((x) => x[0] >= t - h * HOUR && x[0] < t);
        const w1 = win(1), w4 = win(4);
        const buyers = (w) => new Set(w.filter((x) => x[1] === 1 && x[2] >= 50).map((x) => x[3])).size;
        const sellers = (w) => new Set(w.filter((x) => x[1] === -1).map((x) => x[3])).size;
        const usd = (w, side) => w.filter((x) => x[1] === side).reduce((a, x) => a + x[2], 0);
        rows.push({ mint: m, t, ...f, buyers1: buyers(w1), buyers4: buyers(w4), sellers4: sellers(w4), net4: usd(w4, 1) - usd(w4, -1),
          lean4: w4.length ? (usd(w4, 1) - usd(w4, -1)) / (usd(w4, 1) + usd(w4, -1) || 1) : undefined, y });
      }
    }
    return rows;
  }
}

// ---- Numbers ----

const r3 = (x) => (Number.isFinite(x) ? Math.round(x * 1000) / 1000 : null);
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / (xs.length || 1);
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : null; };
// n, coins, share that hit the target first, share that halved, average and typical result after costs.
export const stat = (rows) => [rows.length, new Set(rows.map((r) => r.mint)).size, r3(mean(rows.map((r) => r.y.good))), r3(mean(rows.map((r) => (r.y.fEnd <= -0.5 ? 1 : 0)))),
  r3(mean(rows.map((r) => r.y.net))), r3(median(rows.map((r) => r.y.net))), r3(mean(rows.map((r) => (r.y.up >= 1 ? 1 : 0))))];

export function quantiles(rows, name, k = 5) {
  const have = rows.filter((r) => Number.isFinite(r[name]));
  const s = have.map((r) => r[name]).sort((a, b) => a - b);
  const cuts = [...new Set(Array.from({ length: k - 1 }, (_, i) => s[Math.floor(((i + 1) * s.length) / k)]))];
  const out = [];
  let lo = -Infinity;
  for (const hi of [...cuts, Infinity]) { const q = have.filter((r) => r[name] >= lo && r[name] < hi); if (q.length) out.push([Number.isFinite(lo) ? g5(lo) : 'min', ...stat(q)]); lo = hi; }
  return out;
}

const SKIP = new Set(['set', 'mint', 't', 'y', 'price', 'high', 'low', 'floor', 'vwap', 'r24', 'mkGood', 'mkCrash', 'market']);
export const featureNames = (rows) => [...new Set(rows.flatMap((r) => Object.keys(r)))].filter((k) => !SKIP.has(k));

// A filter like "age>24,ret1<0.1,liq>20000".
export function parseFilter(text) {
  const parts = String(text || '').split(',').filter(Boolean).map((p) => { const m = p.match(/^([A-Za-z0-9]+)(>|<)(-?[\d.]+)$/); if (!m) throw new Error(`Bad filter ${p}`); return [m[1], m[2], Number(m[3])]; });
  return (r) => parts.every(([k, op, v]) => (op === '>' ? r[k] > v : r[k] < v));
}

// ---- Fitting a scorecard ----

// Each number is cut into steps and each step earns points: a small logistic model on those
// steps, held close to zero so that weak evidence earns few points.
export function fitCard(rows, names, label, { k = 5, l2 = 12, rounds = 40, offset = () => 0 } = {}) {
  const spec = names.map((name) => {
    const s = rows.map((r) => r[name]).filter(Number.isFinite).sort((a, b) => a - b);
    const cuts = [...new Set(Array.from({ length: k - 1 }, (_, i) => g5(s[Math.floor(((i + 1) * s.length) / k)])))].filter((c) => c > s[0]);
    return { name, cuts, w: new Array(cuts.length + 1).fill(0) };
  });
  const step = (c, v) => (Number.isFinite(v) ? c.cuts.filter((x) => v >= x).length : -1);
  const X = rows.map((r) => spec.map((c) => step(c, r[c.name])));
  const y = rows.map(label);
  const per = new Map(); // a coin sampled three times counts once in all
  for (const r of rows) per.set(r.mint, (per.get(r.mint) || 0) + 1);
  const sw = rows.map((r) => 1 / per.get(r.mint));
  const p0 = Math.min(0.99, Math.max(0.01, mean(y)));
  let b = Math.log(p0 / (1 - p0));
  // One number at a time, each against what the others already explain, so that numbers
  // telling the same story share the points instead of each earning all of them.
  const z = Float64Array.from(rows, (r) => b + offset(r)); // what the market points already say
  for (let it = 0; it < rounds; it++) {
    for (let j = 0; j < spec.length; j++) {
      const w = spec[j].w, grad = w.map((v) => l2 * v), hess = w.map(() => l2);
      for (let i = 0; i < X.length; i++) {
        const q = X[i][j];
        if (q < 0) continue;
        const p = 1 / (1 + Math.exp(-z[i]));
        grad[q] += sw[i] * (p - y[i]); hess[q] += sw[i] * p * (1 - p);
      }
      const d = w.map((_, q) => -grad[q] / hess[q]);
      for (let q = 0; q < w.length; q++) w[q] += d[q];
      for (let i = 0; i < X.length; i++) if (X[i][j] >= 0) z[i] += d[X[i][j]];
    }
    let gb = 0, hb = 1e-6;
    for (let i = 0; i < X.length; i++) { const p = 1 / (1 + Math.exp(-z[i])); gb += sw[i] * (p - y[i]); hb += sw[i] * p * (1 - p); }
    const db = -gb / hb; b += db;
    for (let i = 0; i < X.length; i++) z[i] += db;
  }
  return { b: r3(b), card: spec.map((c) => [c.name, c.cuts, c.w.map((w) => Math.round(w * 100) / 100)]) };
}
export const cardScore = (card, r) => card.reduce((a, [name, cuts, w]) => a + (Number.isFinite(r[name]) ? w[cuts.filter((x) => r[name] >= x).length] : 0), 0);

export function auc(rows, score, label) {
  const s = rows.map((r) => [score(r), label(r)]).sort((a, b) => a[0] - b[0]);
  let pos = 0, neg = 0, rank = 0;
  for (let i = 0; i < s.length;) {
    let j = i; while (j < s.length && s[j][0] === s[i][0]) j++;
    for (let q = i; q < j; q++) if (s[q][1]) { rank += (i + j + 1) / 2; pos++; } else neg++;
    i = j;
  }
  return pos && neg ? r3((rank - (pos * (pos + 1)) / 2) / (pos * neg)) : null;
}
