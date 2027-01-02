// A coin's first hundred hours of 15-minute candles. GMGN sends the latest 100 of any range, so
// the range is read backwards, piece by piece.
import { cleanCandles } from './chartread.js';

export async function fetchHistory(api, mint, from, to, urgent = () => false) {
  const all = new Map();
  for (let i = 0; i < 5 && to > from; i++) {
    const rows = cleanCandles(await api.candles(mint, '15m', from, to, urgent())).filter((k) => k.t >= from && k.t <= to);
    for (const k of rows) all.set(k.t, k);
    if (rows.length < 95) break; // fewer than it can send: that was all
    to = rows[0].t - 1;
  }
  return [...all.values()].sort((a, b) => a.t - b.t);
}

// Bought at the first trade after `t`, sold at the target, at the stop, or when time is up, less
// costs. If one candle touches both, the stop counts. A crash through the stop fills where it landed.
export function outcome(c, t, { hours = 24, target = 1, stop = 0.5, cost = 0.04 } = {}) {
  let i = 0, j = c.length;
  while (i < j) { const m = (i + j) >> 1; if (c[m].t < t) i = m + 1; else j = m; }
  if (!i) return null;
  const end = t + hours * 3600, e = i < c.length && c[i].t < end ? c[i].o : c[i - 1].c;
  let exit, hit = 0, up = 0, down = 0, last = e;
  for (; i < c.length && c[i].t < end; i++) {
    const k = c[i];
    up = Math.max(up, k.h / e - 1); down = Math.min(down, k.l / e - 1); last = k.c;
    if (exit !== undefined) continue;
    if (k.l <= e * (1 - stop)) { hit = -1; exit = k.o < e * (1 - stop) ? k.o : k.c < e * (1 - stop) * 0.5 ? k.c : e * (1 - stop); } else if (k.h >= e * (1 + target)) { hit = 1; exit = e * (1 + target); }
  }
  exit ??= last;
  return { good: hit === 1 ? 1 : 0, net: exit / e - 1 - cost, up, down, fEnd: last / e - 1 };
}
