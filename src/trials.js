// A running test of every signal on real coins. Each busy coin Sieve looks at is written down
// once a day with everything known about it then, whether or not it was picked, and followed on
// DEX Screener until the exit rule is done with it. So a signal is judged on coins that failed as well as those that ran.
import { readFileSync, appendFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const DAY = 24 * 3600;
const KEEP = 12_000;
const r4 = (x) => (Number.isFinite(x) ? Number(x.toPrecision(4)) : undefined);
const slim = (f) => Object.fromEntries(Object.entries(f).map(([k, v]) => [k, r4(v)]).filter(([, v]) => v !== undefined));
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

export class Trials {
  constructor(file, rule) {
    Object.assign(this, { file, rule, span: rule.hours * 3600, open: new Map(), done: [], lastSave: 0 });
    let raw = '';
    try { raw = readFileSync(file, 'utf8'); } catch { /* nothing yet */ }
    for (const line of raw.split('\n')) {
      try { const t = line && JSON.parse(line); if (t) { if (t.net === undefined) this.open.set(t.m, t); else { this.open.delete(t.m); this.done.push(t); } } } catch { /* cut-off line */ }
    }
    this.done = this.done.slice(-KEEP);
    this.lastSeen = new Map([...this.done, ...this.open.values()].map((t) => [t.m, t.at]));
  }

  // Worth writing down? Once a day per coin.
  wants(mint, now) { return !(now - (this.lastSeen.get(mint) ?? 0) < DAY); }

  add(mint, price, facts, now, lane = 'seen') {
    if (!(price > 0) || !this.wants(mint, now)) return false;
    const t = { m: mint, at: now, p: r4(price), lane, f: slim(facts), hi: 0, lo: 0, last: 0 };
    this.open.set(mint, t);
    this.lastSeen.set(mint, now);
    this.write([t]);
    return true;
  }

  // A later look at a coin may know more (its wallets, its full safety check).
  // Given the time, only what was found within a quarter of an hour counts as known when it was written down.
  learn(mint, facts, lane, now) {
    const t = this.open.get(mint);
    if (!t || (now && now - t.at > 900)) return;
    Object.assign(t.f, slim(facts));
    if (lane) t.lane = lane;
  }

  price(mint, price, now) {
    const t = this.open.get(mint);
    if (!t || now - t.at > this.span * 1.5) return;
    t.asked = now;
    if (!(price > 0)) return; // DEX Screener no longer lists it
    const move = price / t.p - 1;
    t.last = r4(move); t.hi = Math.max(t.hi, t.last); t.lo = Math.min(t.lo, t.last); t.seen = now;
    if (!t.hit && move >= this.rule.target) t.hit = 1;
    else if (!t.hit && move <= -this.rule.stop) { t.hit = -1; t.out = t.last; }
  }

  // Its time is up: the coin's result is settled. A coin that vanished from DEX Screener counts as
  // gone, so the dead are not quietly left out.
  settle(now) {
    const over = [...this.open.values()].filter((t) => now - t.at >= this.span);
    for (const t of over) {
      this.open.delete(t.m);
      // Sieve was not running for most of that time: no fair result.
      if (!(t.asked - t.at >= this.span * 0.5) && !t.hit) continue;
      if (!t.hit && t.asked - (t.seen ?? t.at) > this.span / 4) Object.assign(t, { hit: -1, out: -0.95, last: -0.95 });
      t.net = r4((t.hit === 1 ? this.rule.target : t.hit === -1 ? t.out : t.last) - this.rule.cost);
      this.done.push(t);
    }
    this.done = this.done.slice(-KEEP);
    if (over.length || now - this.lastSave > 900) { this.lastSave = now; this.rewrite(); }
    return over.length;
  }

  write(rows) { try { mkdirSync(dirname(this.file), { recursive: true }); appendFileSync(this.file, rows.map((r) => `${JSON.stringify(r)}\n`).join('')); } catch (e) { console.error(`[trials] cannot save: ${e.message}`); } }
  rewrite() {
    try {
      writeFileSync(`${this.file}.tmp`, [...this.done, ...this.open.values()].map((r) => `${JSON.stringify(r)}\n`).join(''));
      renameSync(`${this.file}.tmp`, this.file);
    } catch (e) { console.error(`[trials] cannot save: ${e.message}`); }
  }

  // How coins with a signal did against all coins written down.
  report(signals) {
    const line = (rows) => ({
      n: rows.length, hit: mean(rows.map((t) => +(t.hit === 1))), x2: mean(rows.map((t) => +(t.hi >= 1))), half: mean(rows.map((t) => +(t.last <= -0.5))), net: mean(rows.map((t) => t.net)),
    });
    return { all: line(this.done), open: this.open.size, signals: signals.map(({ name, has }) => ({ name, ...line(this.done.filter((t) => has(t.f, t))), open: [...this.open.values()].filter((t) => has(t.f, t)).length })) };
  }
}
