// The three setups. Pure functions: data in, signal (or null) out.
import { num, first, toSec, usd, IGNORED_MINTS } from './util.js';

// ---- 1. Smart wallets bought and are still holding ----

// A smart wallet's position as a coin's holder list reports it, written as trades.
// `snap` marks when it was read. A position opened before `windowStart` is marked `old`:
// its first buy is outside the window, so the live trades for it are kept as they are
// and only a sale is taken from the snapshot.
export function snapshotTrades(mint, symbol, holders, now, windowStart = 0) {
  const out = [];
  for (const h of holders) {
    const bought = num(h.buy_amount_cur);
    const since = toSec(num(h.start_holding_at));
    if (!h.address || !(bought > 0) || !(since > 0) || [1, 2].includes(num(h.addr_type))) continue;
    const sold = h.end_holding_at ? 1 : num(h.sell_amount_percentage) ?? 0;
    const t = { maker: h.address, base_address: mint, base_token: { symbol }, snap: now };
    if (since < windowStart) t.old = true;
    out.push({ ...t, side: 'buy', amount_usd: num(h.buy_volume_cur), token_amount: bought, timestamp: since });
    if (sold > 0) out.push({ ...t, side: 'sell', token_amount: bought * sold, fraction: sold, timestamp: now, closed: sold >= 0.98 });
  }
  return out;
}

export function tradeKey(t) {
  return `${t.transaction_hash || t.tx_hash}:${t.maker}:${t.base_address}:${t.side}:${t.token_amount ?? ''}`;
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
    const wallets = new Map();
    for (const t of list) {
      let w = wallets.get(t.maker);
      const at = toSec(num(t.timestamp));
      if (t.side === 'buy') {
        // Sold out and bought back in: that is a new position, not a wallet that sold.
        if (!w || w.closed) wallets.set(t.maker, (w = { maker: t.maker, firstBuy: at, lastBuy: at, buys: 0, usd: 0, bought: 0, sold: 0, soldUnknown: false }));
        w.usd += num(t.amount_usd) || 0;
        w.bought += num(t.token_amount) || 0;
        w.buys += 1;
        w.lastBuy = Math.max(w.lastBuy, at);
      } else if (w && !w.closed) {
        if (t.closed) w.closed = true;
        // An older position: the amount sold is out of everything it ever bought, so
        // judge it as a share rather than against the buys inside the window.
        else if (t.old) w.oldSold = num(t.fraction) ?? 1;
        else if (num(t.token_amount) === undefined) w.soldUnknown = true;
        else {
          w.sold += num(t.token_amount);
          if (w.bought > 0 && w.sold >= w.bought * 0.98) w.closed = true;
        }
      } else if (!w && t.snap && (t.closed || !t.old)) {
        // Known only from the holder list, which says this wallet has sold.
        wallets.set(t.maker, { maker: t.maker, firstBuy: at, lastBuy: at, buys: 0, usd: 0, bought: 0, sold: 0, closed: true });
      }
    }
    let exits = 0;
    const holding = [...wallets.values()].filter((w) => {
      funnel.buys += 1;
      if (w.closed || w.soldUnknown || w.oldSold > 1 - cfg.minHoldFraction || (w.sold > 0 && (!w.bought || 1 - w.sold / w.bought < cfg.minHoldFraction))) { funnel.sold += 1; exits += 1; return false; }
      if (w.usd < cfg.minBuyUsd) { funnel.tooSmall += 1; return false; }
      if (now - w.firstBuy < cfg.minHeldMin * 60) { funnel.justBought += 1; return false; }
      return true;
    });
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
  for (const r of rows) byAddr.set(r.address, { ...byAddr.get(r.address), ...r });
  const still = [];
  for (const w of signal.wallets) {
    const row = byAddr.get(w.maker);
    if (!row) { still.push({ ...w, confirmed: false }); continue; }
    // A wallet that sold out and bought back in shows an old sale: the feed knows better.
    const reentered = w.lastBuy > toSec(num(row.end_holding_at) || 0) && row.end_holding_at;
    const sold = num(row.sell_amount_percentage);
    if (row.end_holding_at && !reentered) continue;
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

// `now` decides which candle is still open (its volume is not final). Left out, every
// candle counts as closed, which is what replaying history needs.
export function analyzeRetrace(candles, cfg, now) {
  const c = candles
    .map((k) => ({ t: toSec(num(k.time)), high: num(k.high), low: num(k.low), close: num(k.close), usd: num(k.amount) || 0 }))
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
  const at = (p) => (high - p) / (high - low);
  const retrace = at(price);
  // The low since the high, and how long it has held: a coin still making new lows has
  // not finished falling.
  let iFloor = iHigh;
  for (let i = iHigh; i < c.length; i++) if (c[i].low < c[iFloor].low) iFloor = i;
  const floor = c[iFloor].low;
  const deepest = at(floor);
  const floorAgeMin = Math.round((last.t - c[iFloor].t) / 60);

  // Volume by the clock, not by candle count: GMGN leaves out candles with no trades.
  let bar = Infinity;
  for (let i = 1; i < c.length; i++) bar = Math.min(bar, c[i].t - c[i - 1].t || Infinity);
  const closed = now === undefined ? c : c.filter((k) => k.t + bar <= now);
  const hour = (end) => closed.reduce((a, k) => (k.t > end - 3600 && k.t <= end ? a + k.usd : a), 0);
  const ends = closed.map((k) => k.t);
  const endNow = now === undefined ? last.t : Math.max(ends[ends.length - 1] ?? last.t, now - bar);
  const peakHour = Math.max(0, ...ends.map(hour));
  const lastHour = hour(endNow);
  const volumeVsPeak = peakHour ? lastHour / peakHour : undefined;
  const volTrend = hour(endNow - 3600) ? lastHour / hour(endNow - 3600) : undefined;

  const multiple = high / low;
  const minutesSinceHigh = Math.round((last.t - c[iHigh].t) / 60);
  // A real run spends time up there. One wick to the high with no closes near it is not a run.
  const half = high - 0.5 * (high - low);
  const sustained = c.filter((k) => k.close >= half).length >= 3;
  const recent = c.filter((k) => k.t > last.t - 3600), before = c.filter((k) => k.t > last.t - 7200 && k.t <= last.t - 3600);
  const higherLow = recent.length && before.length ? Math.min(...recent.map((k) => k.low)) > Math.min(...before.map((k) => k.low)) : false;

  const inZone = retrace >= cfg.zoneLow && retrace <= cfg.zoneHigh;
  // Dipped into the zone and is now lifting out of it.
  const reclaim = !inZone && retrace < cfg.zoneLow && retrace >= cfg.zoneLow - 0.12
    && deepest >= cfg.zoneLow && deepest <= cfg.zoneHigh + 0.06;
  const settled = floorAgeMin >= (cfg.minFloorAgeMin ?? 0);
  const ok = (inZone || reclaim)
    && multiple >= cfg.minPumpMultiple
    && sustained
    && minutesSinceHigh >= (cfg.minSinceHighMin ?? 60)
    && minutesSinceHigh <= (cfg.maxSinceHighHours ?? 48) * 60
    && settled
    && volumeVsPeak !== undefined && volumeVsPeak <= cfg.maxVolumeVsPeak;

  return {
    price, high, low, retrace, deepest, floor, floorAgeMin, multiple, volumeVsPeak, volTrend, minutesSinceHigh,
    sustained, higherLow, reclaim, inZone,
    levelPrice: high - cfg.level * (high - low),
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
