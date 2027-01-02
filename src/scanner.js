import { assess, obviousReject } from './safety.js';
import { PAGES } from '../config.js';
import {
  smartSignals, confirmHolding, smartStrength, snapshotTrades, tradeKey, analyzeRetrace, joinCandles, retraceStrength, retraceCandidate, freshStats, freshMisses, score,
} from './lanes.js';
import { socialOf } from './social.js';
import { marketOf, alphaScore } from './alpha.js';
import { winnerFacts, joined, planFor, AGES } from './winner.js';
import { cleanCandles, readChart } from './chartread.js';
import { buysOf, buyerFacts, followFacts, isProven } from './wallets.js';
import { fetchHistory, outcome } from './history.js';
import { num, first, nowSec, sleep, pct, usd, isMint, toSec } from './util.js';

// The time frames the on-screen chart offers, in seconds per candle.
export const CHART_FRAMES = { '5m': 300, '15m': 900, '1h': 3600, '4h': 14400 };
const CHART_CANDLES = 96;
const SOL = 'So11111111111111111111111111111111111111112';

// Keep only what is re-read from the cache, so memory (and hosting cost) stays low.
const slim = (rows) => rows.map(({ address, sell_amount_percentage, tags, end_holding_at }) =>
  ({ address, sell_amount_percentage, tags, end_holding_at }));
// Smart buys: a long look-back finds many coins, so only a few get the full check per
// sweep. That keeps the live feed (which only reaches back minutes) read often.
const SMART_CHECKS = 4;
const RECHECK = { changed: 2 * 60, listed: 20 * 60, soft: 10 * 60, other: 2 * 3600 };
const ALPHA_CHARTS = 30, ALPHA_CHECKS = 6; // per sweep, so Alpha leaves the other screens their share
const HOLD_READ_AGAIN = 5 * 60;
const RETIRE_AFTER_START = 10 * 60;
const LISTING_FRESH = 15 * 60; // a listing row older than this is not trusted for safety numbers
const BACKFILL_AGAIN = 2 * 3600;
const PUSH_IF_BOUGHT_WITHIN = 3600; // older buys are listed without a phone alert
const PUSH_MIN_WALLETS = 2; // so are coins only one smart wallet holds
const walletsKey = (s) => `${s.wallets.length}:${s.lastBuy}:${Math.round(s.totalUsd)}`;
const WATCH_BELOW_USD = 500; // one smart wallet with less than this in is only worth watching
const REJECTS_KEPT = 60;
const slimTrade = (t) => ({
  transaction_hash: t.transaction_hash || t.tx_hash, maker: t.maker, side: t.side, base_address: t.base_address,
  base_token: { symbol: t.base_token?.symbol }, amount_usd: t.amount_usd, token_amount: t.token_amount, timestamp: t.timestamp,
});
// How soon after a scan the refresh button will run another (protects the API budget).
export const REFRESH_GAP = { alpha: 30, smart: 10, fresh: 10, retrace: 60, outcomes: 30 };
const priceOf = (info) => num(info?.price?.price);
const supplyOf = (info) => first(num(info?.circulating_supply), num(info?.total_supply));
const marketCapOf = (info) => {
  const price = priceOf(info);
  const supply = supplyOf(info);
  return price !== undefined && supply !== undefined ? price * supply : undefined;
};

