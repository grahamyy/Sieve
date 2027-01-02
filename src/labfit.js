// Questions asked of the collected coins. Every hour of every coin becomes a row: what could be
// seen then, and what came next. Wallets are judged only on coins that were over by then.
import { readChart } from './chartread.js';
import { buyerFacts, cap } from './wallets.js';

const HOUR = 3600, BAR = 900;
const r3 = (x) => (Number.isFinite(x) ? Math.round(x * 1000) / 1000 : null);
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[s.length >> 1] : NaN; };

export const setOf = (s) => (s.launch < 1796688000 ? 0 : s.launch < 1797552000 ? 1 : s.old ? 3 : 2); // Dec 8 and Dec 18, 2026 (UTC)
export const unpack = (a) => { const out = []; for (let i = 0; i < a.length; i += 6) out.push({ t: a[i], o: a[i + 1], h: a[i + 2], l: a[i + 3], c: a[i + 4], v: a[i + 5] }); return out; };

// Where the run into the high began: the lowest price since the last time the coin stood at
// 2.5 times that price, so an earlier run is not counted as part of this one.
export function legStart(c, iHigh, turn = 2.5) {
  let at = iHigh;
  for (let i = iHigh; i >= 0; i--) {
    if (c[i].l < c[at].l) at = i;
    else if (i < at && c[i].h >= c[at].l * turn) break;
  }
  return at;
}

export function pullback(c, t, hours = 100) {
  const k = c.filter((x) => x.t + BAR <= t && x.t > t - hours * HOUR);
  if (k.length < 8) return null;
  let iH = 0; k.forEach((x, i) => { if (x.h > k[iH].h) iH = i; });
  const iL = legStart(k, iH), high = k[iH].h, low = k[iL].l, price = k[k.length - 1].c;
  const winLow = Math.min(...k.slice(0, iH + 1).map((x) => x.l));
  let iF = iH; for (let i = iH; i < k.length; i++) if (k[i].l < k[iF].l) iF = i;
  const floor = k[iF].l, lin = (p) => (high - p) / (high - low), log = (p) => Math.log(high / p) / Math.log(high / low), win = (p) => (high - p) / (high - winLow);
  if (!(high > low)) return null;
  const half = high - 0.5 * (high - low);
  return { lin: lin(price), log: log(price), win: win(price), linDeep: lin(floor), logDeep: log(floor), winDeep: win(floor), leg: high / low, highH: (t - k[iH].t) / HOUR, floorH: (t - k[iF].t) / HOUR, held: k.slice(iL).filter((x) => x.c >= half).length, off: price / floor - 1 };
}

// Bought at the first trade after `t`, sold at the target, the stop, or when time is up. Costs 4%.
export function outcome(c, t, { hours = 24, target = 1, stop = 0.5, cost = 0.04 } = {}) {
  let i = 0, j = c.length;
  while (i < j) { const m = (i + j) >> 1; if (c[m].t < t) i = m + 1; else j = m; }
  if (!i) return null;
  const e = i < c.length && c[i].t < t + hours * HOUR ? c[i].o : c[i - 1].c, end = t + hours * HOUR;
  let exit, hit = 0, up = 0, down = 0, last = e;
  for (; i < c.length && c[i].t < end; i++) {
    const k = c[i];
    up = Math.max(up, k.h / e - 1); down = Math.min(down, k.l / e - 1); last = k.c;
    if (exit === undefined) {
      if (k.l <= e * (1 - stop)) { hit = -1; exit = k.o < e * (1 - stop) ? k.o : k.c < e * (1 - stop) * 0.5 ? k.c : e * (1 - stop); } else if (k.h >= e * (1 + target)) { hit = 1; exit = e * (1 + target); }
    }
  }
  exit ??= last;
  return { good: hit === 1 ? 1 : 0, net: exit / e - 1 - cost, up, down, fEnd: last / e - 1 };
}

// Rows, built once per coin and kept as they are asked for.
export function hourRows(s, coin) {
  const c = unpack(coin.c), rows = [];
  if (c.length < 12) return rows;
  const end = s.launch + 100 * HOUR;
  // Hours before the data set recorded the coin are left out: it is only listed because it lived that long.
  for (let t = Math.ceil(Math.max(c[0].t + 3 * HOUR, s.seen) / HOUR) * HOUR; t + 24 * HOUR <= end; t += HOUR) {
    const seen = c.filter((k) => k.t + BAR <= t);
    const last = seen[seen.length - 1];
    if (!last) continue;
    const hourUsd = seen.filter((k) => k.t >= t - HOUR).reduce((a, k) => a + k.v, 0);
    const mc = last.c * 1e9;
    if (t - last.t > 3 * BAR || hourUsd < 1000 || mc < 15_000) continue; // quiet or already dead: no screen lists it
    const f = readChart(c, t), p = pullback(c, t);
    if (!f || !p) continue;
    rows.push({ mint: s.m, t, set: setOf(s), ageH: (t - c[0].t) / HOUR, mc, hourUsd, ...f, ...p });
  }
  return rows;
}

