// The three setups. Pure functions: data in, signal (or null) out.
import { num, first, toSec, usd, IGNORED_MINTS } from './util.js';

// ---- 1. Smart wallets bought and are still holding ----

// A smart wallet's position as a coin's holder list reports it: one "hold" record per
// wallet, read at `snap`. It carries totals (everything the wallet ever bought, and the
// share of that it has sold). It never replaces the live trades, which carry the timing.
export function snapshotTrades(mint, symbol, holders, now) {
  const out = [];
  for (const h of holders) {
    const bought = num(h.buy_amount_cur);
    const since = toSec(num(h.start_holding_at));
    if (!h.address || !(bought > 0) || !(since > 0) || [1, 2].includes(num(h.addr_type))) continue;
    const ended = toSec(num(h.end_holding_at) || 0);
    const closed = ended > since;
    out.push({
      maker: h.address, base_address: mint, base_token: { symbol }, side: 'hold', snap: now, timestamp: now,
      since, token_amount: bought, amount_usd: num(h.buy_volume_cur),
      fraction: closed ? 1 : Math.min(1, num(h.sell_amount_percentage) ?? 0), closed, endedAt: closed ? ended : undefined,
    });
  }
  return out;
}

export function tradeKey(t) {
  if (t.side === 'hold') return `hold:${t.maker}:${t.base_address}`;
  return `${t.transaction_hash || t.tx_hash}:${t.maker}:${t.base_address}:${t.side}:${t.token_amount ?? ''}`;
}

// One wallet's position in one coin from its live trades (oldest first). Selling out
// and buying back in starts a new position.
function position(maker, trades) {
  let w = null;
  for (const t of trades) {
    const at = toSec(num(t.timestamp));
    if (t.side === 'buy') {
      if (!w || w.closed) w = { maker, firstBuy: at, lastBuy: at, buys: 0, usd: 0, bought: 0, sold: 0, soldUnknown: false, closed: false };
      w.usd += num(t.amount_usd) || 0;
      w.bought += num(t.token_amount) || 0;
      w.buys += 1;
      w.lastBuy = Math.max(w.lastBuy, at);
    } else if (t.side === 'sell' && w && !w.closed) {
      if (num(t.token_amount) === undefined) w.soldUnknown = true;
      else {
        w.sold += num(t.token_amount);
        if (w.bought > 0 && w.sold >= w.bought * 0.98) { w.closed = true; w.closedAt = at; }
      }
    }
  }
  return w;
}