export class Scanner {
  constructor({ api, dex, store, config, notify = async () => {}, tradeLog, study, book, trials, winner }) {
    Object.assign(this, { api, dex, store, config, notify, tradeLog, study, book, trials, winner });
    this.trades = new Map();
    this.smartChecked = new Map();
    this.holdRead = new Map(); // coin -> when its smart-holder list was last read before a sold alert
    this.startedAt = nowSec();
    this.backfilled = new Map();
    this.cache = new Map();
    this.listings = new Map(); // latest listing row per coin (only source of rug_ratio)
    this.quietChecked = new Map();
    this.status = {};
    this.rejects = { alpha: [], smart: [], retrace: [], fresh: [] }; // why coins were turned away, newest first
    this.verdicts = { pass: 0, reject: 0, unverified: 0 };
    this.running = false;
    this.inflight = {};
    this.refreshing = {};
    this.ranAt = {};
    this.charts = new Map();
    this.hourly = new Map(); // coin -> { at, rows } of hourly candles, for the .786 screen and the winner score
    this.alphaCharts = new Map(); // coin -> { at, candles } for the winner score
    this.buyers = new Map(); // coin -> { at, b } what its buyers' records say
    this.rated = new Map(); // coin -> { at, w } its latest winner score
    this.sweeps = {
      alpha: this.sweepAlpha, smart: this.sweepSmart, fresh: this.sweepFresh, retrace: this.sweepRetrace,
      wallets: this.sweepWallets, outcomes: this.sweepOutcomes, backfill: this.sweepBackfill, trials: this.sweepTrials, book: this.sweepBook,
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
    // A failure that cannot mend (mint authority, wash trading) is kept for half an hour.
    // Numbers that drift (holders, liquidity) are looked at again after a few minutes.
    const mine = hit?.safeties[page];
    const ttl = mine?.verdict === 'reject' ? (mine.hard ? 1800 : 300) : 600;
    const usable = hit && !(hit.partial && mine.verdict !== 'reject');
    if (!fresh && usable && nowSec() - hit.at < ttl) return { ...hit, safety: mine };

    const row = { ...this.freshRow(mint), ...listing };
    const info = await this.api.info(mint);
    const security = await this.api.security(mint);
    const judge = (data) => Object.fromEntries(PAGES.map((p) => [p, assess(data, this.config[p].safety)]));
    // If the two cheap answers already fail this screen, the two expensive ones are not asked.
    let holders = [], traders = [], partial = false;
    const early = judge({ mint, info, security, listing: row });
    if (page !== 'check' && early[page].fails.length) partial = true;
    else {
      holders = await this.api.holders(mint);
      traders = await this.api.traders(mint);
      this.keepHolds(mint, [...holders, ...traders]); // the holder row comes first, so it wins where a wallet is in both
    }
    const safeties = partial ? early : judge({ mint, info, security, listing: row, holders, traders });
    const buyers = this.readBuyers(traders);
    if (buyers) this.keepFew(this.buyers, mint, { at: nowSec(), b: buyers }, 300);
    const result = { at: nowSec(), buyers, mint, info, holders: slim(holders), traders: slim(traders), safeties, partial, social: socialOf(info, row, holders) };
    this.cache.set(mint, result);
    this.verdicts[safeties[page].verdict] = (this.verdicts[safeties[page].verdict] || 0) + 1;
    if (this.cache.size > 300) this.cache.delete(this.cache.keys().next().value);
    for (const p of PAGES) if (safeties[p].verdict === 'reject') this.store.flagRug(mint, safeties[p].fails, p);
    return { ...result, safety: safeties[page] };
  }

  // What the wallets that bought a coin have been worth following in the past.
  readBuyers(traders, now = nowSec()) {
    if (!this.book?.size || !traders.length) return undefined;
    const buys = buysOf(traders).map((x) => ({ ...x, ...this.book.of(x.a) }));
    const proven = buys.filter((x) => isProven(x) && !x.end && x.buy >= 100);
    return { ...buyerFacts(buys, now), ...followFacts(buys, now), proven: proven.length, known: buys.filter((x) => x.rl >= 2).length };
  }

  keepFew(map, key, value, most) { map.delete(key); map.set(key, value); if (map.size > most) map.delete(map.keys().next().value); return value; }

  // The days before today change little, so hourly candles are kept for an hour.
  async olderCandles(mint) {
    const now = nowSec(), have = this.hourly.get(mint);
    if (have && now - have.at < 3600) return have.rows;
    return this.keepFew(this.hourly, mint, { at: now, rows: await this.api.candles(mint, '1h', now - 100 * 3600, now) }, 500).rows;
  }

  async buyersOf(mint) {
    const have = this.buyers.get(mint);
    if (have && nowSec() - have.at < 1800) return have.b;
    if (!this.book?.size) return undefined;
    return this.keepFew(this.buyers, mint, { at: nowSec(), b: this.readBuyers(await this.api.traders(mint)) }, 300).b;
  }

  // The winner score of one coin, read exactly as in the backtest. `no` says why it has none.
  async rate(mint) {
    if (!this.winner?.ready) return undefined;
    const now = nowSec(), have = this.rated.get(mint);
    if (have && now - have.at < 600) return have.w;
    const t = Math.floor(now / 900) * 900, recent = await this.alphaChart(mint), older = cleanCandles(await this.olderCandles(mint));
    const [c, all] = joined(recent, older, t), last = c[c.length - 1], opened = all[0]?.t;
    const f = last && opened > now - 98.5 * 3600 ? winnerFacts(recent, older, t, opened) : null;
    let w;
    if (!last || t - last.t > 2700) w = { no: 'No trades in the last 45 minutes' };
    else if (!(opened > now - 98.5 * 3600) || f?.ageH > AGES.max) w = { no: 'Older than 3 days, where the Alpha score is not tested' };
    else if (!f || f.ageH < AGES.min) w = { no: 'Too young for the Alpha score (it needs 3 hours of chart)' };
    else if (f.vol1 < 1000 || f.mc < 15_000) w = { no: 'Too quiet for the Alpha score' };
    else {
      const all = { ...f, ...(await this.buyersOf(mint)) }, got = this.winner.score(all);
      w = { ...got, ageH: f.ageH, ...this.winner.reasons(all, got.raw) };
    }
    return this.keepFew(this.rated, mint, { at: now, w }, 500).w;
  }

  // Remembers why a coin was turned away, for the "Rejected" list on each screen.
  noteReject(page, mint, { symbol, marketCap, stage, reasons, near = false }) {
    const list = this.rejects[page];
    if (!list || !reasons.length) return;
    const i = list.findIndex((r) => r.mint === mint);
    if (i >= 0) list.splice(i, 1);
    list.unshift({ mint, symbol: String(symbol || mint.slice(0, 4)).slice(0, 24), marketCap, stage, reasons: reasons.slice(0, 8), near, at: nowSec() });
    list.length = Math.min(list.length, REJECTS_KEPT);
  }

  async emit(lane, got, { strength, total, why, symbol, price, facts = {}, extra = {} }) {
    const { info, safety, mint, social } = got;
    const cfg = this.config[lane];
    const name = String(info.symbol || symbol || mint.slice(0, 4)).slice(0, 24);
    // A check cut short on a cheap failure never asked for the holder lists, so their gaps mean nothing.
    const reasons = [...safety.fails, ...(got.partial ? [] : safety.unknown.map((u) => `No data: ${u}`))];
    // Well-known holders are read from the holder list, which a cut-short check never fetched.
    if (!got.partial && (social.kols ?? 0) < (cfg.minKols ?? 0)) reasons.push(`Well-known wallets holding ${social.kols} (min ${cfg.minKols})`);
    if (social.flags.length > (cfg.maxSocialFlags ?? 10)) reasons.push(`Social red flags ${social.flags.length} (max ${cfg.maxSocialFlags})`);
    if (reasons.length) {
      // A near miss: one limit failed, and by less than a quarter.
      const failed = safety.checks.filter((c) => c.status === 'fail');
      const near = !got.partial && reasons.length === 1 && failed.length === 1 && failed[0].over !== undefined && failed[0].over <= 1.25;
      this.noteReject(lane, mint, { symbol: name, marketCap: marketCapOf(info), stage: 'full check', reasons, near });
      return false;
    }
    // Coins old enough for it carry their winner score on every screen. If it cannot be read, the card does without.
    const win = lane === 'fresh' ? undefined : await this.rate(mint).catch((e) => { if (/Rate limited|refused/.test(e.message)) throw e; });
    const sig = {
      lane, mint,
      symbol: name,
      price: price ?? priceOf(info),
      marketCap: marketCapOf(info),
      supply: supplyOf(info),
      score: total ?? score(strength, safety.metrics, cfg.safety), // Alpha brings its own tested score
      why,
      warnings: [...safety.warnings, ...social.flags],
      social: { x: social.x, tg: social.tg, web: social.web, host: social.host, line: social.line },
      facts: { ...safety.metrics, marketCap: marketCapOf(info), kols: social.kols, socialFlags: social.flags.length, proven: got.buyers?.proven, led: got.buyers?.leadHold ?? got.buyers?.led4, win: win?.place, ...facts },
      win: win?.place === undefined ? undefined : { place: win.place, pick: win.pick },
      plan: planFor(price ?? priceOf(info)), // every screen's picks are judged by the same exit rule
      ...extra,
    };
    if (sig.facts.proven > 0) sig.why = [...why, `${sig.facts.proven} wallet${sig.facts.proven === 1 ? '' : 's'} Sieve follows ${sig.facts.proven === 1 ? 'is' : 'are'} in: past coins did better than usual after ${sig.facts.proven === 1 ? 'it' : 'they'} bought`];
    if (sig.win && lane !== 'alpha') sig.why = [...sig.why, `Alpha score ${sig.win.place} of 100${sig.win.pick ? ': in the best tenth' : ''}`];
    const i = this.rejects[lane]?.findIndex((r) => r.mint === mint);
    if (i >= 0) this.rejects[lane].splice(i, 1);
    // One card per coin for as long as its smart buys are on show.
    // An Alpha pick is counted once a day, the length of the test it is judged by.
    const repeatAfter = lane === 'smart' ? this.config.smart.windowMin * 60 : lane === 'alpha' ? 24 * 3600 : undefined;
    const told = lane === 'alpha' && this.store.data.signals.some((s) => s.mint === mint && !s.quiet && nowSec() - s.at < 24 * 3600);
    // Alpha alerts for the best tenth only, and not for a coin another screen just told you about.
    if (this.store.addSignal(sig, nowSec(), repeatAfter) && !sig.quiet && (lane !== 'alpha' || (sig.win?.pick && !told))) await this.notify(sig);
    return true;
  }

  remember(rows) {
    const now = nowSec();
    for (const r of rows) { r.seenAt = now; this.listings.set(r.address, r); }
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
      if (t.snap && t.side !== 'hold') continue; // an older version's record; the next history fill replaces it
      const key = tradeKey(t);
      const have = this.trades.get(key);
      // A wallet's position is re-read now and then: the newest reading stands.
      if (have && !(t.side === 'hold' && t.snap > have.snap)) continue;
      this.trades.set(key, t);
      added.push(t);
    }
    const cutoff = nowSec() - (Math.max(this.config.smart.windowMin, 36 * 60) + 60) * 60;
    for (const [key, t] of this.trades) if (toSec(num(t.timestamp)) < cutoff) this.trades.delete(key);
    // Trades already too old were dropped again just now: do not report (or store) them.
    return added.filter((t) => this.trades.get(tradeKey(t)) === t);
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
    const row = this.freshRow(s.mint);
    const overCap = row && num(row.market_cap ?? row.usd_market_cap) > this.config.smart.maxMarketCap;
    const why = row ? obviousReject(row, this.config.smart.safety) : [];
    if (overCap || why.length) {
      if (overCap) this.leave(s.mint, now, 'cap');
      else this.noteReject('smart', s.mint, { symbol: s.symbol, marketCap: num(row.market_cap), stage: 'listing', reasons: why });
      this.smartChecked.set(s.mint, { at: now, key: walletsKey(s), ok: false, soft: true });
      return null;
    }
    const last = this.smartChecked.get(s.mint);
    if (!last) return 0;
    if (last.key !== walletsKey(s) && now - last.at >= RECHECK.changed) return 1;
    // A coin turned away on a number that drifts (liquidity, holder shares) is looked at again soon.
    return now - last.at >= (last.ok ? RECHECK.listed : last.soft ? RECHECK.soft : RECHECK.other) ? 2 : null;
  }

