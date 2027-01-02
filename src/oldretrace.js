// The .786 rule as it was before Jan 2, 2027, kept to compare against.
import { num, toSec } from './util.js';

// `now` decides which candle is still open (its volume is not final). Left out, every
// candle counts as closed, which is what replaying history needs.
export function oldRetrace(candles, cfg, now) {
  const c = candles
    .map((k) => ({ t: toSec(num(k.time)), high: num(k.high), low: num(k.low), close: num(k.close), usd: num(k.volume) ?? num(k.amount) ?? 0 }))
    .filter((k) => k.t && k.high > 0 && k.low > 0 && k.close > 0)
    .sort((a, b) => a.t - b.t);
  if (c.length < 8) return null;

  let iHigh = 0;
  c.forEach((k, i) => { if (k.high > c[iHigh].high) iHigh = i; });
  const high = c[iHigh].high;
  const low = Math.min(...c.slice(0, iHigh + 1).map((k) => k.low)); // swing low before the high
  if (!(high > low)) return null;

  const last = c[c.length - 1];
  const price = last.close;
  const ref = now ?? last.t; // "now" for every age below
  const at = (p) => (high - p) / (high - low);
  const retrace = at(price);
  // The low since the high, and how long it has held: a coin still making new lows has
  // not finished falling.
  let iFloor = iHigh;
  for (let i = iHigh; i < c.length; i++) if (c[i].low < c[iFloor].low) iFloor = i;
  const floor = c[iFloor].low;
  const deepest = at(floor);
  const floorAgeMin = Math.round((ref - c[iFloor].t) / 60);

  // Volume by the clock, not by candle count: GMGN leaves out candles with no trades.
  let bar = Infinity;
  for (let i = 1; i < c.length; i++) bar = Math.min(bar, c[i].t - c[i - 1].t || Infinity);
  const closed = now === undefined ? c : c.filter((k) => k.t + bar <= now);
  const hour = (end) => closed.reduce((a, k) => (k.t > end - 3600 && k.t <= end ? a + k.usd : a), 0);
  const ends = closed.map((k) => k.t);
  const endNow = now === undefined ? last.t : now - bar;
  const peakHour = Math.max(0, ...ends.map(hour));
  const lastHour = hour(endNow);
  const volumeVsPeak = peakHour ? lastHour / peakHour : undefined;
  const prevHour = hour(endNow - 3600);
  const volTrend = prevHour ? lastHour / prevHour : lastHour > 0 ? 9 : undefined;
  // No trade for three candles, or nothing at all in the last hour: the coin has gone
  // quiet, and a price nobody is trading at is not a setup.
  const trading = ref - last.t <= 3 * bar && lastHour > 0;

  const multiple = high / low;
  const minutesSinceHigh = Math.round((ref - c[iHigh].t) / 60);
  // A real run spends time up there. One wick to the high with no closes near it is not
  // a run. Only closes of this run count, not an earlier one before the swing low.
  const half = high - 0.5 * (high - low);
  let iLow = 0;
  for (let i = 0; i <= iHigh; i++) if (c[i].low <= c[iLow].low) iLow = i;
  const sustained = c.slice(iLow).filter((k) => k.close >= half).length >= 3;
  const recent = c.filter((k) => k.t > ref - 3600), before = c.filter((k) => k.t > ref - 7200 && k.t <= ref - 3600);
  const higherLow = recent.length && before.length ? Math.min(...recent.map((k) => k.low)) > Math.min(...before.map((k) => k.low)) : false;

  // In the zone now, without having fallen far through it first (a coin that dropped
  // below where its run began and bounced is a broken chart, not a pullback).
  const inZone = retrace >= cfg.zoneLow && retrace <= cfg.zoneHigh && deepest <= cfg.zoneHigh + 0.06;
  // Dipped into the zone and is now lifting out of it.
  const reclaim = retrace < cfg.zoneLow && retrace >= cfg.zoneLow - 0.12
    && deepest >= cfg.zoneLow && deepest <= cfg.zoneHigh + 0.06;
  const settled = floorAgeMin >= (cfg.minFloorAgeMin ?? 0);
  const ok = (inZone || reclaim)
    && multiple >= cfg.minPumpMultiple
    && sustained
    && trading
    && minutesSinceHigh >= (cfg.minSinceHighMin ?? 60)
    && minutesSinceHigh <= (cfg.maxSinceHighHours ?? 48) * 60
    && settled
    && volumeVsPeak !== undefined && volumeVsPeak <= cfg.maxVolumeVsPeak;

  return {
    price, high, low, retrace, deepest, floor, floorAgeMin, multiple, volumeVsPeak, volTrend, lastHour, minutesSinceHigh,
    sustained, higherLow, reclaim, inZone, trading,
    // Where it sits in your zone: the price now, or for a coin lifting out, its dip.
    zoneAt: reclaim ? Math.min(deepest, cfg.zoneHigh) : retrace,
    levelPrice: high - cfg.level * (high - low),
    ok,
  };
}