// `funnel`, if given, counts where wallet positions drop out.
export function smartSignals(trades, cfg, now, mine = new Set(), funnel = {}) {
  const since = now - cfg.windowMin * 60;
  const byMint = new Map();
  for (const t of trades) {
    if (IGNORED_MINTS.has(t.base_address) || toSec(num(t.timestamp)) < since) continue;
    if (!byMint.has(t.base_address)) byMint.set(t.base_address, []);
    byMint.get(t.base_address).push(t);
  }

  Object.assign(funnel, { coins: byMint.size, buys: 0, tooSmall: 0, sold: 0, justBought: 0 });
  const out = [];
  for (const [mint, list] of byMint) {
    list.sort((a, b) => toSec(num(a.timestamp)) - toSec(num(b.timestamp)));
    const byMaker = new Map();
    for (const t of list) {
      if (!byMaker.has(t.maker)) byMaker.set(t.maker, { live: [], hold: null });
      const m = byMaker.get(t.maker);
      if (t.side === 'hold') m.hold = t; else m.live.push(t);
    }
    let exits = 0;
    const holding = [];
    const out1 = (w, why) => { if (why === 'sold') exits += 1; funnel[why] += 1; };
    for (const [maker, { live, hold }] of byMaker) {
      let w, left = false;
      if (!hold) {
        w = position(maker, live);
        if (!w) continue; // sells only: never a buyer inside the window
        left = w.closed || w.soldUnknown || (w.sold > 0 && 1 - w.sold / w.bought < cfg.minHoldFraction);
      } else if (hold.closed) {
        // The holder list says it sold out. Anything it bought after that read is a new position.
        w = position(maker, live.filter((t) => toSec(num(t.timestamp)) > hold.snap));
        if (!w) { if (hold.endedAt >= since && (num(hold.amount_usd) ?? 0) >= cfg.minBuyUsd) { funnel.buys += 1; out1(null, 'sold'); } continue; }
        left = w.closed || w.soldUnknown || (w.sold > 0 && 1 - w.sold / w.bought < cfg.minHoldFraction);
      } else {
        // Totals from the holder list, timing from the live trades, plus what happened since it was read.
        const old = hold.since < since; // began before the window: only its buys inside the window count
        const buys = live.filter((t) => t.side === 'buy');
        const after = live.filter((t) => toSec(num(t.timestamp)) > hold.snap);
        const tokens = (rows, side) => rows.filter((t) => t.side === side).reduce((a, t) => a + (num(t.token_amount) || 0), 0);
        const usdOf = (rows) => rows.filter((t) => t.side === 'buy').reduce((a, t) => a + (num(t.amount_usd) || 0), 0);
        if (old && !buys.length) continue; // an old holder that did nothing in the window is not a "just bought"
        const times = buys.map((t) => toSec(num(t.timestamp)));
        const lifetime = num(hold.token_amount) + tokens(after, 'buy');
        const soldShare = lifetime > 0 ? (hold.fraction * num(hold.token_amount) + tokens(after, 'sell')) / lifetime : 1;
        w = {
          maker,
          firstBuy: old ? Math.min(...times) : Math.min(hold.since, ...times),
          lastBuy: old ? Math.max(...times) : Math.max(hold.since, ...times),
          buys: Math.max(1, buys.length),
          usd: old ? usdOf(live) : Math.max(num(hold.amount_usd) ?? 0, usdOf(live.filter((t) => toSec(num(t.timestamp)) <= hold.snap))) + usdOf(after),
          bought: lifetime, sold: soldShare * lifetime,
        };
        left = soldShare > 1 - cfg.minHoldFraction || after.some((t) => t.side === 'sell' && num(t.token_amount) === undefined);
      }
      funnel.buys += 1;
      if (w.usd < cfg.minBuyUsd) { funnel.tooSmall += 1; continue; } // too small to matter, staying or leaving
      if (left) { out1(w, 'sold'); continue; }
      if (now - w.firstBuy < cfg.minHeldMin * 60) { funnel.justBought += 1; continue; }
      holding.push(w);
    }
    // One of your own wallets plus one other counts even if minWallets is higher.
    const yours = holding.filter((w) => mine.has(w.maker)).length;
    if (holding.length >= cfg.minWallets || (yours && holding.length >= 2)) {
      out.push({
        mint,
        symbol: list.find((t) => t.base_token?.symbol)?.base_token.symbol,
        wallets: holding,
        yours,
        exits,
        totalUsd: holding.reduce((a, w) => a + w.usd, 0),
        lastBuy: Math.max(...holding.map((w) => w.lastBuy)),
      });
    }
  }
  return out;
}

// Cross-check the trade feed against the holder and trader lists. A wallet those lists
// do not show is kept (the feed is all there is to go on) but not counted as confirmed.
export function confirmHolding(signal, rows, cfg) {
  const byAddr = new Map();
  for (const r of rows) {
    const known = Object.fromEntries(Object.entries(r).filter(([, v]) => v !== undefined && v !== null));
    byAddr.set(r.address, { ...byAddr.get(r.address), ...known });
  }
  const still = [];
  for (const w of signal.wallets) {
    const row = byAddr.get(w.maker);
    if (!row) { still.push({ ...w, confirmed: false }); continue; }
    // A wallet that sold out and bought back in shows an old sale: the feed knows better.
    const ended = toSec(num(row.end_holding_at) || 0);
    const reentered = ended > 0 && w.firstBuy > ended;
    const sold = num(row.sell_amount_percentage);
    if (ended > 0 && !reentered) continue;
    if (!reentered && sold !== undefined && 1 - sold < cfg.minHoldFraction) continue;
    still.push({ ...w, confirmed: true });
  }
  return still;
}

// How strongly smart money is behind a coin, 0-60: how many wallets, how much money,
// how recently, less one step for every smart wallet that already left.
export function smartStrength(s, still, now) {
  const n = still.length;
  const usdTotal = still.reduce((a, w) => a + w.usd, 0);
  const wallets = n >= 3 ? 32 : n === 2 ? 22 : 10;
  const size = Math.max(0, Math.min(12, 4 * Math.log10(Math.max(usdTotal, 1) / 100)));
  const recent = 10 * 0.5 ** (Math.max(0, now - s.lastBuy) / (6 * 3600));
  const adds = still.some((w) => w.buys > 1) ? 4 : 0;
  return Math.max(0, Math.min(60, wallets + size + recent + adds + (s.yours ? 8 : 0) - Math.min(12, 3 * (s.exits || 0))));
}

// ---- 2. Cooled off to the 0.786 retracement ----