  // The latest listing row for a coin, unless it is too old to trust.
  freshRow(mint) {
    const row = this.listings.get(mint);
    return row && nowSec() - (row.seenAt ?? 0) <= LISTING_FRESH ? row : undefined;
  }

  // Takes a coin off the Smart list. If you were alerted to it and its wallets sold, you are told.
  leave(mint, now, reason = 'sold') {
    for (const s of this.store.setExited(mint, now, reason)) {
      if (reason === 'sold' && !s.quiet) this.notify({ ...s, exit: true, why: ['The smart wallets behind this alert have sold.'] }).catch(() => {});
    }
  }

  // Cards on the Smart list whose wallets no longer show as holding.
  leaving(signals, now) {
    const holding = new Set(signals.map((s) => s.mint));
    const known = new Set([...this.trades.values()].map((t) => t.base_address));
    const since = now - this.config.smart.windowMin * 60;
    return this.store.data.signals
      .filter((s) => s.lane === 'smart' && !s.exited && s.lastBuy >= since && known.has(s.mint) && !holding.has(s.mint));
  }

  // Coins whose wallets have since sold come off the Smart buys list. `wait` holds back
  // coins whose holder list has not been re-read yet.
  retire(signals, now, wait = new Set()) {
    for (const mint of new Set(this.leaving(signals, now).map((s) => s.mint))) if (!wait.has(mint)) this.leave(mint, now);
  }

