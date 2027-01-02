// The Alpha screen: every coin gets points from a tested scorecard, and the reasons are
// shown in plain words. Pure functions; the model's numbers live in alphamodel.js.
import { MODEL } from './alphamodel.js';
import { readChart, SETUPS } from './chartread.js';
import { usd } from './util.js';

// What DEX Screener says about a coin right now, under the names the backtest used.
export function marketOf(q, row, now) {
  const tx = q.h1.buys + q.h1.sells;
  return {
    age: Number.isFinite(q.openedAt) ? (now - q.openedAt) / 3600 : undefined,
    liq: q.liquidity,
    turnover: q.liquidity > 0 ? q.h24.usd / q.liquidity : undefined,
    vol24usd: q.h24.usd,
    tx,
    buyShare: tx > 0 ? q.h1.buys / tx : undefined,
    ticket: tx > 0 ? q.h24.usd / 24 / tx : undefined,
    ch1: q.h1.change === undefined ? undefined : q.h1.change / 100,
    ch24: q.h24.change === undefined ? undefined : q.h24.change / 100,
    holders: Number(row?.holder_count) || undefined,
    marketCap: q.marketCap,
    smart: Number(row?.smart_degen_count) || 0,
  };
}

const step = (cuts, v) => cuts.filter((c) => v >= c).length;
const pointsOf = (card, f) => Object.fromEntries(card.map(([name, cuts, w]) => [name, Number.isFinite(f[name]) ? w[step(cuts, f[name])] : 0]));

// 0-100: where this coin stands among the coins the card was built on (50 = the middle one).
const place = (x, scale) => {
  if (!scale.length) return 50;
  let i = 0;
  while (i < scale.length && x >= scale[i]) i++;
  const lo = scale[i - 1] ?? scale[0], hi = scale[i] ?? scale[scale.length - 1];
  const part = hi > lo ? Math.min(1, Math.max(0, (x - lo) / (hi - lo))) : 0;
  return Math.round(Math.min(99, Math.max(1, ((i - (i ? 1 : 0) + part) / (scale.length - 1)) * 100)));
};

// Market points (fitted on thousands of coins) plus chart points (fitted on top of them).
// Each side counts for a 50% rise, and against a halving.
export function alphaScore(f, model = MODEL) {
  const by = {};
  for (const part of [model.market, model.chart]) {
    for (const [side, sign] of [['good', 1], ['crash', -model.mix]]) {
      for (const [name, pts] of Object.entries(pointsOf(part[side], f))) by[name] = (by[name] ?? 0) + sign * pts;
    }
  }
  const raw = Object.values(by).reduce((a, v) => a + v, 0);
  const score = place(raw, model.scale);
  return { raw, score, band: [...model.bands].reverse().find((b) => score >= b.from), by };
}

// The rule the score was tested with: sell at the target, at the stop, or when time is up.
export const alphaPlan = (price, model = MODEL) => ({
  entry: price, target: price * (1 + model.target), stop: price * (1 - model.stop), hours: model.hours,
});

