// The three setups. Pure functions: data in, signal (or null) out.
import { num, first, toSec, usd, IGNORED_MINTS } from './util.js';

// ---- 1. Smart wallets bought and are still holding ----

// A smart wallet's position as a coin's holder list reports it, written as trades.
// `snap` marks when it was read.
export function snapshotTrades(mint, symbol, holders, now) {
  const out = [];
  for (const h of holders) {
    const bought = num(h.buy_amount_cur);
    const since = toSec(num(h.start_holding_at));
    if (!h.address || !(bought > 0) || !(since > 0) || [1, 2].includes(num(h.addr_type))) continue;
    const sold = h.end_holding_at ? 1 : num(h.sell_amount_percentage) ?? 0;
    const t = { maker: h.address, base_address: mint, base_token: { symbol }, snap: now };
    out.push({ ...t, side: 'buy', amount_usd: num(h.buy_volume_cur), token_amount: bought, timestamp: since });
    if (sold > 0) out.push({ ...t, side: 'sell', token_amount: bought * sold, timestamp: now });
  }
  return out;
}

export function tradeKey(t) {
  return `${t.transaction_hash || t.tx_hash}:${t.maker}:${t.base_address}:${t.side}`;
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
    list.sort((a, b) => a.timestamp - b.timestamp);
    const wallets = new Map();
    for (const t of list) {
      let w = wallets.get(t.maker);
      if (t.side === 'buy') {
        if (!w) wallets.set(t.maker, (w = { maker: t.maker, firstBuy: toSec(num(t.timestamp)), usd: 0, bought: 0, sold: 0, soldUnknown: false }));
        w.usd += num(t.amount_usd) || 0;
        w.bought += num(t.token_amount) || 0;
      } else if (w) {
        if (num(t.token_amount) === undefined) w.soldUnknown = true;
        else w.sold += num(t.token_amount);
      }
    }
    const holding = [...wallets.values()].filter((w) => {
      funnel.buys += 1;
      if (w.usd < cfg.minBuyUsd) { funnel.tooSmall += 1; return false; }
      if (w.soldUnknown || (w.sold > 0 && (!w.bought || 1 - w.sold / w.bought < cfg.minHoldFraction))) { funnel.sold += 1; return false; }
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
        totalUsd: holding.reduce((a, w) => a + w.usd, 0),
        lastBuy: Math.max(...holding.map((w) => w.firstBuy)),
      });
    }
  }
  return out;
}

// Cross-check the trade feed against the holder/trader lists.
export function confirmHolding(signal, rows, cfg) {
  const byAddr = new Map(rows.map((r) => [r.address, r]));
  return signal.wallets.filter((w) => {
    const sold = num(byAddr.get(w.maker)?.sell_amount_percentage);
    return sold === undefined || 1 - sold >= cfg.minHoldFraction;
  });
}

// ---- 2. Cooled off to the 0.786 retracement ----

export function analyzeRetrace(candles, cfg) {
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

  const price = c[c.length - 1].close;
  const retrace = (high - price) / (high - low);
  const perHour = c.map((_, i) => c.slice(Math.max(0, i - 3), i + 1).reduce((a, k) => a + k.usd, 0));
  const peakHour = Math.max(...perHour);
  const volumeVsPeak = peakHour ? perHour[perHour.length - 1] / peakHour : undefined;
  const multiple = high / low;
  const minutesSinceHigh = Math.round((c[c.length - 1].t - c[iHigh].t) / 60);

  return {
    price, high, low, retrace, multiple, volumeVsPeak, minutesSinceHigh,
    levelPrice: high - cfg.level * (high - low),
    ok: retrace >= cfg.zoneLow && retrace <= cfg.zoneHigh
      && multiple >= cfg.minPumpMultiple
      && minutesSinceHigh >= 60
      && volumeVsPeak !== undefined && volumeVsPeak <= cfg.maxVolumeVsPeak,
  };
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
    smart: num(row.smart_degen_count) || 0,
  };
}

// Returns the list of reasons it does not qualify (empty = qualifies).
export function freshMisses(s, cfg) {
  const miss = [];
  const need = (ok, text) => { if (!ok) miss.push(text); };
  need(s.marketCap >= cfg.minMarketCap && s.marketCap <= cfg.maxMarketCap, `market cap ${usd(s.marketCap)}`);
  need(s.ageMin <= cfg.maxAgeMin, `age ${s.ageMin ?? '?'} min (max ${cfg.maxAgeMin})`);
  need(s.volume1h >= cfg.minVolume1h, `1h volume ${usd(s.volume1h)}`);
  need(s.swaps1h >= cfg.minSwaps1h, `1h trades ${s.swaps1h ?? '?'}`);
  need(s.holders >= cfg.minHolders, `holders ${s.holders ?? '?'}`);
  need(s.buyShare >= cfg.minBuyShare, 'not enough buyers vs sellers');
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