// GMGN sends at most 100 candles a request: 25 hours of 15-minute ones. Hourly candles fill in
// the days before that, so a high from two days ago is still seen.
export function joinCandles(hourly, recent) {
  const start = Math.min(...recent.map((k) => toSec(num(k.time))).filter(Boolean));
  // The hourly candle that overlaps the first recent ones is left out rather than counted twice.
  return [...hourly.filter((k) => toSec(num(k.time)) + 3600 <= start), ...recent];
}

// Where the run into the high began: the lowest price since the coin last stood at 2.5 times
// that price. An earlier run, or the launch itself, is not counted as part of this one.
const TURN = 2.5;
export function legStart(c, iHigh) {
  let at = iHigh;
  for (let i = iHigh; i >= 0; i--) {
    if (c[i].low < c[at].low) at = i;
    else if (i < at && c[i].high >= c[at].low * TURN) break;
  }
  return at;
}

// `now` decides which candle is still open (its volume is not final). Left out, every
// candle counts as closed, which is what replaying history needs.
export function analyzeRetrace(candles, cfg, now) {
  const c = candles
    .map((k) => ({ t: toSec(num(k.time)), high: num(k.high), low: num(k.low), close: num(k.close), usd: num(k.volume) ?? num(k.amount) ?? 0 }))
    .filter((k) => k.t && k.high > 0 && k.low > 0 && k.close > 0)
    .sort((a, b) => a.t - b.t);
  if (c.length < 8) return null;

  let iHigh = 0;
  c.forEach((k, i) => { if (k.high > c[iHigh].high) iHigh = i; });
  const high = c[iHigh].high;
  const iLow = legStart(c, iHigh);
  const low = c[iLow].low; // where this run began
  if (!(high > low)) return null;

  const last = c[c.length - 1];
  const price = last.close;
  const ref = now ?? last.t; // "now" for every age below
  // The low since the high, and how long it has held: a coin still making new lows has
  // not finished falling.
  // The high's own candle does not count: its low is usually from before the high.
  let iFloor = Math.min(iHigh + 1, c.length - 1);
  for (let i = iFloor; i < c.length; i++) if (c[i].low < c[iFloor].low) iFloor = i;
  const floor = c[iFloor].low;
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
  const sustained = c.slice(iLow).filter((k) => k.close >= half).length >= (bar < 3600 && c[iHigh].t < last.t - 25 * 3600 ? 1 : 3);
  const recent = c.filter((k) => k.t > ref - 3600), before = c.filter((k) => k.t > ref - 7200 && k.t <= ref - 3600);
  const higherLow = recent.length && before.length ? Math.min(...recent.map((k) => k.low)) > Math.min(...before.map((k) => k.low)) : false;

  // The same pullback has two fib numbers: one on a normal chart, one on a log chart. Traders
  // use both, so a coin counts if either is in your zone.
  const scales = {
    straight: { at: (p) => (high - p) / (high - low), price: (x) => high - x * (high - low) },
    log: { at: (p) => Math.log(high / p) / Math.log(high / low), price: (x) => high * (low / high) ** x },
  };
  const read = ([scale, s]) => {
    const retrace = s.at(price), deepest = s.at(floor);
    // In the zone now, without having fallen far through it first (a coin that dropped
    // below where its run began and bounced is a broken chart, not a pullback).
    const inZone = retrace >= cfg.zoneLow && retrace <= cfg.zoneHigh && deepest <= cfg.zoneHigh + 0.06;
    // Dipped into the zone and is now lifting out of it.
    const reclaim = retrace < cfg.zoneLow && retrace >= cfg.zoneLow - 0.12
      && deepest >= cfg.zoneLow && deepest <= cfg.zoneHigh + 0.06;
    return { scale, retrace, deepest, inZone, reclaim, levelPrice: s.price(cfg.level) };
  };
  const reads = Object.entries(scales).map(read);
  const off = (r) => Math.abs((r.reclaim ? r.deepest : r.retrace) - cfg.level);
  const hit = reads.filter((r) => r.inZone || r.reclaim).sort((a, b) => off(a) - off(b))[0];
  const { scale, retrace, deepest, inZone, reclaim, levelPrice } = hit ?? reads[0];

  const settled = floorAgeMin >= (cfg.minFloorAgeMin ?? 0);
  const ok = Boolean(hit)
    && multiple >= cfg.minPumpMultiple
    && sustained
    && trading
    && minutesSinceHigh >= (cfg.minSinceHighMin ?? 60)
    && minutesSinceHigh <= (cfg.maxSinceHighHours ?? 48) * 60
    && settled
    && volumeVsPeak !== undefined && volumeVsPeak <= cfg.maxVolumeVsPeak;

  return {
    price, high, low, retrace, deepest, floor, floorAgeMin, multiple, volumeVsPeak, volTrend, lastHour, minutesSinceHigh,
    sustained, higherLow, reclaim, inZone, trading, scale,
    // Where it sits in your zone: the price now, or for a coin lifting out, its dip.
    zoneAt: reclaim ? Math.min(deepest, cfg.zoneHigh) : retrace,
    levelPrice,
    ok,
  };
}

