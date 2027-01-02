// Reads a coin's chart the way the Alpha screen needs it. Pure functions: candles in,
// numbers out. The live screen and the backtest both use this file, so what was tested
// is what runs.
import { num, toSec } from './util.js';

export const BAR = 900; // 15-minute candles
const HOUR = 3600;

export const cleanCandles = (list) => list
  .map((k) => (Array.isArray(k)
    ? { t: k[0], o: k[1], h: k[2], l: k[3], c: k[4], v: k[5] || 0 }
    : { t: toSec(num(k.time)), o: num(k.open), h: num(k.high), l: num(k.low), c: num(k.close), v: num(k.volume) ?? num(k.amount) ?? 0 }))
  .filter((k) => k.t && k.o > 0 && k.h > 0 && k.l > 0 && k.c > 0)
  .sort((a, b) => a.t - b.t);

const sum = (xs, f) => xs.reduce((a, x) => a + f(x), 0);
const ema = (xs, n) => { let e = xs[0]; const a = 2 / (n + 1); for (const x of xs) e = e + a * (x - e); return e; };

// GMGN sends at most 100 candles: 25 hours of them.
// Everything known about the chart at time `t`, from candles that had closed by then.
export function readChart(candles, t) {
  const c = candles.filter((k) => k.t + BAR <= t && k.t > t - 48 * HOUR);
  if (c.length < 8) return null;
  const last = c[c.length - 1], p = last.c;
  const since = (h) => c.filter((k) => k.t >= t - h * HOUR);
  const at = (h) => { const past = c.filter((k) => k.t + BAR <= t - h * HOUR); return past.length ? past[past.length - 1].c : undefined; };
  const ret = (h) => { const q = at(h); return q ? p / q - 1 : undefined; };
  const vol = (from, to) => sum(c.filter((k) => k.t >= t - from * HOUR && k.t < t - to * HOUR), (k) => k.v);

  let iHigh = 0, iFloor;
  c.forEach((k, i) => { if (k.h > c[iHigh].h) iHigh = i; });
  const high = c[iHigh].h;
  const low = Math.min(...c.slice(0, iHigh + 1).map((k) => k.l));
  iFloor = iHigh;
  for (let i = iHigh; i < c.length; i++) if (c[i].l < c[iFloor].l) iFloor = i;
  const floor = c[iFloor].l;
  const hoursSeen = Math.max(1, Math.min(24, (t - c[0].t) / HOUR));
  const v1 = vol(1, 0), v4 = vol(4, 0), v24 = vol(24, 0);
  const peakHour = Math.max(...c.map((k) => sum(c.filter((j) => j.t > k.t - HOUR && j.t <= k.t), (j) => j.v)));
  const r4 = since(4), r6 = since(6), r12 = since(12), prev = c.filter((k) => k.t < t - 3 * HOUR && k.t >= t - 15 * HOUR), now3 = since(3);
  const range = (xs) => (xs.length ? (Math.max(...xs.map((k) => k.h)) - Math.min(...xs.map((k) => k.l))) / p : undefined);
  const closes = c.map((k) => k.c);
  const e20 = ema(closes, 20), e50 = ema(closes, 50);
  const moves = r6.map((k, i) => (i ? Math.abs(k.c / r6[i - 1].c - 1) : 0));
  const path = sum(moves, (x) => x);
  const vwap = sum(c, (k) => ((k.h + k.l + k.c) / 3) * k.v) / (sum(c, (k) => k.v) || 1);
  const lowOf = (xs) => (xs.length ? Math.min(...xs.map((k) => k.l)) : undefined);
  const recentLow = lowOf(since(2)), priorLow = lowOf(c.filter((k) => k.t < t - 2 * HOUR && k.t >= t - 8 * HOUR));
  const gains = [], losses = [];
  for (let i = Math.max(1, c.length - 14); i < c.length; i++) { const d = c[i].c / c[i - 1].c - 1; (d > 0 ? gains : losses).push(Math.abs(d)); }
  const g = sum(gains, (x) => x), l = sum(losses, (x) => x);
  const hi4 = Math.max(...r4.map((k) => k.h), p), lo4 = Math.min(...r4.map((k) => k.l), p);
  const priorHigh = prev.length ? Math.max(...prev.map((k) => k.h)) : undefined;
  return {
    price: p, high, low, floor, vwap,
    multiple: high / low,
    fromHigh: p / high - 1,
    fromLow: p / Math.min(...c.map((k) => k.l)) - 1,
    retrace: high > low ? (high - p) / (high - low) : undefined,
    deepest: high > low ? (high - floor) / (high - low) : undefined,
    sinceHighH: (t - c[iHigh].t) / HOUR,
    floorAgeH: (t - c[iFloor].t) / HOUR,
    bounce: p / floor - 1,
    ret1: ret(1), ret4: ret(4), ret12: ret(12), ret24: ret(24),
    vol1: v1, vol24: v24,
    volNow: v24 > 0 ? v1 / (v24 / hoursSeen) : undefined,        // last hour against the usual hour
    vol4: v24 > 0 ? (v4 / 4) / (v24 / hoursSeen) : undefined,
    volPeak: peakHour > 0 ? v1 / peakHour : undefined,
    upVol: v4 > 0 ? sum(r4.filter((k) => k.c >= k.o), (k) => k.v) / v4 : undefined,
    squeeze: prev.length >= 8 && range(prev) > 0 ? range(now3) / range(prev) : undefined, // small = coiling
    swing: r12.length ? sum(r12, (k) => (k.h - k.l) / k.c) / r12.length : undefined,      // typical candle height
    trend: e20 / e50 - 1,
    aboveEma: p / e20 - 1,
    aboveVwap: p / vwap - 1,
    smooth: path > 0 && r6.length > 4 ? Math.abs(p / r6[0].c - 1) / path : undefined, // near 1 = ruler-straight line
    green: r12.length ? r12.filter((k) => k.c >= k.o).length / r12.length : undefined,
    higherLow: recentLow !== undefined && priorLow !== undefined ? recentLow / priorLow - 1 : undefined,
    rsi: g + l > 0 ? g / (g + l) : undefined,
    inRange: hi4 > lo4 ? (p - lo4) / (hi4 - lo4) : undefined,
    breakout: priorHigh ? p / priorHigh - 1 : undefined,
    active: r6.length / 24,
    worst: Math.min(...c.slice(-96).map((k) => k.l / k.o - 1)),   // deepest single candle in a day
    barsSeen: c.length,
    histH: (t - c[0].t) / HOUR,
  };
}