const SKIP = ['mint', 't', 'set', 'price', 'high', 'low', 'floor', 'vwap', 'y'];
// Young coins, half an hour to three hours old, for the New screen.
export function youngRows(s, coin) {
  const c = unpack(coin.c), rows = [];
  if (!c.length) return rows;
  const open = c[0].t, end = s.launch + 100 * HOUR;
  for (let t = Math.ceil(Math.max(open + HOUR / 2, s.seen) / 1800) * 1800; t <= open + 3 * HOUR && t + 24 * HOUR <= end; t += 1800) {
    const k = c.filter((x) => x.t + BAR <= t), last = k[k.length - 1];
    if (!last || t - last.t > 2 * BAR) continue;
    const mc = last.c * 1e9, hour = k.filter((x) => x.t >= t - HOUR), hourUsd = hour.reduce((a, x) => a + x.v, 0), high = Math.max(...k.map((x) => x.h)), low = Math.min(...k.slice(1).map((x) => x.l), last.l);
    if (mc < 8000 || hourUsd < 5000) continue;
    const before = k.filter((x) => x.t < t - 1800).pop();
    rows.push({ mint: s.m, t, set: setOf(s), ageH: (t - open) / HOUR, mc, hourUsd, turnover: hourUsd / mc, fromHigh: last.c / high - 1, fromLow: last.c / low - 1, ret30: before ? last.c / before.c - 1 : undefined, last15: last.c / last.o - 1, swing: mean(k.slice(-4).map((x) => (x.h - x.l) / x.c)), volTrend: hourUsd ? last.v / (hourUsd / Math.min(4, hour.length)) : undefined });
  }
  return rows;
}

export function parseFilter(text) {
  const parts = String(text || '').split(',').filter(Boolean).map((p) => { const m = p.match(/^([A-Za-z0-9]+)(>|<)(-?[\d.]+)$/); if (!m) throw new Error(`Bad filter ${p}`); return [m[1], m[2], Number(m[3])]; });
  return (r) => parts.every(([k, op, v]) => (op === '>' ? r[k] >= v : r[k] < v));
}
// One pick per coin a day: the first hour it qualified.
export function firstOnly(rows) {
  const last = new Map();
  return rows.filter((r) => { const p = last.get(r.mint); if (p !== undefined && r.t - p < 24 * HOUR) return false; last.set(r.mint, r.t); return true; });
}
// picks, coins, doubled before halving, +100% at any time, +300%, down by half at the end, average, typical, average with the best 2% cut off
export const stat = (rows) => {
  const nets = rows.map((r) => r.y.net).sort((a, b) => a - b), ends = rows.map((r) => Math.min(r.y.fEnd, 20) - 0.04);
  return { n: rows.length, coins: new Set(rows.map((r) => r.mint)).size, good: r3(mean(rows.map((r) => r.y.good))), x2: r3(mean(rows.map((r) => +(r.y.up >= 1)))), x4: r3(mean(rows.map((r) => +(r.y.up >= 3)))), half: r3(mean(rows.map((r) => +(r.y.fEnd <= -0.5)))), net: r3(mean(nets)), med: r3(median(nets)), hold: r3(mean(ends)) };
};
export function buckets(rows, name, cuts, k = 5) {
  const have = rows.filter((r) => Number.isFinite(r[name]));
  const s = have.map((r) => r[name]).sort((a, b) => a - b);
  const at = cuts ?? [...new Set(Array.from({ length: k - 1 }, (_, i) => s[Math.floor(((i + 1) * s.length) / k)]))];
  const out = [];
  let lo = -Infinity;
  for (const hi of [...at, Infinity]) { const q = have.filter((r) => r[name] >= lo && r[name] < hi); if (q.length) out.push({ from: Number.isFinite(lo) ? r3(lo) : 'min', ...stat(q) }); lo = hi; }
  return out;
}
export const names = (rows) => Object.keys(rows[0] ?? {}).filter((k) => !SKIP.includes(k));

