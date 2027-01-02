// Signals, outcomes and your wallet list, kept in one JSON file.
import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { RULE } from './winner.js';

const CHECKPOINTS = { m15: 15 * 60, h1: 3600, h6: 6 * 3600, h24: 24 * 3600 };
const REPEAT_AFTER = 6 * 3600;

// Every pick judged by one exit rule (see winner.js). Picks made under an earlier
// rule, or not followed for all of their time, are left out.
function settledOf(all) {
  const over = all.filter((s) => s.result && s.plan?.hours === RULE.hours && s.resultAt - s.at < RULE.hours * 3600 * 1.25);
  const made = (s) => (s.resultAtClose ?? (s.result === 'stop' ? s.plan.stop : s.plan.target) / s.entry - 1) - RULE.cost;
  return { settled: over.length, hit: over.filter((s) => s.result === 'target').length, stopped: over.filter((s) => s.result === 'stop').length, net: over.length ? over.reduce((a, s) => a + made(s), 0) / over.length : null };
}

export class Store {
  constructor(file) {
    this.file = file;
    this.data = { signals: [], wallets: [], rules: {} };
    try {
      this.data = { ...this.data, ...JSON.parse(readFileSync(file, 'utf8')) };
    } catch (e) {
      if (e.code !== 'ENOENT') throw new Error(`Cannot read ${file}: ${e.message}`);
    }
  }

  save() {
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(`${this.file}.tmp`, JSON.stringify(this.data));
    renameSync(`${this.file}.tmp`, this.file);
  }

  // Returns true when this is a new alert (not a refresh of a recent one).
  addSignal(sig, now, repeatAfter = REPEAT_AFTER) {
    const old = this.data.signals.find((s) => s.lane === sig.lane && s.mint === sig.mint && now - s.at < repeatAfter);
    if (old) {
      // Listed quietly for older buys, and a wallet has just bought: that is its first alert.
      // Or its wallets sold, you were told, and now smart money is back in: that is news again.
      const back = Boolean(old.exited) && old.exitReason === 'sold' && sig.quiet === false;
      const first = (old.quiet && sig.quiet === false) || back;
      if (first) Object.assign(old, { quiet: false, at: now, entry: sig.price, plan: sig.plan, result: undefined, resultAt: undefined, resultAtClose: undefined, peak: sig.price, trough: sig.price, after: {}, pool0: undefined, drained: undefined });
      if (sig.lastBuy !== undefined) Object.assign(old, { lastBuy: sig.lastBuy, exited: false, exitReason: undefined });
      delete old.turnedBad; // it has just passed again
      if (sig.volume24h !== undefined) {
        old.volume24h = sig.volume24h;
        old.highVolume = old.highVolume || sig.highVolume; // "had" 50k+ sticks
      }
      Object.assign(old, { score: sig.score, why: sig.why, warnings: sig.warnings, facts: sig.facts, social: sig.social, watching: sig.watching, supply: sig.supply, levels: sig.levels, alpha: sig.alpha, lastSeen: now, lastPrice: sig.price, marketCap: sig.marketCap });
      this.save();
      return first;
    }
    this.data.signals.unshift({ ...sig, at: now, lastSeen: now, entry: sig.price, lastPrice: sig.price, peak: sig.price, trough: sig.price, after: {} });
    this.data.signals.length = Math.min(this.data.signals.length, 2000);
    this.save();
    return true;
  }

  // Takes a coin off the Smart list: its wallets sold, or it grew past your market cap
  // limit. Returns the cards this changed.
  setExited(mint, at, reason = 'sold') {
    const changed = this.data.signals.filter((s) => s.lane === 'smart' && s.mint === mint && !s.exited);
    for (const s of changed) Object.assign(s, { exited: true, exitedAt: at, exitReason: reason });
    if (changed.length) this.save();
    return changed;
  }

  // A coin that later fails the safety gate gets flagged on its old alerts.
  flagRug(mint, fails, lane) {
    let changed = false;
    for (const s of this.data.signals) {
      if (s.mint === mint && s.lane === lane) { s.turnedBad = fails; changed = true; }
    }
    if (changed) this.save();
  }

  open(now) {
    // Smart buys stay on show for up to 72 hours, so their prices are followed that long.
    return this.data.signals.filter((s) => s.entry > 0 && now - s.at <= (s.lane === 'smart' ? 72 * 3600 : CHECKPOINTS.h24 + 3600));
  }

  recordPrice(s, price, now) {
    if (!(price > 0)) return;
    s.lastPrice = price;
    s.priced = now;
    s.peak = Math.max(s.peak, price);
    s.trough = Math.min(s.trough, price);
    // Which came first, the target or the stop? Settled once, by the same rule as the test.
    if (s.plan && !s.result && now - s.at <= s.plan.hours * 3600) {
      if (price <= s.plan.stop) Object.assign(s, { result: 'stop', resultAt: now, resultAtClose: price / s.entry - 1 });
      else if (price >= s.plan.target) Object.assign(s, { result: 'target', resultAt: now, resultAtClose: s.plan.target / s.entry - 1 });
    } else if (s.plan && !s.result && now - s.at > s.plan.hours * 3600) Object.assign(s, { result: 'time', resultAt: now, resultAtClose: price / s.entry - 1 });
    const age = now - s.at;
    for (const [key, secs] of Object.entries(CHECKPOINTS)) {
      // Only record a checkpoint if we were actually running around that time.
      if (s.after[key] === undefined && age >= secs && age <= secs * 1.25) s.after[key] = price / s.entry - 1;
    }
  }

  scoreboard() {
    const median = (a) => {
      if (!a.length) return null;
      const s = [...a].sort((x, y) => x - y);
      const mid = Math.floor(s.length / 2);
      return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
    };
    return ['alpha', 'smart', 'retrace', 'fresh'].map((lane) => {
      const all = this.data.signals.filter((s) => s.lane === lane && !s.quiet && s.entry > 0);
      const h1 = all.map((s) => s.after.h1).filter((v) => v !== undefined);
      const h6 = all.map((s) => s.after.h6).filter((v) => v !== undefined);
      return {
        lane,
        alerts: all.length,
        measured: h1.length,
        upAt1h: h1.length ? h1.filter((v) => v > 0).length / h1.length : null,
        median1h: median(h1),
        median6h: median(h6),
        doubled: all.length ? all.filter((s) => s.peak >= s.entry * 2).length / all.length : null,
        halved: all.length ? all.filter((s) => s.trough <= s.entry / 2).length / all.length : null,
        ...settledOf(all),
      };
    });
  }
}