  // The holder rows a safety check fetched also say what our tracked wallets hold.
  keepHolds(mint, holders) {
    const ours = new Set();
    for (const t of this.trades.values()) if (t.base_address === mint) ours.add(t.maker);
    if (ours.size) this.keep(snapshotTrades(mint, undefined, holders.filter((h) => ours.has(h.address)), nowSec()));
  }

  async checkSmart(s) {
    const cfg = this.config.smart;
    const before = this.smartChecked.get(s.mint);
    const mark = { at: nowSec(), key: walletsKey(s), ok: false };
    this.smartChecked.set(s.mint, mark);
    let got, rows;
    try {
      got = await this.inspect(s.mint, {}, { page: 'smart' });
      rows = [...got.holders, ...got.traders];
      // A small buyer is in neither top-100 list. The coin's smart-wallet holder list
      // covers them, so ask for it when someone is unaccounted for.
      const listed = new Set(rows.map((r) => r.address));
      if (!got.partial && s.wallets.some((w) => !listed.has(w.maker))) {
        const smart = await this.api.holders(s.mint, { tag: 'smart_degen', order_by: 'buy_volume_cur' });
        this.keep(snapshotTrades(s.mint, s.symbol, smart, nowSec()));
        rows = [...rows, ...slim(smart)];
      }
    } catch (e) {
      if (/Rate limited/.test(e.message)) { // try again soon, not in two hours
        if (before) this.smartChecked.set(s.mint, before); else this.smartChecked.delete(s.mint);
      }
      throw e;
    }
    mark.soft = got.safety.verdict !== 'pass' && !got.safety.hard;
    if (marketCapOf(got.info) > cfg.maxMarketCap) return this.leave(s.mint, nowSec(), 'cap');
    const still = confirmHolding(s, rows, cfg);
    // One of your own wallets plus one other counts even if the minimum is higher.
    if (still.length < cfg.minWallets && !(s.yours && still.length >= 2)) return this.leave(s.mint, nowSec());
    const bought = still.reduce((a, w) => a + w.usd, 0);
    const confirmed = still.filter((w) => w.confirmed).length;
    const adds = still.filter((w) => w.buys > 1).length;
    const watching = still.length === 1 && bought < WATCH_BELOW_USD && !s.yours;
    mark.ok = await this.emit('smart', got, {
      symbol: s.symbol,
      facts: { wallets: still.length, yours: s.yours, smallestBuy: Math.min(...still.map((w) => w.usd)), boughtUsd: bought, exits: s.exits },
      extra: { lastBuy: s.lastBuy, watching, quiet: still.length < PUSH_MIN_WALLETS || nowSec() - s.lastBuy > PUSH_IF_BOUGHT_WITHIN },
      strength: smartStrength(s, still, nowSec()),
      why: [
        `${still.length === 1 ? '1 smart wallet bought and is' : `${still.length} smart wallets bought and are`} still holding${s.yours ? ` (${s.yours} from your list)` : ''}${confirmed === still.length ? '' : confirmed ? `, ${confirmed} confirmed on the holder list` : ', going by the trade feed'}`,
        `${usd(bought)} bought in the last ${+(cfg.windowMin / 60).toFixed(1)}h${adds ? `, ${adds === 1 ? '1 wallet' : `${adds} wallets`} added more` : ''}`,
        ...(s.exits ? [`${s.exits} other smart wallet${s.exits === 1 ? ' has' : 's have'} already sold`] : []),
      ],
    });
  }