// What happened after `t`. Bought at the first trade after it, sold by a fixed rule:
// +target, -stop, or time up. A stop jumped over by a crash fills at the candle's close.
export function whatNext(candles, t, { hours = 24, target = 0.5, stop = 0.3, cost = 0.04 } = {}) {
  const before = candles.filter((k) => k.t + BAR <= t), after = candles.filter((k) => k.t >= t && k.t < t + hours * HOUR);
  if (!before.length) return null;
  const e = after.length ? after[0].o : before[before.length - 1].c;
  let exit, hit = 0;
  for (const k of after) {
    if (k.l <= e * (1 - stop)) { exit = k.o < e * (1 - stop) ? k.o : k.c < e * (1 - stop) * 0.5 ? k.c : e * (1 - stop); hit = -1; break; }
    if (k.h >= e * (1 + target)) { exit = e * (1 + target); hit = 1; break; }
  }
  const end = after.length ? after[after.length - 1].c : e;
  exit ??= end;
  const at = (h) => { const q = after.filter((k) => k.t < t + h * HOUR); return (q.length ? q[q.length - 1].c : e) / e - 1; };
  return {
    good: hit === 1 ? 1 : 0, stopped: hit === -1 ? 1 : 0, net: exit / e - 1 - cost,
    up: Math.max(0, ...after.map((k) => k.h / e - 1)), down: Math.min(0, ...after.map((k) => k.l / e - 1)),
    f1: at(1), f4: at(4), fEnd: end / e - 1, traded: after.length,
  };
}

const between = (x, lo, hi) => x >= lo && x <= hi;
// Chart setups traders look for, each written down as plain numbers so it can be tested.
export const SETUPS = {
  pullback: (f) => f.multiple >= 2 && between(f.retrace, 0.6, 0.88) && f.deepest <= 0.93 && f.floorAgeH >= 2 && f.higherLow >= 0 && f.volPeak <= 0.35,
  base: (f) => f.squeeze <= 0.45 && Math.abs(f.ret4) < 0.12 && f.active >= 0.7 && f.aboveVwap > -0.15 && f.trend > -0.03,
  trendDip: (f) => f.trend > 0.01 && between(f.aboveEma, -0.08, 0.02) && f.higherLow > -0.02 && f.ret24 > 0,
  breakout: (f) => between(f.breakout, 0, 0.2) && f.volNow >= 1.5 && f.upVol >= 0.55,
  reclaim: (f) => between(f.aboveVwap, 0, 0.12) && f.ret4 > 0 && f.ret24 < 0,
  washout: (f) => f.fromHigh <= -0.6 && between(f.bounce, 0.08, 0.6) && f.volNow >= 1.2 && between(f.floorAgeH, 0.5, 8) && f.upVol >= 0.55,
  chase: (f) => f.ret4 >= 0.3,
  painted: (f) => f.smooth >= 0.6 && f.green >= 0.7 && f.swing <= 0.025,
  falling: (f) => f.floorAgeH <= 0.5 && f.ret4 < -0.1,
};
export const setupsOf = (f) => Object.keys(SETUPS).filter((k) => SETUPS[k](f));
