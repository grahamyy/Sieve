import { assess, obviousReject } from './safety.js';
import {
  smartSignals, confirmHolding, tradeKey, analyzeRetrace, retraceCandidate, freshStats, freshMisses, score,
} from './lanes.js';
import { num, first, nowSec, sleep, pct, usd, isMint, toSec } from './util.js';

// The time frames the on-screen chart offers, in seconds per candle.
export const CHART_FRAMES = { '5m': 300, '15m': 900, '1h': 3600, '4h': 14400 };
const CHART_CANDLES = 96;

// Keep only what is re-read from the cache, so memory (and hosting cost) stays low.
const slim = (rows) => rows.map(({ address, sell_amount_percentage, tags, end_holding_at }) =>
  ({ address, sell_amount_percentage, tags, end_holding_at }));
// How soon after a scan the refresh button will run another (protects the API budget).
export const REFRESH_GAP = { smart: 10, fresh: 10, retrace: 60, outcomes: 30 };
const priceOf = (info) => num(info?.price?.price);
const supplyOf = (info) => first(num(info?.circulating_supply), num(info?.total_supply));
const marketCapOf = (info) => {
  const price = priceOf(info);
  const supply = supplyOf(info);
  return price !== undefined && supply !== undefined ? price * supply : undefined;
};

export class Scanner {
  constructor({ api, store, config, notify = async () => {} }) {
    Object.assign(this, { api, store, config, notify });
    this.trades = new Map();
    this.cache = new Map();
    this.listings = new Map(); // latest listing row per coin (only source of rug_ratio)
    this.quietChecked = new Map();
    this.status = {};
    this.verdicts = { pass: 0, reject: 0, unverified: 0 };
    this.running = false;
    this.inflight = {};
    this.refreshing = {};
    this.ranAt = {};
    this.charts = new Map();
    this.sweeps = {
      smart: this.sweepSmart, fresh: this.sweepFresh, retrace: this.sweepRetrace,
      wallets: this.sweepWallets, outcomes: this.sweepOutcomes,
    };
  }

  // Full safety check, cached so the free request budget goes further.
  async inspect(mint, listing = {}, { fresh = false } = {}) {
    const hit = this.cache.get(mint);
    const ttl = hit?.safety.verdict === 'reject' ? 1800 : 240;
    if (!fresh && hit && nowSec() - hit.at < ttl) return hit;

    const row = { ...this.listings.get(mint), ...listing };
    const info = await this.api.info(mint);
    const security = await this.api.security(mint);
    const holders = await this.api.holders(mint);
    const traders = await this.api.traders(mint);
    const safety = assess({ mint, info, security, listing: row, holders, traders }, this.config.safety);
    const result = { at: nowSec(), mint, info, holders: slim(holders), traders: slim(traders), safety };
    this.cache.set(mint, result);
    this.verdicts[safety.verdict] = (this.verdicts[safety.verdict] || 0) + 1;
    if (this.cache.size > 300) this.cache.delete(this.cache.keys().next().value);
    if (safety.verdict === 'reject') this.store.flagRug(mint, safety.fails);
    return result;
  }

  async emit(lane, got, { strength, why, symbol, price, facts = {}, extra = {} }) {
    const { info, safety, mint } = got;
    if (safety.verdict !== 'pass') return;
    const sig = {
      lane, mint,
      symbol: String(info.symbol || symbol || mint.slice(0, 4)).slice(0, 24),
      price: price ?? priceOf(info),
      marketCap: marketCapOf(info),
      supply: supplyOf(info),
      score: score(strength, safety.metrics, this.config.safety),
      why,
      warnings: safety.warnings,
      facts: { ...safety.metrics, marketCap: marketCapOf(info), ...facts },
      ...extra,
    };
    if (this.store.addSignal(sig, nowSec())) await this.notify(sig);
  }

  remember(rows) {
    for (const r of rows) this.listings.set(r.address, r);
    while (this.listings.size > 2000) this.listings.delete(this.listings.keys().next().value);
    return rows;
  }

