import { assess, obviousReject } from './safety.js';
import { PAGES } from '../config.js';
import {
  smartSignals, confirmHolding, snapshotTrades, tradeKey, analyzeRetrace, retraceCandidate, freshStats, freshMisses, score,
} from './lanes.js';
import { num, first, nowSec, sleep, pct, usd, isMint, toSec } from './util.js';

// The time frames the on-screen chart offers, in seconds per candle.
export const CHART_FRAMES = { '5m': 300, '15m': 900, '1h': 3600, '4h': 14400 };
const CHART_CANDLES = 96;

// Keep only what is re-read from the cache, so memory (and hosting cost) stays low.
const slim = (rows) => rows.map(({ address, sell_amount_percentage, tags, end_holding_at }) =>
  ({ address, sell_amount_percentage, tags, end_holding_at }));
// Smart buys: a long look-back finds many coins, so only a few get the full check per
// sweep. That keeps the live feed (which only reaches back minutes) read often.
const SMART_CHECKS = 4;
const RECHECK = { changed: 2 * 60, listed: 20 * 60, other: 2 * 3600 };
const BACKFILL_AGAIN = 2 * 3600;
const PUSH_IF_BOUGHT_WITHIN = 3600; // older buys are listed without a phone alert
const PUSH_MIN_WALLETS = 2; // so are coins only one smart wallet holds
const walletsKey = (s) => `${s.wallets.length}:${s.lastBuy}`;
const slimTrade = (t) => ({
  transaction_hash: t.transaction_hash || t.tx_hash, maker: t.maker, side: t.side, base_address: t.base_address,
  base_token: { symbol: t.base_token?.symbol }, amount_usd: t.amount_usd, token_amount: t.token_amount, timestamp: t.timestamp,
});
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
  constructor({ api, store, config, notify = async () => {}, tradeLog, study }) {
    Object.assign(this, { api, store, config, notify, tradeLog, study });
    this.trades = new Map();
    this.pairs = new Map(); // wallet:coin -> its trade keys
    this.snapped = new Map(); // wallet:coin -> when its position was last read from holders
    this.smartChecked = new Map();
    this.backfilled = new Map();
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
      wallets: this.sweepWallets, outcomes: this.sweepOutcomes, backfill: this.sweepBackfill,
    };
    if (tradeLog) {
      this.addTrades(tradeLog.read());
      this.compact();
    }
  }

  // Full safety check, cached so the free request budget goes further. A coin is judged
  // against every screen's limits at once, so a second screen costs no extra requests.
  async inspect(mint, listing = {}, { page = 'check', fresh = false } = {}) {
    const hit = this.cache.get(mint);
    const ttl = hit?.safeties[page].verdict === 'reject' ? 1800 : 240;
    if (!fresh && hit && nowSec() - hit.at < ttl) return { ...hit, safety: hit.safeties[page] };

    const row = { ...this.listings.get(mint), ...listing };
    const info = await this.api.info(mint);
    const security = await this.api.security(mint);
    const holders = await this.api.holders(mint);
    const traders = await this.api.traders(mint);
    const data = { mint, info, security, listing: row, holders, traders };
    const safeties = Object.fromEntries(PAGES.map((p) => [p, assess(data, this.config[p].safety)]));
    const result = { at: nowSec(), mint, info, holders: slim(holders), traders: slim(traders), safeties };
    this.cache.set(mint, result);
    this.verdicts[safeties[page].verdict] = (this.verdicts[safeties[page].verdict] || 0) + 1;
    if (this.cache.size > 300) this.cache.delete(this.cache.keys().next().value);
    for (const p of PAGES) if (safeties[p].verdict === 'reject') this.store.flagRug(mint, safeties[p].fails, p);
    return { ...result, safety: safeties[page] };
  }

  async emit(lane, got, { strength, why, symbol, price, facts = {}, extra = {} }) {
    const { info, safety, mint } = got;
    if (safety.verdict !== 'pass') return false;
    const sig = {
      lane, mint,
      symbol: String(info.symbol || symbol || mint.slice(0, 4)).slice(0, 24),
      price: price ?? priceOf(info),
      marketCap: marketCapOf(info),
      supply: supplyOf(info),
      score: score(strength, safety.metrics, this.config[lane].safety),
      why,
      warnings: safety.warnings,
      facts: { ...safety.metrics, marketCap: marketCapOf(info), ...facts },
      ...extra,
    };
    // One card per coin for as long as its smart buys are on show.
    const repeatAfter = lane === 'smart' ? this.config.smart.windowMin * 60 : undefined;
    if (this.store.addSignal(sig, nowSec(), repeatAfter) && !sig.quiet) await this.notify(sig);
    return true;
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

  // Adds smart-wallet trades to the history and returns the ones that were new.
  // A position read from holders replaces what was collected for that wallet and coin.
  addTrades(list) {
    const added = [];
    for (const t of list) {
      if (!isMint(t.base_address) || !t.maker) continue;
      const pair = `${t.maker}:${t.base_address}`;
      const snapped = this.snapped.get(pair) ?? 0;
      if (t.snap) {
        if (t.snap < snapped) continue;
        if (t.snap > snapped) {
          for (const key of this.pairs.get(pair) ?? []) this.trades.delete(key);
          this.pairs.delete(pair);
          this.snapped.set(pair, t.snap);
        }
      } else if (toSec(num(t.timestamp)) <= snapped) continue;
      const key = t.snap ? `snap:${pair}:${t.side}` : tradeKey(t);
      if (this.trades.has(key)) continue;
      this.trades.set(key, t);
      if (!this.pairs.has(pair)) this.pairs.set(pair, new Set());
      this.pairs.get(pair).add(key);
      added.push(t);
    }
    const cutoff = nowSec() - (Math.max(this.config.smart.windowMin, 36 * 60) + 60) * 60;
    for (const [key, t] of this.trades) {
      if (toSec(num(t.timestamp)) >= cutoff) continue;
      this.trades.delete(key);
      const pair = `${t.maker}:${t.base_address}`;
      this.pairs.get(pair)?.delete(key);
      if (!this.pairs.get(pair)?.size) { this.pairs.delete(pair); this.snapped.delete(pair); }
    }
    return added;
  }

  keep(list) {
    const added = this.addTrades(list);
    this.tradeLog?.append(added);
    if (this.tradeLog && nowSec() - this.compactedAt > 6 * 3600) this.compact();
    return added;
  }

  compact() {
    this.tradeLog.rewrite([...this.trades.values()]);
    this.compactedAt = nowSec();
  }

  // Which coins need the full check now (lowest first), or null for not yet.
  smartRank(s, now) {
    const row = this.listings.get(s.mint);
    if (row && (num(row.market_cap ?? row.usd_market_cap) > this.config.smart.maxMarketCap || obviousReject(row, this.config.smart.safety))) {
      this.smartChecked.set(s.mint, { at: now, key: walletsKey(s), ok: false });
      return null;
    }
    const last = this.smartChecked.get(s.mint);
    if (!last) return 0;
    if (last.key !== walletsKey(s) && now - last.at >= RECHECK.changed) return 1;
    return now - last.at >= (last.ok ? RECHECK.listed : RECHECK.other) ? 2 : null;
  }

  // Coins whose wallets have since sold come off the Smart buys list.
  retire(signals, now) {
    const holding = new Set(signals.map((s) => s.mint));
    const known = new Set([...this.trades.values()].map((t) => t.base_address));
    const since = now - this.config.smart.windowMin * 60;
    for (const s of this.store.data.signals) {
      if (s.lane === 'smart' && !s.exited && s.lastBuy >= since && known.has(s.mint) && !holding.has(s.mint)) {
        this.store.setExited(s.mint);
      }
    }
  }

  async checkSmart(s) {
    const cfg = this.config.smart;
    const before = this.smartChecked.get(s.mint);
    const mark = { at: nowSec(), key: walletsKey(s), ok: false };
    this.smartChecked.set(s.mint, mark);
    let got;
    try { got = await this.inspect(s.mint, {}, { page: 'smart' }); } catch (e) {
      if (/Rate limited/.test(e.message)) { // try again soon, not in two hours
        if (before) this.smartChecked.set(s.mint, before); else this.smartChecked.delete(s.mint);
      }
      throw e;
    }
    if (marketCapOf(got.info) > cfg.maxMarketCap) return;
    const still = confirmHolding(s, [...got.holders, ...got.traders], cfg);
    // One of your own wallets plus one other counts even if the minimum is higher.
    if (still.length < cfg.minWallets && !(s.yours && still.length >= 2)) return this.store.setExited(s.mint);
    const bought = still.reduce((a, w) => a + w.usd, 0);
    mark.ok = await this.emit('smart', got, {
      symbol: s.symbol,
      facts: { wallets: still.length, yours: s.yours, smallestBuy: Math.min(...still.map((w) => w.usd)) },
      extra: { lastBuy: s.lastBuy, quiet: still.length < PUSH_MIN_WALLETS || nowSec() - s.lastBuy > PUSH_IF_BOUGHT_WITHIN },
      strength: 20 + still.length * 8 + s.yours * 10,
      why: [
        `${still.length === 1 ? '1 smart wallet bought and is' : `${still.length} smart wallets bought and are`} still holding${s.yours ? ` (${s.yours} from your list)` : ''}`,
        `${usd(bought)} bought in the last ${+(cfg.windowMin / 60).toFixed(1)}h`,
      ],
    });
  }

  async sweepSmart() {
    this.keep((await this.api.smartTrades()).map(slimTrade));
    const now = nowSec();
    const mine = new Set(this.store.data.wallets.map((w) => w.address));
    const funnel = {};
    const signals = smartSignals([...this.trades.values()], this.config.smart, now, mine, funnel);
    this.retire(signals, now);
    const due = signals
      .map((s) => ({ s, rank: this.smartRank(s, now) }))
      .filter((d) => d.rank !== null)
      .sort((a, b) => a.rank - b.rank || b.s.lastBuy - a.s.lastBuy)
      .slice(0, SMART_CHECKS)
      .map((d) => d.s);
    await this.forEachCoin(due, (s) => this.checkSmart(s));
    const waiting = signals.filter((s) => !this.smartChecked.has(s.mint)).length;
    return { trades: this.trades.size, ...funnel, candidates: signals.length, waiting };
  }

  // The live feed only reaches back minutes. Each coin's holder list says when its smart
  // wallets first bought, which fills in the rest of the window.
  async sweepBackfill() {
    const cfg = this.config.smart;
    const rows = this.remember(await this.api.smartCoins({ max_marketcap: cfg.maxMarketCap }));
    const due = rows.filter((r) => isMint(r.address) && num(r.smart_degen_count) >= cfg.minWallets
      && !(num(r.market_cap) > cfg.maxMarketCap) && !obviousReject(r, this.config.smart.safety)
      && nowSec() - (this.backfilled.get(r.address) ?? 0) >= BACKFILL_AGAIN);
    const seen = { rows: 0, inWindow: 0, stillHolding: 0 };
    await this.forEachCoin(due, async (r) => {
      const holders = await this.api.holders(r.address, { tag: 'smart_degen', order_by: 'buy_volume_cur' });
      this.backfilled.set(r.address, nowSec());
      for (const h of holders) {
        seen.rows += 1;
        if (!(toSec(num(h.start_holding_at)) >= nowSec() - cfg.windowMin * 60)) continue;
        seen.inWindow += 1;
        if (!h.end_holding_at && !(num(h.sell_amount_percentage) > 1 - cfg.minHoldFraction)) seen.stillHolding += 1;
      }
      this.keep(snapshotTrades(r.address, r.symbol, holders, nowSec()));
    });
    console.log(`[backfill] ${due.length} of ${rows.length} coins read ${JSON.stringify(seen)}`);
    return { listed: rows.length, checked: due.length, ...seen };
  }

  async sweepWallets() {
    await this.forEachCoin(this.store.data.wallets, async (w) => {
      const rows = await this.api.walletActivity(w.address);
      this.keep(rows.map((a) => ({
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
    const candles = await this.api.candles(mint, cfg.resolution, now - cfg.lookbackHours * 3600, now);
    this.study?.add(mint, candles, cfg);
    return analyzeRetrace(candles, cfg);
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
      .filter((r) => isMint(r.address) && retraceCandidate(r, cfg) && due(r) && !obviousReject(r, this.config.retrace.safety));
    await this.forEachCoin(rows, async (row) => {
      const r = await this.retraceFor(row.address);
      const highVolume = num(row.volume) >= cfg.highVolume24h;
      if (!highVolume) this.quietChecked.set(row.address, nowSec());
      if (!r?.ok) return;
      inZone++;
      const got = await this.inspect(row.address, row, { page: 'retrace' });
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
    const rows = await this.api.newCoins({
      max_marketcap: cfg.maxMarketCap, min_marketcap: cfg.minMarketCap, min_holder_count: cfg.minHolders, max_created: `${cfg.maxAgeMin}m`,
    });
    let inspected = 0;
    const blocked = {}; // which filter turned coins away, for the logs
    if (rows.length && !this.sampledFresh) {
      this.sampledFresh = true;
      const r = rows[0];
      const like = Object.keys(r).filter((k) => /vol|swap|buy|sell|holder|cap|created|time/i.test(k));
      console.log(`[fresh] sample ${JSON.stringify(Object.fromEntries(like.map((k) => [k, r[k]])))} fields=${Object.keys(r).join(',')}`);
    }
    await this.forEachCoin(this.remember(rows), async (row) => {
      if (!isMint(row.address)) return;
      const s = freshStats(row, nowSec());
      const misses = freshMisses(s, cfg);
      if (obviousReject(row, cfg.safety)) misses.push('safety');
      for (const miss of misses) {
        const name = ['market cap', 'age', '1h volume', '1h trades', 'holders', 'not enough buyers', 'safety'].find((n) => miss.startsWith(n));
        blocked[name] = (blocked[name] || 0) + 1;
      }
      if (misses.length) return;
      inspected++;
      const got = await this.inspect(row.address, row, { page: 'fresh' });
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
    return { listed: rows.length, inspected, blocked };
  }

  async sweepOutcomes() {
    const now = nowSec();
    const open = this.store.open(now).filter((s) => !(s.quiet && s.exited));
    // Alerts from the last day are priced every time. Older and quietly listed coins
    // take turns, to spare the request budget.
    const recent = (s) => !s.quiet && now - s.at <= 25 * 3600;
    const turns = open.filter((s) => !recent(s)).sort((a, b) => (a.priced ?? 0) - (b.priced ?? 0)).slice(0, 15);
    const prices = new Map();
    await this.forEachCoin([...open.filter(recent), ...turns], async (s) => {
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
    const got = await this.inspect(mint, {}, { page: 'check', fresh: true });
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

  // New rules make old verdicts stale. Only the screens that changed start over, and
  // their next refresh runs straight away.
  rulesChanged(pages = PAGES) {
    if (!pages.length) return;
    this.cache.clear();
    if (pages.includes('retrace')) this.quietChecked.clear();
    if (pages.includes('smart')) {
      this.smartChecked.clear();
      this.backfilled.clear();
    }
    for (const page of pages) delete this.ranAt[page];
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
        // A history fill cut short by the request limit carries on after a minute.
        const retry = name === 'backfill' && this.status[name]?.error;
        await sleep((retry ? 60 : this.config.timing[name]) * 1000);
      }
    };
    for (const name of Object.keys(this.sweeps)) loop(name);
  }
}
