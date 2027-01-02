// The winner score: which coins rise 50% before they fall 30%, within 12 hours of a look.
// Learned from past coins by many small yes/no questions about the chart (src/trees.js), and
// tested on coins it had never seen. The live screens and the backtest read the chart here, the
// same way, so what was tested is what runs.
import { readFileSync } from 'node:fs';
import { BAR, readChart } from './chartread.js';
import { usd } from './util.js';

const HOUR = 3600;
// The exit rule the score was learned and tested with. Every screen's picks are judged by it.
export const RULE = { hours: 12, target: 0.5, stop: 0.3, cost: 0.04 };
export const planFor = (price) => ({ entry: price, target: price * (1 + RULE.target), stop: price * (1 - RULE.stop), hours: RULE.hours });
// Tested on coins 3 hours to 3 days old with some trading going on, so nothing else gets a score.
export const AGES = { min: 3, max: 76 };
export const PICK = 90; // the best tenth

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

const p0 = (x) => `${Math.round(Math.abs(x) * 100)}%`;
const times = (x) => `${x >= 10 ? Math.round(x) : x.toFixed(1)}x`;
const hrs = (h) => (h >= 48 ? `${Math.round(h / 24)} days` : h >= 1.5 ? `${Math.round(h)} hours` : `${Math.max(1, Math.round(h * 60))} minutes`);
const upDown = (x) => `${x >= 0 ? 'Up' : 'Down'} ${p0(x)}`;
// The numbers a person can picture. Each says what it is; the score decides if it helps or hurts.
const WORDS = {
  ageH: (v) => `It is ${hrs(v)} old`,
  mc: (v) => `${usd(v)} market cap`,
  multiple: (v) => `Ran ${times(v)} into its day’s high`,
  leg: (v) => `Ran ${times(v)} into its high`,
  fromHigh: (v) => `${p0(v)} below its day’s high`,
  fromLow: (v) => `${v >= 2 ? `${times(1 + v)} its day’s low` : `${p0(v)} above its day’s low`}`,
  allLow: (v) => `${v >= 2 ? `${times(1 + v)} its lowest price` : `${p0(v)} above its lowest price`}`,
  log: (v) => `Has given back ${v.toFixed(2)} of its run on a log chart`,
  logDeep: (v) => `Its dip reached ${v.toFixed(2)} of the run on a log chart`,
  lin: (v) => `Has given back ${p0(v)} of its run`,
  linDeep: (v) => `Its dip reached ${p0(v)} of the run`,
  highH: (v) => `Its high was ${hrs(v)} ago`,
  legFloorH: (v) => `Its low has held for ${hrs(v)}`,
  off: (v) => `${p0(v)} off its low`,
  ret1: (v) => `${upDown(v)} in the last hour`,
  ret4: (v) => `${upDown(v)} over 4 hours`,
  ret12: (v) => `${upDown(v)} over 12 hours`,
  ret24: (v) => `${upDown(v)} over 24 hours`,
  vol1: (v) => `${usd(v)} traded in the last hour`,
  vol24: (v) => `${usd(v)} traded in a day`,
  volNow: (v) => `Volume is ${v.toFixed(1)}x its usual hour`,
  volPeak: (v) => `Volume is ${p0(v)} of its busiest hour`,
  green: (v) => `${p0(v)} of recent candles are green`,
  swing: (v) => `Candles swing about ${(v * 100).toFixed(1)}% each`,
  worst: (v) => `Worst candle of the day was down ${p0(v)}`,
  higherLow: (v) => (v >= 0 ? 'Making higher lows' : 'Making lower lows'),
  breakout: (v) => `${p0(v)} ${v >= 0 ? 'above' : 'under'} its earlier high`,
  squeeze: (v) => `Price range is ${p0(v)} of what it was`,
  aboveVwap: (v) => `${p0(v)} ${v >= 0 ? 'above' : 'below'} what the average buyer paid`,
  trend: (v) => (v >= 0 ? 'Short trend is above the longer one' : 'Short trend is below the longer one'),
  leadAll: (v) => (v >= 0 ? 'Its buyers’ past coins did better than usual after they bought' : 'Its buyers’ past coins did worse than usual after they bought'),
  lead4: (v) => (v >= 0 ? 'Recent buyers have a good record' : 'Recent buyers have a poor record'),
  provHold: (v) => (v ? `${v} wallet${v === 1 ? '' : 's'} worth following still in` : 'No wallet worth following is in'),
};
const SAME = [['multiple', 'leg'], ['fromLow', 'allLow'], ['log', 'lin'], ['logDeep', 'linDeep'], ['leadAll', 'lead4']]; // say one of each pair

// The learned score, read from the file the backtest wrote. Without the file Sieve runs without it.
export class Winner {
  constructor(file) {
    try { Object.assign(this, JSON.parse(readFileSync(file, 'utf8'))); } catch (e) { if (e.code !== 'ENOENT') console.error(`[winner] cannot read the score: ${e.message}`); }
    this.ready = Boolean(this.model?.trees?.length && this.scale?.length > 10);
  }

  // 0-100: the share of the past hours it learned from that scored lower. 90 and up is the best tenth.
  place(raw) {
    let i = 0; while (i < this.scale.length && raw >= this.scale[i]) i++;
    return Math.min(99, Math.max(1, i - 1));
  }

  score(f) {
    const raw = guess(this.model, f), place = this.place(raw);
    return { raw, place, pick: place >= PICK };
  }

  // What moved the score: each number is swapped for its middle value, and the difference is its part.
  reasons(f, raw) {
    const parts = Object.keys(WORDS).filter((n) => Number.isFinite(f[n]) && Number.isFinite(this.mid?.[n]))
      .map((n) => [n, raw - guess(this.model, { ...f, [n]: this.mid[n] })]).filter(([, d]) => Math.abs(d) > 0.002).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]));
    const used = new Set(), say = (list, most) => list.filter(([n]) => { if (used.has(n)) return false; for (const s of SAME) if (s.includes(n)) s.forEach((x) => used.add(x)); return true; }).slice(0, most).map(([n]) => WORDS[n](f[n]));
    return { pros: say(parts.filter(([, d]) => d > 0), 4), cons: say(parts.filter(([, d]) => d < 0), 3) };
  }
}