  // One coin with bad data must not stop the rest of the sweep.
  async forEachCoin(items, fn) {
    let failures = 0;
    for (const item of items) {
      try { await fn(item); } catch (e) {
        if (/Rate limited|refused/.test(e.message) || ++failures === items.length) throw e;
        console.error(`skipped one: ${e.message}`);
      }
    }
  }

  addTrades(list) {
    for (const t of list) if (isMint(t.base_address)) this.trades.set(tradeKey(t), t);
    const cutoff = nowSec() - this.config.smart.windowMin * 120;
    for (const [k, t] of this.trades) if (toSec(num(t.timestamp)) < cutoff) this.trades.delete(k);
  }

  async sweepSmart() {
    const cfg = this.config.smart;
    this.addTrades(await this.api.smartTrades());
    const mine = new Set(this.store.data.wallets.map((w) => w.address));
    const signals = smartSignals([...this.trades.values()], cfg, nowSec(), mine);
    await this.forEachCoin(signals, async (s) => {
      const got = await this.inspect(s.mint);
      const mc = marketCapOf(got.info);
      if (mc > cfg.maxMarketCap) return;
      const still = confirmHolding(s, [...got.holders, ...got.traders], cfg);
      if (still.length < 2 || (still.length < cfg.minWallets && !s.yours)) return;
      const minutes = Math.round((nowSec() - s.lastBuy) / 60);
      await this.emit('smart', got, {
        symbol: s.symbol,
        facts: { wallets: still.length, yours: s.yours, smallestBuy: Math.min(...still.map((w) => w.usd)) },
        strength: 20 + still.length * 8 + s.yours * 10,
        why: [
          `${still.length} smart wallets bought and are still holding${s.yours ? ` (${s.yours} from your list)` : ''}`,
          `${usd(s.totalUsd)} bought, newest entry ${minutes} min ago`,
        ],
      });
    });
    return { trades: this.trades.size, candidates: signals.length };
  }

  async sweepWallets() {
    await this.forEachCoin(this.store.data.wallets, async (w) => {
      const rows = await this.api.walletActivity(w.address);
      this.addTrades(rows.map((a) => ({
        transaction_hash: a.tx_hash,
        maker: w.address,
        side: a.event_type ?? a.type,
        base_address: a.token?.address,
        base_token: { symbol: a.token?.symbol },
        amount_usd: a.cost_usd,
        token_amount: a.token_amount,
        timestamp: a.timestamp,
      })).filter((t) => t.side === 'buy' || t.side === 'sell'));
    });
  }

  async retraceFor(mint) {
    const cfg = this.config.retrace;
    const now = nowSec();
    return analyzeRetrace(await this.api.candles(mint, cfg.resolution, now - cfg.lookbackHours * 3600, now), cfg);
  }

  // GMGN returns at most 100 coins per request. Asking only for the top 100 by
  // volume would never reach quiet coins, so each volume band is asked separately.
  async retraceRows() {
    const cfg = this.config.retrace;
    const low = cfg.minVolume24h;
    const high = Math.max(cfg.highVolume24h, low);
    const split = Math.min(Math.max(cfg.volumeSplit, low), high);
    const bands = [[high], [split, high], [low, split]].filter(([min, max]) => max === undefined || max > min);
    const rows = new Map();
    for (const [min, max] of bands) {
      const range = { min_volume: min, min_marketcap: cfg.minMarketCap, max_marketcap: cfg.maxMarketCap };
      if (max) range.max_volume = max;
      for (const r of this.remember(await this.api.topVolume(range))) rows.set(r.address, r);
    }
    return [...rows.values()]; // high volume first
  }