  async sweepSmart() {
    this.keep((await this.api.smartTrades()).map(slimTrade));
    const now = nowSec();
    const mine = new Set(this.store.data.wallets.map((w) => w.address));
    const funnel = {};
    let signals = smartSignals([...this.trades.values()], this.config.smart, now, mine, funnel);
    // Before telling you the wallets behind an alert have sold, read that coin's own
    // smart-holder list: the trade feed alone cannot tell a small trim from a sale.
    // Each coin's list is read at most once every few minutes, three coins a sweep.
    const alerted = [...new Set(this.leaving(signals, now).filter((s) => !s.quiet).map((s) => s.mint))];
    const unread = alerted.filter((mint) => now - (this.holdRead.get(mint) ?? 0) > HOLD_READ_AGAIN);
    for (const mint of unread.slice(0, 3)) {
      const rows = await this.api.holders(mint, { tag: 'smart_degen', order_by: 'buy_volume_cur' });
      this.holdRead.set(mint, now); // only a read that came back counts
      this.keep(snapshotTrades(mint, undefined, rows, nowSec()));
    }
    if (unread.length) signals = smartSignals([...this.trades.values()], this.config.smart, now, mine, funnel);
    // After a restart the history is incomplete until the first fill, so nothing is retired
    // before it has run, or ten minutes have passed if it keeps failing.
    if (this.filled || !this.tradeLog || now - this.startedAt > RETIRE_AFTER_START) this.retire(signals, now, new Set(unread.slice(3)));
    const due = signals
      .map((s) => ({ s, rank: this.smartRank(s, now) }))
      .filter((d) => d.rank !== null)
      .sort((a, b) => a.rank - b.rank || b.s.wallets.length - a.s.wallets.length || b.s.totalUsd - a.s.totalUsd)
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
      && !(num(r.market_cap) > cfg.maxMarketCap) && !obviousReject(r, this.config.smart.safety).length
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
    this.filled = true;
    console.log(`[backfill] ${due.length} of ${rows.length} coins read ${JSON.stringify(seen)}`);
    return { listed: rows.length, checked: due.length, ...seen };
  }

  // The wallets Sieve follows itself: those whose past buys did best for anyone just behind them.
  followed() { return this.book ? this.book.best(nowSec()) : []; }

  // Followed wallets heard straight from Solana, when there is a Helius key.
  listen(live) { this.live = live; live.start(); }
  heard(t) { this.keep([t]); }
  async solUsd() {
    if (!(nowSec() - (this.sol?.at ?? 0) < 300)) {
      const q = (await this.dex.quotes([SOL])).get(SOL);
      if (q) this.sol = { at: nowSec(), usd: q.price };
    }
    if (!this.sol) throw new Error('No price for SOL yet');
    return this.sol.usd;
  }