// ---- Wallets ----
// w: [address, type, start, end, last, buyUsd, sellUsd, buys, sells, avgCost, avgSold, profit, realized, tags, created, funder]
const BAD = ['bundler', 'rat_trader', 'sniper', 'creator', 'dev_team', 'transfer_in', 'wash_trader', 'dev', 'sandwich_bot'];
export function trades(sample, coins) {
  const out = [];
  for (const s of sample) {
    const x = coins.get(s.m);
    if (!x || x.c.length < 6) continue;
    const open = x.c[0];
    for (const w of x.w) {
      const [a, type, start, end, last, buy, sell, buys, sells, , , profit] = w;
      if (type || !(start > 0) || !(buy >= 50) || !Number.isFinite(profit)) continue;
      const tags = String(w[13]).split('|').map((t) => t.replace('~', ''));
      out.push({ a, mint: s.m, set: setOf(s), start, end: end > start ? end : 0, over: end > start ? end : start + 72 * HOUR, buy, sell, buys, sells, roi: profit / buy, profit, bad: tags.some((t) => BAD.includes(t)) ? 1 : 0, known: start >= s.seen ? 1 : 0, smart: tags.includes('smart_degen') ? 1 : 0, kol: tags.includes('renowned') || tags.includes('kol') ? 1 : 0, late: (start - open) / HOUR, heldH: ((end > start ? end : Math.max(last, start)) - start) / HOUR, funder: w[15], born: w[14] > open - 2 * HOUR ? 1 : 0 });
    }
  }
  return out;
}
// Each wallet's record from coins that were over before `cut`.
export function records(all, cut, { minHeldH = 0, copyable = true } = {}) {
  const by = new Map();
  for (const x of all) {
    if (x.over >= cut || x.start >= cut) continue;
    if (copyable && (x.bad || x.heldH < minHeldH || x.buys + x.sells > 400)) continue;
    let r = by.get(x.a);
    if (!r) by.set(x.a, r = { a: x.a, n: 0, win: 0, big: 0, buy: 0, profit: 0, rois: [], smart: 0, kol: 0 });
    r.n++; r.buy += x.buy; r.profit += x.profit; r.win += x.roi > 0 ? 1 : 0; r.big += x.roi >= 1 ? 1 : 0; r.rois.push(Math.min(5, x.roi)); r.smart ||= x.smart; r.kol ||= x.kol;
  }
  for (const r of by.values()) { r.winRate = r.win / r.n; r.bigRate = r.big / r.n; r.roi = r.profit / r.buy; r.med = median(r.rois); r.avg = mean(r.rois); delete r.rois; }
  return by;
}

// Walk forward: when a wallet buys, its record holds only coins that were already over. Two
// scores: what it made itself (own), and what a buyer 15 minutes behind it made (lead).
export function walk(all, charts, { k = 5, rule } = {}) {
  const evs = all.filter((x) => charts.has(x.mint)).sort((a, b) => a.start - b.start);
  for (const x of evs) x.y = outcome(charts.get(x.mint), x.start + 900, rule);
  const due = evs.filter((x) => x.y).flatMap((x) => [[x.over, x, 0], [x.start + 24 * HOUR + 900, x, 1]]).sort((a, b) => a[0] - b[0]);
  // A wallet that only buys week-old coins looks good because those rarely crash within a day. So
  // each result is measured against the average buy in coins of the same age.
  const AGES = [0.33, 0.67, 1, 2, 6, 24, 72], ageOf = (x) => AGES.filter((h) => x.late >= h).length;
  const norm = AGES.concat(0).map(() => ({ n: 20, net: -5, good: 2, own: 0, on: 20 }));
  const rec = new Map();
  let p = 0;
  const of = (a) => { let r = rec.get(a); if (!r) rec.set(a, r = { n: 0, own: 0, win: 0, nl: 0, lead: 0, hit: 0, raw: 0, usd: 0 }); return r; };
  for (const x of evs) {
    for (; p < due.length && due[p][0] <= x.start; p++) {
      const [, e, kind] = due[p], r = of(e.a), b = norm[ageOf(e)];
      if (kind) { const net = cap(e.y.net); r.nl++; r.raw += net; r.lead += net - b.net / b.n; r.hit += e.y.good - b.good / b.n; b.n++; b.net += net; b.good += e.y.good; } else { const own = cap(e.roi); r.n++; r.own += own - b.own / b.on; r.win += e.roi > 0 ? 1 : 0; r.usd += Math.max(-1e5, Math.min(1e5, e.profit)); b.own += own; b.on++; }
    }
    const r = rec.get(x.a), b = norm[ageOf(x)];
    x.rn = r?.n ?? 0; x.rl = r?.nl ?? 0;
    x.own = (r?.own ?? 0) / (x.rn + k); x.lead = (r?.lead ?? 0) / (x.rl + k); x.hitx = (r?.hit ?? 0) / (x.rl + k);
    x.rwin = r?.n ? r.win / r.n : undefined; x.raw = r?.nl ? r.raw / r.nl : undefined; x.rusd = r?.usd ?? 0;
    x.par = b.net / b.n; // what buys in coins this old usually make
  }
  return { evs, rec };
}

// What the wallets in a coin looked like at each hour, from buys made by then.
export function addWallets(rows, evs) {
  const by = new Map();
  for (const x of evs) { if (!by.has(x.mint)) by.set(x.mint, []); by.get(x.mint).push(x); }
  for (const r of rows) Object.assign(r, buyerFacts(by.get(r.mint) ?? [], r.t));
  return rows;
}

// Points for how well a number separates winners from the rest: 0.5 is a coin toss.
export function auc(rows, score, label) {
  const s = rows.map((r) => [score(r), label(r)]).filter((x) => Number.isFinite(x[0])).sort((a, b) => a[0] - b[0]);
  let pos = 0, neg = 0, rank = 0;
  for (let i = 0; i < s.length;) {
    let j = i; while (j < s.length && s[j][0] === s[i][0]) j++;
    for (let q = i; q < j; q++) if (s[q][1]) { rank += (i + j + 1) / 2; pos++; } else neg++;
    i = j;
  }
  return pos > 4 && neg > 4 ? r3((rank - (pos * (pos + 1)) / 2) / (pos * neg)) : null;
}