  async sweepRetrace() {
    const cfg = this.config.retrace;
    const due = (r) => num(r.volume) >= cfg.highVolume24h
      || nowSec() - (this.quietChecked.get(r.address) ?? 0) >= cfg.quietRecheckMin * 60;
    const all = await this.retraceRows();
    let inZone = 0;
    const rows = all
      .filter((r) => isMint(r.address) && retraceCandidate(r, cfg) && due(r) && !obviousReject(r, this.config.safety));
    await this.forEachCoin(rows, async (row) => {
      const r = await this.retraceFor(row.address);
      const highVolume = num(row.volume) >= cfg.highVolume24h;
      if (!highVolume) this.quietChecked.set(row.address, nowSec());
      if (!r?.ok) return;
      inZone++;
      const got = await this.inspect(row.address, row);
      await this.emit('retrace', got, {
        symbol: row.symbol,
        price: r.price,
        extra: { volume24h: num(row.volume), highVolume, levels: { high: r.high, low: r.low, fib: r.levelPrice } },
        facts: { retrace: r.retrace, multiple: r.multiple, volumeVsPeak: r.volumeVsPeak, volume24h: num(row.volume) },
        strength: 60 - Math.abs(r.retrace - cfg.level) * 300 - r.volumeVsPeak * 40,
        why: [
          `Retraced ${r.retrace.toFixed(3)} from the high (target ${cfg.level})`,
          `Ran ${r.multiple.toFixed(1)}x, peaked ${r.minutesSinceHigh} min ago`,
          `Volume cooled to ${pct(r.volumeVsPeak)} of its busiest hour; ${usd(num(row.volume))} in 24h`,
        ],
      });
    });
    return { listed: all.length, charted: rows.length, inZone };
  }

  async sweepFresh() {
    const cfg = this.config.fresh;
    const rows = await this.api.newCoins({ max_marketcap: cfg.maxMarketCap, min_marketcap: cfg.minMarketCap, min_holder_count: cfg.minHolders });
    let inspected = 0;
    await this.forEachCoin(this.remember(rows), async (row) => {
      if (!isMint(row.address)) return;
      const s = freshStats(row, nowSec());
      if (freshMisses(s, cfg).length || obviousReject(row, this.config.safety)) return;
      inspected++;
      const got = await this.inspect(row.address, row);
      await this.emit('fresh', got, {
        symbol: row.symbol,
        facts: { ageMin: s.ageMin, volume1h: s.volume1h, swaps1h: s.swaps1h, holders: s.holders, buyShare: s.buyShare },
        strength: 20 + Math.min(20, (s.volume1h / cfg.minVolume1h) * 5) + Math.min(20, s.smart * 7),
        why: [
          `${s.ageMin} min old, ${usd(s.marketCap)} market cap`,
          `${usd(s.volume1h)} volume and ${s.swaps1h} trades in the last hour`,
          `${s.holders} holders, ${pct(s.buyShare)} of trades are buys${s.smart ? `, ${s.smart} smart wallets in` : ''}`,
        ],
      });
    });
    return { listed: rows.length, inspected };
  }

  async sweepOutcomes() {
    const prices = new Map();
    await this.forEachCoin(this.store.open(nowSec()), async (s) => {
      if (!prices.has(s.mint)) prices.set(s.mint, priceOf(await this.api.info(s.mint)));
      this.store.recordPrice(s, prices.get(s.mint), nowSec());
    });
    this.store.save();
  }

  // Candles for the on-screen chart as [time, open, high, low, close, usd volume].
  // Shared for a few seconds so several viewers cost one request. Returns null if refused.
  chart(mint, frame, mayFetch = () => true) {
    const key = `${mint}|${frame}`;
    const hit = this.charts.get(key);
    if (hit && nowSec() - hit.at < 15) return hit.rows;
    if (!mayFetch()) return null;
    const now = nowSec();
    const rows = this.api.candles(mint, frame, now - CHART_FRAMES[frame] * CHART_CANDLES, now, true)
      .then((list) => list
        .map((k) => [toSec(num(k.time)), num(k.open), num(k.high), num(k.low), num(k.close), num(k.amount) || 0])
        .filter((k) => k.slice(0, 5).every((v) => v > 0))
        .sort((a, b) => a[0] - b[0])
        .slice(-CHART_CANDLES));
    rows.catch(() => this.charts.delete(key));
    this.charts.set(key, { at: now, rows });
    if (this.charts.size > 100) this.charts.delete(this.charts.keys().next().value);
    return rows;
  }