// 0-60 for a .786 setup: close to the level, has stopped falling, buyers coming back,
// a real run behind it, and not a bounce far below the coin's true high.
export function retraceStrength(r, cfg, { smart = 0, highVolume = false, lowerHigh = false } = {}) {
  const depth = r.reclaim ? r.deepest : r.retrace;
  return Math.max(0, Math.min(60,
    Math.max(0, 20 - Math.abs(depth - cfg.level) * 200)
    + (r.floorAgeMin >= 90 ? 8 : r.floorAgeMin >= 30 ? 4 : 0)
    + (r.higherLow ? 6 : 0)
    + (r.reclaim ? 4 : 0)
    + (r.volTrend >= 1 ? 6 : 0)
    + Math.min(9, smart * 3)
    + (highVolume ? 6 : 0)
    + (r.multiple >= 3 ? 5 : 0)
    - (lowerHigh ? 12 : 0)));
}

export function retraceCandidate(row, cfg) {
  const mc = num(row.market_cap);
  return num(row.volume) >= cfg.minVolume24h && mc >= cfg.minMarketCap && mc <= cfg.maxMarketCap;
}

// ---- 3. Brand new, under 100k, with real traction ----

export function freshStats(row, now) {
  // The row comes from a one-hour ranking, so volume, swaps, buys and sells are that hour's.
  const buys = num(row.buys);
  const sells = num(row.sells);
  const created = first(num(row.creation_timestamp), num(row.created_timestamp));
  return {
    marketCap: num(row.market_cap),
    ageMin: created ? Math.round((now - toSec(created)) / 60) : undefined,
    volume1h: num(row.volume),
    swaps1h: num(row.swaps),
    holders: num(row.holder_count),
    buyShare: buys + sells > 0 ? buys / (buys + sells) : undefined,
    sells,
    smart: num(row.smart_degen_count) || 0,
  };
}

// Returns the list of reasons it does not qualify (empty = qualifies).
export function freshMisses(s, cfg) {
  const miss = [];
  const need = (ok, text) => { if (!ok) miss.push(text); };
  need(s.marketCap >= cfg.minMarketCap && s.marketCap <= cfg.maxMarketCap, `market cap ${usd(s.marketCap)} (${usd(cfg.minMarketCap)} to ${usd(cfg.maxMarketCap)})`);
  need(s.ageMin <= cfg.maxAgeMin, `age ${s.ageMin ?? '?'} min (max ${cfg.maxAgeMin})`);
  need(s.volume1h >= cfg.minVolume1h, `1h volume ${usd(s.volume1h)} (min ${usd(cfg.minVolume1h)})`);
  need(s.swaps1h >= cfg.minSwaps1h, `1h trades ${s.swaps1h ?? '?'} (min ${cfg.minSwaps1h})`);
  need(s.holders >= cfg.minHolders, `holders ${s.holders ?? '?'} (min ${cfg.minHolders})`);
  need(s.buyShare >= cfg.minBuyShare, `not enough buyers: ${s.buyShare === undefined ? '?' : Math.round(s.buyShare * 100)}% of trades are buys (min ${Math.round(cfg.minBuyShare * 100)}%)`);
  need(!(s.buyShare > (cfg.maxBuyShare ?? 1)), 'almost no sellers (could be unsellable)');
  return miss;
}

// ---- Ranking ----

// 0-100: up to 60 for how strong the setup is, up to 40 for how clean the coin is.
export function score(strength, metrics, limits) {
  const pairs = [
    [metrics.topHolder, limits.maxSingleHolder],
    [metrics.bundlerHold, limits.maxBundlerHold],
    [metrics.cluster, limits.maxClusterHold],
    [metrics.blockZero, limits.maxBlockZeroTotal],
    [metrics.freshRate, limits.maxFreshRate],
  ];
  const clean = pairs.reduce((a, [v, max]) => a + (v === undefined ? 0 : Math.max(0, 1 - v / max)), 0) / pairs.length;
  return Math.round(Math.min(60, Math.max(0, strength)) + clean * 40);
}
