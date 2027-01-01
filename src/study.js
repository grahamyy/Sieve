// Replays candles the scanner already fetched, to learn which chart and volume
// patterns came before winners. Every hour of every charted coin becomes one sample:
// what the chart looked like then, and what the price did over the next six hours.
import { readFileSync, appendFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { analyzeRetrace } from './lanes.js';
import { num, toSec, nowSec } from './util.js';

const HOUR = 3600;
const AHEAD = 6 * HOUR;
const KEEP = 15000;
const r3 = (x) => (Number.isFinite(x) ? Math.round(x * 1000) / 1000 : undefined);

export function replay(candles, cfg) {
  const c = candles
    .map((k) => ({ time: toSec(num(k.time)), high: num(k.high), low: num(k.low), close: num(k.close), volume: k.volume, amount: k.amount }))
    .filter((k) => k.time && k.high > 0 && k.low > 0 && k.close > 0)
    .sort((a, b) => a.time - b.time);
  const out = [];
  if (c.length < 13) return out;
  const end = c[c.length - 1].time;
  // One sample on every hour, judged exactly as the live rule would have judged it then:
  // from the candles that had closed, with ages and volume measured by the clock.
  for (let t = Math.ceil(c[12].time / HOUR) * HOUR; t + AHEAD <= end; t += HOUR) {
    const past = c.filter((k) => k.time < t);
    if (past.length < 12) continue;
    const r = analyzeRetrace(past, cfg, t);
    if (!r || !r.trading || r.multiple < 1.5 || r.minutesSinceHigh < 30 || r.retrace < 0.3 || r.retrace > 1.1) continue;
    const entry = r.price;
    const hourAgo = past.filter((k) => k.time < t - HOUR).pop()?.close;
    const after = c.filter((k) => k.time >= t && k.time <= t + AHEAD);
    const at = (sec) => after.filter((k) => k.time <= t + sec).pop()?.close ?? entry;
    let good = 0; // +50% before -30%
    for (const k of after) {
      if (k.low <= entry * 0.7) break;
      if (k.high >= entry * 1.5) { good = 1; break; }
    }
    out.push({
      t,
      retrace: r3(r.retrace), deepest: r3(r.deepest), multiple: r3(r.multiple), volumeVsPeak: r3(r.volumeVsPeak), sinceHigh: r.minutesSinceHigh,
      ok: r.ok ? 1 : 0, floorAge: r.floorAgeMin, sustained: r.sustained ? 1 : 0, reclaim: r.reclaim ? 1 : 0,
      volTrend: r3(r.volTrend),
      hourUsd: Math.round(r.lastHour),
      higherLow: r.higherLow ? 1 : 0,
      bounce: r3(entry / r.floor - 1),
      up1h: hourAgo ? r3(entry / hourAgo - 1) : undefined,
      f1: r3(at(HOUR) / entry - 1), f6: r3(at(AHEAD) / entry - 1),
      up: r3(Math.max(entry, ...after.map((k) => k.high)) / entry - 1),
      down: r3(Math.min(entry, ...after.map((k) => k.low)) / entry - 1),
      good,
    });
  }
  return out;
}

const BUCKETS = {
  retrace: [0.3, 0.5, 0.62, 0.74, 0.84, 0.95, 1.11],
  multiple: [1.5, 2, 3, 5, 10, 50, Infinity],
  volumeVsPeak: [0, 0.02, 0.05, 0.1, 0.2, 0.35, 1.01],
  sinceHigh: [30, 60, 120, 240, 480, 960, Infinity],
  volTrend: [0, 0.5, 0.8, 1.25, 2, Infinity],
  hourUsd: [0, 1000, 5000, 20000, 100000, Infinity],
  bounce: [0, 0.02, 0.05, 0.1, 0.2, 0.5, Infinity],
  up1h: [-1, -0.15, -0.05, 0, 0.05, 0.15, Infinity],
  higherLow: [0, 1, 2],
  floorAge: [0, 30, 60, 120, 240, Infinity],
  sustained: [0, 1, 2],
  reclaim: [0, 1, 2],
  ok: [0, 1, 2],
};
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? r3(s[Math.floor(s.length / 2)]) : null; };
const share = (rows, fn) => (rows.length ? r3(rows.filter(fn).length / rows.length) : null);
const stats = (rows) => ({
  n: rows.length,
  up1h: share(rows, (s) => s.f1 > 0), med1h: median(rows.map((s) => s.f1)), med6h: median(rows.map((s) => s.f6)),
  hit50: share(rows, (s) => s.up >= 0.5), good: share(rows, (s) => s.good), halved: share(rows, (s) => s.down <= -0.5),
});

export function summarize(samples, keep = () => true) {
  const rows = samples.filter(keep);
  const tables = {};
  for (const [name, edges] of Object.entries(BUCKETS)) {
    tables[name] = edges.slice(0, -1).map((lo, i) => ({
      from: lo, to: edges[i + 1] === Infinity ? null : edges[i + 1],
      ...stats(rows.filter((s) => s[name] >= lo && s[name] < edges[i + 1])),
    }));
  }
  return { all: stats(rows), coins: new Set(rows.map((s) => s.mint)).size, tables };
}

export class Study {
  constructor(file) {
    this.file = file;
    this.samples = new Map();
    this.firstSeen = new Map();
    let raw = '';
    try { raw = readFileSync(file, 'utf8'); } catch { /* no history yet */ }
    const lines = raw.split('\n');
    for (const line of lines.slice(-KEEP)) {
      try { const s = JSON.parse(line); this.samples.set(`${s.mint}:${s.t}`, s); } catch { /* cut-off line */ }
    }
    // The file only ever grows, so trim it back whenever it has got well past what is kept.
    if (lines.length > KEEP * 1.3) {
      try { writeFileSync(file, [...this.samples.values()].map((s) => `${JSON.stringify(s)}\n`).join('')); } catch { /* keep the old file */ }
    }
  }

  // live = the hour came after Sieve first saw the coin, so the coin was not picked with hindsight.
  add(mint, candles, cfg) {
    const seen = this.firstSeen.get(mint) ?? nowSec();
    this.firstSeen.set(mint, seen);
    const fresh = replay(candles, cfg).filter((s) => !this.samples.has(`${mint}:${s.t}`)).map((s) => ({ mint, live: s.t >= seen ? 1 : 0, ...s }));
    if (!fresh.length) return;
    for (const s of fresh) this.samples.set(`${mint}:${s.t}`, s);
    // Oldest out first, so the study keeps learning from recent coins.
    while (this.samples.size > KEEP) this.samples.delete(this.samples.keys().next().value);
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      appendFileSync(this.file, fresh.map((s) => `${JSON.stringify(s)}\n`).join(''));
    } catch (e) { console.error(`[study] cannot save: ${e.message}`); }
  }

  summary(keep) { return summarize([...this.samples.values()], keep); }
}