  // "Why did / didn't it catch this coin?"
  async explain(mint) {
    const got = await this.inspect(mint, {}, { fresh: true });
    const retrace = await this.retraceFor(mint);
    const { info, safety } = got;
    return {
      mint,
      symbol: String(info.symbol || '').slice(0, 24),
      marketCap: marketCapOf(info),
      supply: supplyOf(info),
      volume24h: num(info.price?.volume_24h),
      safety,
      retrace,
      smartHolders: got.holders.filter((h) => (h.tags || []).includes('smart_degen') && !h.end_holding_at).length,
    };
  }

  // Find wallets that made money on several of your winners.
  async learnWallets(mints, minHits = 2) {
    const seen = new Map();
    const bad = ['bundler', 'rat_trader', 'sniper', 'creator', 'dev_team', 'transfer_in', 'wash_trader'];
    for (const mint of new Set(mints.filter(isMint))) {
      for (const w of await this.api.traders(mint, 'profit')) {
        const tags = [...(w.tags || []), ...(w.maker_token_tags || [])];
        if ([1, 2].includes(num(w.addr_type)) || !(num(w.profit) > 0) || tags.some((t) => bad.includes(t))) continue;
        const row = seen.get(w.address) || { address: w.address, hits: 0, profit: 0 };
        row.hits += 1;
        row.profit += num(w.profit);
        seen.set(w.address, row);
      }
    }
    const best = [...seen.values()]
      .filter((w) => w.hits >= minHits)
      .sort((a, b) => b.hits - a.hits || b.profit - a.profit)
      .slice(0, 25);
    if (best.length) { this.store.data.wallets = best; this.store.save(); }
    return best;
  }

  // New rules make old verdicts stale, and the next refresh should run straight away.
  rulesChanged() {
    this.cache.clear();
    this.quietChecked.clear();
    this.ranAt = {};
  }

  // One scan per page at a time: a second caller joins the one already running.
  run(name) {
    this.inflight[name] ??= (async () => {
      const { running, error, ...last } = this.status[name] ?? {};
      this.status[name] = { ...this.status[name], running: true };
      try {
        const counts = await this.sweeps[name].call(this);
        // Log each lane's first success so a silently empty feed shows up.
        if (counts && !last.okAt) console.log(`[${name}] first sweep ok ${JSON.stringify(counts)}`);
        this.status[name] = { okAt: nowSec(), ...counts };
      } catch (e) {
        this.status[name] = { ...last, error: e.message };
        console.error(`[${name}] ${e.message}`);
      } finally {
        this.ranAt[name] = nowSec();
        delete this.inflight[name];
      }
    })();
    return this.inflight[name];
  }

  // Latest prices for the coins already listed on one page.
  async reprice(lane) {
    const shown = this.store.open(nowSec()).filter((s) => s.lane === lane).slice(0, 20);
    await this.forEachCoin(shown, async (s) => {
      this.store.recordPrice(s, priceOf(await this.api.info(s.mint)), nowSec());
    });
    this.store.save();
  }

  // The refresh button: this page only. Returns null when it was scanned moments ago.
  refresh(name) {
    if (this.refreshing[name]) return this.refreshing[name];
    if (!this.inflight[name] && nowSec() - (this.ranAt[name] ?? 0) < REFRESH_GAP[name]) return null;
    const prices = name === 'outcomes' ? null
      : this.reprice(name).catch((e) => console.error(`[refresh] ${e.message}`));
    this.refreshing[name] = Promise.all([this.run(name), prices]).finally(() => delete this.refreshing[name]);
    return this.refreshing[name];
  }

  start() {
    this.running = true;
    const loop = async (name) => {
      while (this.running) {
        await this.run(name);
        await sleep(this.config.timing[name] * 1000);
      }
    };
    for (const name of Object.keys(this.sweeps)) loop(name);
  }
}