  async sweepWallets() {
    // A dozen at a time, the longest unread first, so this never crowds out the other scans.
    this.walletRead ??= new Map();
    const list = [...new Map([...this.followed(), ...this.store.data.wallets].map((w) => [w.address, w])).values()]
      .sort((a, b) => (this.walletRead.get(a.address) ?? 0) - (this.walletRead.get(b.address) ?? 0)).slice(0, 12);
    await this.forEachCoin(list, async (w) => {
      this.walletRead.set(w.address, nowSec());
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
    const recent = await this.api.candles(mint, cfg.resolution, now - 25 * 3600, now);
    this.study?.add(mint, recent, cfg);
    const candles = recent.length ? joinCandles(await this.olderCandles(mint), recent) : recent;
    if (candles.length && !this.sampledCandle) {
      this.sampledCandle = true; // one line, to confirm which field is the USD volume
      const k = candles[candles.length - 1];
      console.log(`[retrace] candle sample ${JSON.stringify({ close: k.close, volume: k.volume, amount: k.amount, keys: Object.keys(k).join(',') })}`);
    }
    return analyzeRetrace(candles, cfg, now);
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
    let inZone = 0, skipped = 0;
    // A coin too close to its all-time high cannot be anywhere near the zone, so its
    // candles are not asked for.
    // The least a coin must have fallen from its high to reach the zone, from your settings.
    const near = Math.max(0, cfg.zoneLow - 0.12), ran = Math.max(1.01, cfg.minPumpMultiple);
    const reach = Math.max(1 - near * (1 - 1 / ran), (1 / ran) ** near);
    const tooHigh = (r) => num(r.history_highest_market_cap) > 0 && num(r.market_cap) > reach * num(r.history_highest_market_cap);
    const rows = all.filter((r) => {
      if (!isMint(r.address) || !retraceCandidate(r, cfg) || !due(r)) return false;
      const why = obviousReject(r, cfg.safety);
      if (why.length) this.noteReject('retrace', r.address, { symbol: r.symbol, marketCap: num(r.market_cap), stage: 'listing', reasons: why });
      if (!why.length && tooHigh(r)) skipped++;
      return !why.length && !tooHigh(r);
    });
    await this.forEachCoin(rows, async (row) => {
      const r = await this.retraceFor(row.address);
      const highVolume = num(row.volume) >= cfg.highVolume24h;
      if (!highVolume) this.quietChecked.set(row.address, nowSec());
      if (!r?.ok) return;
      inZone++;
      // The high on this chart against the coin's real high: a bounce far below the
      // all-time high is a lower high in a downtrend, not a first pullback.
      const ath = num(row.history_highest_market_cap);
      const chartHigh = num(row.market_cap) > 0 && r.price > 0 ? (num(row.market_cap) / r.price) * r.high : undefined;
      const lowerHigh = ath > 0 && chartHigh > 0 && ath > chartHigh * 2;
      const smart = num(row.smart_degen_count) || 0;
      const got = await this.inspect(row.address, row, { page: 'retrace' });
      await this.emit('retrace', got, {
        symbol: row.symbol,
        price: r.price,
        extra: { volume24h: num(row.volume), highVolume, levels: { high: r.high, low: r.low, fib: r.levelPrice, floor: r.floor, scale: r.scale } },
        facts: { retrace: r.retrace, deepest: r.deepest, zoneAt: r.zoneAt, multiple: r.multiple, volumeVsPeak: r.volumeVsPeak, volume24h: num(row.volume), sinceHigh: r.minutesSinceHigh, floorAge: r.floorAgeMin, smart },
        // In testing the wider range did no better than any other coin, the classic setup a little better.
        strength: retraceStrength(r, cfg, { smart, highVolume, lowerHigh }) - (r.scale === 'straight' && r.zoneAt >= 0.74 && r.minutesSinceHigh <= 2400 ? 0 : 12),
        why: [
          r.reclaim
            ? `Dipped to ${r.deepest.toFixed(3)} and is lifting, now at ${r.retrace.toFixed(3)} (fib on a ${r.scale === 'log' ? 'log' : 'normal'} chart)`
            : `Pulled back to ${r.retrace.toFixed(3)} of its run (fib on a ${r.scale === 'log' ? 'log' : 'normal'} chart)`,
          `Ran ${r.multiple.toFixed(1)}x, peaked ${r.minutesSinceHigh >= 180 ? `${Math.round(r.minutesSinceHigh / 60)} hours` : `${r.minutesSinceHigh} min`} ago, down ${pct(1 - r.price / r.high)} from the high`,
          `Low has held for ${r.floorAgeMin} min${r.higherLow ? ', making higher lows' : ''}`,
          `Volume cooled to ${pct(r.volumeVsPeak)} of its busiest hour; ${usd(num(row.volume))} in 24h${smart ? `; ${smart} smart wallet${smart === 1 ? '' : 's'} in` : ''}`,
          ...(lowerHigh ? [`This run topped out well below the coin's all-time high of ${usd(ath)}`] : []),
        ],
      });
    });
    return { listed: all.length, charted: rows.length, skipped, inZone };
  }

  // Alpha: a wide list from GMGN, live market numbers for all of it from DEX Screener (cheap), the
  // winner score for every coin in the ages it was tested on, and the full safety check for the best.
  async sweepAlpha() {
    const cfg = this.config.alpha;
    // Only the ages the score was tested on, or older coins would fill most of each list of 100.
    const range = { min_marketcap: cfg.minMarketCap, max_marketcap: cfg.maxMarketCap, min_created: `${AGES.min * 60}m`, max_created: `${AGES.max * 60}m` };
    const rows = new Map();
    for (const list of [await this.api.topVolume({ ...range, min_volume: cfg.minVolume24h }), await this.api.activeCoins(range), await this.api.newCoins(range)]) {
      for (const r of this.remember(list)) if (isMint(r.address)) rows.set(r.address, r);
    }
    const quotes = await this.dex.quotes([...rows.keys()]);
    const now = nowSec();
    const running = [];
    for (const [mint, row] of rows) {
      const q = quotes.get(mint);
      if (!q) continue;
      const m = marketOf(q, row, now);
      if (m.liq >= 8000 && m.tx >= 20) this.tryOut(mint, q, m, now);
      const misses = [];
      const need = (ok, text) => { if (!ok) misses.push(text); };
      need(m.marketCap >= cfg.minMarketCap && m.marketCap <= cfg.maxMarketCap, `Market cap ${usd(m.marketCap)}`);
      need(m.liq >= cfg.safety.minLiquidityUsd, `Liquidity ${usd(m.liq)} (min ${usd(cfg.safety.minLiquidityUsd)})`);
      need(m.vol24usd >= cfg.minVolume24h, `24h volume ${usd(m.vol24usd)} (min ${usd(cfg.minVolume24h)})`);
      need(m.tx >= cfg.minTrades1h, `1h trades ${m.tx} (min ${cfg.minTrades1h})`);
      misses.push(...obviousReject(row, cfg.safety));
      if (misses.length) { this.noteReject('alpha', mint, { symbol: row.symbol, marketCap: m.marketCap, stage: 'listing', reasons: misses }); continue; }
      // A pool can open days after its coin did, so this only rules out coins that are surely too old.
      if (m.age > AGES.max) { this.noteReject('alpha', mint, { symbol: row.symbol, marketCap: m.marketCap, stage: 'listing', reasons: ['Older than 3 days, where the Alpha score is not tested'] }); continue; }
      running.push({ mint, row, q, m });
    }
    // The coins whose score is oldest go first. Three at a time: one by one they would queue behind every other screen.
    const stale = running.filter((x) => !(now - (this.rated.get(x.mint)?.at ?? 0) < 600)).sort((a, b) => (this.rated.get(a.mint)?.at ?? 0) - (this.rated.get(b.mint)?.at ?? 0)).slice(0, ALPHA_CHARTS);
    const threes = Array.from({ length: Math.ceil(stale.length / 3) }, (_, i) => stale.slice(i * 3, i * 3 + 3));
    await this.forEachCoin(threes, (group) => Promise.all(group.map((x) => this.rate(x.mint))));
    const scored = [];
    for (const x of running) {
      const w = this.rated.get(x.mint)?.w;
      if (!w) continue;
      const turnAway = (reasons, near) => this.noteReject('alpha', x.mint, { symbol: x.row.symbol, marketCap: x.m.marketCap, stage: 'score', reasons, near });
      if (w.no) { turnAway([w.no]); continue; }
      const chart = readChart(this.alphaCharts.get(x.mint)?.candles ?? [], Math.floor(now / 900) * 900);
      this.trials?.learn(x.mint, { win: w.place, was: chart ? alphaScore({ ...chart, ...x.m }).score : undefined }, undefined, now);
      if (w.ageH < cfg.minAgeH) turnAway([`Age ${w.ageH.toFixed(1)}h (min ${cfg.minAgeH}h)`]);
      else if (w.place < cfg.minScore) turnAway([`Alpha score ${w.place} (min ${cfg.minScore})`, ...w.cons.slice(0, 2)], w.place >= cfg.minScore - 5);
      else scored.push({ ...x, w });
    }
    // Every score of this round, best first, so the screen has something to say when nothing reaches the top tenth.
    this.scores = { at: now, rows: running.map((x) => ({ mint: x.mint, symbol: String(x.row.symbol || x.mint.slice(0, 4)).slice(0, 24), marketCap: x.m.marketCap, place: this.rated.get(x.mint)?.w?.place })).filter((x) => x.place).sort((a, b) => b.place - a.place).slice(0, 10) };
    const best = scored.sort((a, b) => b.w.raw - a.w.raw).slice(0, ALPHA_CHECKS);
    let passed = 0;
    await this.forEachCoin(best, async ({ mint, row, q, m, w }) => {
      const got = await this.inspect(mint, row, { page: 'alpha' });
      if (await this.emit('alpha', got, {
        symbol: row.symbol,
        price: q.price,
        facts: { alpha: w.place, ageH: w.ageH, volume24h: m.vol24usd, trades1h: m.tx, smart: m.smart, holders: m.holders },
        extra: { alpha: { pros: w.pros, cons: w.cons } },
        total: w.place,
        why: w.pros,
      })) passed++;
    });
    return { listed: rows.size, quoted: quotes.size, inAge: running.length, scored: running.filter((x) => this.rated.get(x.mint)?.w.place).length, checked: best.length, passed };
  }

  // Every busy coin goes into the running test, picked or not.
  tryOut(mint, q, m, now) {
    if (!this.trials?.add(mint, q.price, { ...m, opened: q.openedAt }, now)) return;
    this.unread ??= [];
    this.unread.push(mint);
  }

  // For a few of those, taken as they come and not by how good they look, the buyers are read too.
  async sweepTrials() {
    if (!this.trials) return {};
    const now = nowSec(), todo = (this.unread ?? []).filter((m) => now - (this.trials.open.get(m)?.at ?? 0) < 900);
    this.unread = [];
    await this.forEachCoin(todo.sort(() => Math.random() - 0.5).slice(0, 12), async (mint) => {
      const b = this.readBuyers(await this.api.traders(mint));
      if (b) this.trials.learn(mint, { ...b, read: 1 });
    });
    const open = [...this.trials.open.keys()];
    const quotes = await this.dex.quotes(open);
    for (const mint of open) this.trials.price(mint, quotes.get(mint)?.price, nowSec());
    const settled = this.trials.settle(nowSec());
    return { open: this.trials.open.size, done: this.trials.done.length, read: Math.min(12, todo.length), settled };
  }

  // Coins from the test that are over teach the wallet book: who bought, and what came next.
  async sweepBook() {
    if (!this.book || !this.trials) return {};
    const now = nowSec(), age = 100 * 3600;
    const due = this.trials.done.filter((t) => t.f.opened > 0 && now - t.at > age && !this.book.coins[t.m]).slice(-400).sort((a, b) => b.at - a.at).slice(0, 3);
    await this.forEachCoin(due, async (t) => {
      const c = await fetchHistory(this.api, t.m, t.f.opened - 2 * 3600, Math.min(now, Math.max(t.f.opened, t.at - 50 * 3600) + age));
      const traders = await this.api.traders(t.m);
      if (c.length < 6) { this.book.coins[t.m] = now; return; }
      this.book.add(t.m, buysOf(traders).filter((x) => x.start >= c[0].t && x.start < now - 86400).map((x) => {
        const y = outcome(c, x.start + 900);
        return { ...x, late: (x.start - c[0].t) / 3600, roi: x.end || now - x.start > 72 * 3600 ? x.profit / x.buy : undefined, net: y?.net };
      }), now);
    });
    if (due.length) this.book.save(now);
    return { wallets: this.book.size, coins: Object.keys(this.book.coins).length, added: due.length };
  }

  // A day of 15-minute candles (GMGN sends 100 at most), kept for ten minutes so a coin is not fetched every sweep.
  async alphaChart(mint) {
    const now = nowSec(), have = this.alphaCharts.get(mint);
    if (have && now - have.at < 600) return have.candles;
    const candles = cleanCandles(await this.api.candles(mint, '15m', now - 25 * 3600, now));
    this.alphaCharts.set(mint, { at: now, candles });
    if (this.alphaCharts.size > 300) this.alphaCharts.delete(this.alphaCharts.keys().next().value);
    return candles;
  }

  async sweepFresh() {
    const cfg = this.config.fresh;
    const rows = await this.api.newCoins({
      max_marketcap: cfg.maxMarketCap, min_marketcap: cfg.minMarketCap, min_holder_count: cfg.minHolders, max_created: `${cfg.maxAgeMin}m`,
    });
    let inspected = 0, passed = 0;
    await this.forEachCoin(this.remember(rows), async (row) => {
      if (!isMint(row.address)) return;
      const s = freshStats(row, nowSec());
      const misses = [...freshMisses(s, cfg), ...obviousReject(row, cfg.safety)];
      if (misses.length) return this.noteReject('fresh', row.address, { symbol: row.symbol, marketCap: s.marketCap, stage: 'listing', reasons: misses });
      inspected++;
      const got = await this.inspect(row.address, row, { page: 'fresh' });
      const ok = await this.emit('fresh', got, {
        symbol: row.symbol,
        facts: { ageMin: s.ageMin, volume1h: s.volume1h, swaps1h: s.swaps1h, holders: s.holders, buyShare: s.buyShare, smart: s.smart },
        strength: 15 + Math.min(20, 8 * Math.log10(Math.max(1, (s.volume1h || 0) / Math.max(1000, cfg.minVolume1h))) + 5) + Math.min(15, s.smart * 5)
          + Math.min(10, Math.max(0, ((s.buyShare ?? 0.5) - 0.5) * 50)),
        why: [
          `${s.ageMin} min old, ${usd(s.marketCap)} market cap`,
          `${usd(s.volume1h)} volume and ${s.swaps1h} trades in the last hour`,
          `${s.holders} holders, ${pct(s.buyShare)} of trades are buys${s.smart ? `, ${s.smart} smart wallets in` : ''}`,
        ],
      });
      if (ok) passed++;
    });
    return { listed: rows.length, inspected, passed };
  }

  // Follows the price of every coin on show. DEX Screener answers for 30 coins at a time,
  // so this costs GMGN nothing, except for the few coins DEX Screener does not know.
  async sweepOutcomes() {
    const open = this.store.open(nowSec()).filter((s) => !(s.quiet && s.exited));
    const found = await this.follow(open);
    return { followed: new Set(open.map((s) => s.mint)).size, found };
  }

  async follow(signals, unknownMax = 4) {
    const quotes = await this.dex.quotes(signals.map((s) => s.mint));
    const now = nowSec();
    for (const s of signals) {
      const q = quotes.get(s.mint);
      if (q) this.measure(s, q, now);
    }
    const missing = signals.filter((s) => !quotes.has(s.mint)).sort((a, b) => (a.priced ?? 0) - (b.priced ?? 0));
    const turn = [...new Set(missing.map((s) => s.mint))].slice(0, unknownMax);
    try {
      await this.forEachCoin(turn, async (mint) => {
        const price = priceOf(await this.api.info(mint));
        for (const s of missing) if (s.mint === mint) this.store.recordPrice(s, price, nowSec());
      });
    } finally { this.store.save(); }
    return quotes.size;
  }

  // One new price for one card, and whether its pool has been emptied. A pool shrinks as the
  // price falls (by about the square root of the move), so only a fall well beyond that is
  // flagged. Both readings come from DEX Screener: GMGN counts pool size differently, so its
  // figure at the alert is never compared with these.
  measure(s, q, now) {
    // With next to nothing left in the pool a price is not one you could sell at: it may
    // count as a fall, never as a new high.
    const price = q.liquidity !== undefined && q.liquidity < 500 && s.lastPrice > 0 ? Math.min(q.price, s.lastPrice) : q.price;
    this.store.recordPrice(s, price, now);
    if (q.liquidity === undefined) return; // still on its launchpad: no pool to measure yet
    if (!(s.pool0?.usd > 0)) { if (q.liquidity > 0) s.pool0 = { usd: q.liquidity, price: q.price, at: now }; return; }
    const expected = s.pool0.usd * Math.sqrt(Math.min(1, q.price / s.pool0.price));
    if (q.liquidity < expected * 0.6) {
      s.drained = `Liquidity fell ${pct(1 - q.liquidity / s.pool0.usd)} since the alert (${usd(s.pool0.usd)} to ${usd(q.liquidity)})`;
    }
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
        .map((k) => [toSec(num(k.time)), num(k.open), num(k.high), num(k.low), num(k.close), num(k.volume) ?? num(k.amount) ?? 0])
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
      social: got.social,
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
    const shown = this.store.open(nowSec()).filter((s) => s.lane === lane);
    await this.follow(shown, 2);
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
