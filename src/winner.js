// The winner score: which coins rise 50% before they fall 30%, within 12 hours of a look.
// Learned from past coins by many small yes/no questions about the chart (src/trees.js), and
// tested on coins it had never seen. The live screens and the backtest read the chart here, the
// same way, so what was tested is what runs. Pure functions.
import { BAR, readChart } from './chartread.js';

const HOUR = 3600;
export const RULE = { hours: 12, target: 0.5, stop: 0.3 };

// The last 25 hours in 15-minute candles (GMGN sends 100 at most), hourly candles before that.
export function joined(recent, hourly, t) {
  const c = recent.filter((k) => k.t + BAR <= t && k.t > t - 25 * HOUR);
  const from = c.length ? c[0].t : t;
  return [c, [...hourly.filter((k) => k.t + HOUR <= from && k.t > t - 100 * HOUR), ...c]];
}

// The pullback from the highest price in 100 hours, on a normal and on a log chart.
export function legFacts(k, t) {
  if (k.length < 8) return {};
  let iH = 0; k.forEach((x, i) => { if (x.h > k[iH].h) iH = i; });
  let iL = iH; // the run began at the last low before the coin stood 2.5 times higher
  for (let i = iH; i >= 0; i--) { if (k[i].l < k[iL].l) iL = i; else if (i < iL && k[i].h >= k[iL].l * 2.5) break; }
  let iF = Math.min(iH + 1, k.length - 1); for (let i = iF; i < k.length; i++) if (k[i].l < k[iF].l) iF = i;
  const high = k[iH].h, low = k[iL].l, floor = k[iF].l, price = k[k.length - 1].c;
  if (!(high > low)) return {};
  const lin = (p) => (high - p) / (high - low), log = (p) => Math.log(high / p) / Math.log(high / low);
  return { lin: lin(price), log: log(price), linDeep: lin(floor), logDeep: log(floor), leg: high / low, highH: (t - k[iH].t) / HOUR, legFloorH: (t - k[iF].t) / HOUR, off: price / floor - 1, allLow: price / Math.min(...k.map((x) => x.l)) - 1 };
}

const LEFT_OUT = ['price', 'high', 'low', 'floor', 'vwap', 'histH'];
// `t` is a moment every candle used had closed by. `opened` is when the coin began trading.
export function winnerFacts(recent, hourly, t, opened) {
  const [c, all] = joined(recent, hourly, t), f = readChart(c, t);
  if (!f) return null;
  const out = { ...f, ...legFacts(all, t), ageH: (t - opened) / HOUR, mc: f.price * 1e9 };
  for (const k of LEFT_OUT) delete out[k];
  return out;
}

// Left when a number is missing or below the cut; "only missing" questions send every known number right.
export function guess(model, r) {
  let sum = model.base;
  for (const t of model.trees) {
    let k = 0;
    while (t[k].length > 1) { const [n, cut, onlyMissing] = t[k], v = r[n]; k = !Number.isFinite(v) ? 2 * k + 1 : onlyMissing ? 2 * k + 2 : v < cut ? 2 * k + 1 : 2 * k + 2; }
    sum += t[k][0];
  }
  return sum;
}