const p0 = (x) => `${Math.round(Math.abs(x) * 100)}%`;
const move = (x) => `${x >= 0 ? 'up' : 'down'} ${p0(x)}`;
const hours = (h) => (h >= 48 ? `${Math.round(h / 24)} days` : h >= 1.5 ? `${Math.round(h)} hours` : `${Math.round(h * 60)} minutes`);
// Each number in plain words. The card decides whether it helped or hurt.
const WORDS = {
  age: (f) => `It is ${hours(f.age)} old`,
  liq: (f) => `${usd(f.liq)} in its pool`,
  turnover: (f) => `Trades ${f.turnover.toFixed(f.turnover < 10 ? 1 : 0)}x its pool a day`,
  tx: (f) => `${f.tx} trades in the last hour`,
  buyShare: (f) => `${p0(f.buyShare)} of last hour’s trades are buys`,
  ticket: (f) => `Typical trade is about ${usd(f.ticket)}`,
  holders: (f) => `${f.holders.toLocaleString('en-US')} holders`,
  multiple: (f) => `Ran ${f.multiple.toFixed(1)}x before its high`,
  fromHigh: (f) => `${p0(f.fromHigh)} below its day’s high`,
  fromLow: (f) => `${p0(f.fromLow)} above its day’s low`,
  retrace: (f) => `Has given back ${p0(f.retrace)} of its run`,
  deepest: (f) => `Its dip reached ${p0(f.deepest)} of the run`,
  sinceHighH: (f) => `Its high was ${hours(f.sinceHighH)} ago`,
  floorAgeH: (f) => `Its low has held for ${hours(f.floorAgeH)}`,
  bounce: (f) => `${p0(f.bounce)} off its low`,
  ch1: (f) => `${move(f.ch1)} in the last hour`,
  ch24: (f) => `${move(f.ch24)} over 24 hours`,
  ret1: (f) => `${move(f.ret1)} in the last hour`,
  ret4: (f) => `${move(f.ret4)} over 4 hours`,
  ret12: (f) => `${move(f.ret12)} over 12 hours`,
  ret24: (f) => `${move(f.ret24)} over 24 hours`,
  vol1: (f) => `${usd(f.vol1)} traded in the last hour`,
  vol24: (f) => `${usd(f.vol24)} traded in a day`,
  volNow: (f) => `Volume is ${f.volNow.toFixed(1)}x its usual hour`,
  vol4: (f) => `Volume over 4 hours is ${f.vol4.toFixed(1)}x usual`,
  volPeak: (f) => `Volume is ${p0(f.volPeak)} of its busiest hour`,
  upVol: (f) => `${p0(f.upVol)} of recent volume came on rising candles`,
  squeeze: (f) => `Price range is ${p0(f.squeeze)} of what it was`,
  swing: (f) => `Candles swing about ${(f.swing * 100).toFixed(1)}% each`,
  trend: (f) => (f.trend >= 0 ? 'Short trend is above the longer one' : 'Short trend is below the longer one'),
  aboveEma: (f) => `${p0(f.aboveEma)} ${f.aboveEma >= 0 ? 'above' : 'below'} its short average`,
  aboveVwap: (f) => `${p0(f.aboveVwap)} ${f.aboveVwap >= 0 ? 'above' : 'below'} what the average buyer paid`,
  smooth: (f) => (f.smooth > 0.5 ? 'The chart moves in a suspiciously straight line' : 'The chart moves like a real market'),
  green: (f) => `${p0(f.green)} of recent candles are green`,
  higherLow: (f) => (f.higherLow >= 0 ? 'Making higher lows' : 'Making lower lows'),
  rsi: (f) => `RSI ${Math.round(f.rsi * 100)}`,
  inRange: (f) => `Sits at ${p0(f.inRange)} of its 4-hour range`,
  breakout: (f) => (f.breakout >= 0 ? `${p0(f.breakout)} above its earlier high` : `${p0(f.breakout)} under its earlier high`),
  active: (f) => `Traded in ${p0(f.active)} of recent candles`,
  worst: (f) => `Worst candle of the day was down ${p0(f.worst)}`,
};
// The chart shape, if it has a name. Most popular setups did no better than any other coin in
// the test, so the card says how each one did instead of praising it. First match wins.
export const SETUP_NAMES = {
  painted: 'Suspiciously smooth climb', falling: 'Still falling', breakout: 'Breakout on volume', pullback: 'Pullback holding its low',
  reclaim: 'Back above its average price', trendDip: 'Dip in an uptrend', base: 'Tight sideways base', chase: 'Running hot, up 30%+ in 4 hours',
};

// The strongest points for and against, and the chart setup if one is on.
export function alphaFacts(f, a, model = MODEL) {
  const rows = Object.entries(a.by).filter(([n, v]) => WORDS[n] && Number.isFinite(f[n]) && Math.abs(v) >= 0.08).sort((x, y) => Math.abs(y[1]) - Math.abs(x[1]));
  const say = (list) => [...new Set(list.map(([n]) => WORDS[n](f)))];
  const key = Object.keys(SETUP_NAMES).find((k) => SETUPS[k](f));
  return { pros: say(rows.filter(([, v]) => v > 0)).slice(0, 4), cons: say(rows.filter(([, v]) => v < 0)).slice(0, 3), setup: key ? { key, name: SETUP_NAMES[key], ...model.setups?.[key] } : undefined };
}
