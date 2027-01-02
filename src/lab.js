// Collects old candles and the biggest buyers of a fixed, shuffled list of past coins (taken
// from a public data set that recorded them at the time, so coins that died are included).
import { readFileSync, appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { cleanCandles } from './chartread.js';
import { num, toSec, nowSec, sleep } from './util.js';
import { hourRows, unpack, outcome, trades, walk, addWallets, parseFilter, firstOnly, stat, buckets, names, auc, setOf } from './labfit.js';

const HOUR = 3600, SPAN = 100 * HOUR;
const g5 = (x) => Number(x.toPrecision(5));
const g4 = (x) => (Number.isFinite(x) ? Number(x.toPrecision(4)) : null);

export class Lab {
  constructor({ dir, api, sample }) {
    Object.assign(this, { api, dir, errors: 0, lastError: '', startedAt: nowSec(), got: 0 });
    mkdirSync(dir, { recursive: true });
    this.file = join(dir, 'coins3.jsonl');
    const [, ...rows] = readFileSync(sample, 'utf8').trim().split('\n');
    this.sample = rows.map((l) => { const [m, launch, seen, liq, vol, old] = l.split(','); return { m, launch: +launch, seen: +seen, liq: +liq, vol: +vol, old: +old }; });
    this.by = new Map(this.sample.map((s) => [s.m, s]));
    this.coins = new Map();
    let raw = '';
    try { raw = readFileSync(this.file, 'utf8'); } catch { /* first run */ }
    for (const line of raw.split('\n')) { try { if (line) this.keep(JSON.parse(line)); } catch { /* cut-off line */ } }
  }

  // Held in memory as numbers, not text: a few KB a coin.
  keep(x) {
    this.coins.set(x.m, { c: Float64Array.from(x.c.flat()), w: x.w });
  }

  status() {
    const n = [...this.coins.values()];
    return { done: n.length, of: this.sample.length, gotNow: this.got, perMin: +(this.got / Math.max(1, (nowSec() - this.startedAt) / 60)).toFixed(1), noCandles: n.filter((x) => !x.c.length).length, noTraders: n.filter((x) => !x.w.length).length,
      candles: n.reduce((a, x) => a + x.c.length / 6, 0), traders: n.reduce((a, x) => a + x.w.length, 0), errors: this.errors, lastError: this.lastError, mb: Math.round(process.memoryUsage().rss / 1e6) };
  }

  async collect(workers = 3) {
    const todo = this.sample.filter((s) => !this.coins.has(s.m));
    const work = async () => {
      while (todo.length) {
        const s = todo.shift();
        try { await this.fetchCoin(s); } catch (e) {
          this.errors++; this.lastError = e.message;
          if (/Rate limited/.test(e.message)) { todo.push(s); await sleep(20_000); }
        }
      }
    };
    await Promise.all(Array.from({ length: workers }, work));
  }

  async fetchCoin(s) {
    const from = s.launch - 2 * HOUR, all = new Map();
    let to = Math.min(nowSec(), s.launch + SPAN);
    for (let i = 0; i < 5 && to > from; i++) {
      const rows = cleanCandles(await this.api.candles(s.m, '15m', from, to, Math.random() < 0.75)).filter((k) => k.t >= from && k.t <= to);
      for (const k of rows) all.set(k.t, k);
      if (rows.length < 95) break; // GMGN sends the latest 100 of the range: fewer means that was all
      to = rows[0].t - 1;
    }
    const c = [...all.values()].sort((a, b) => a.t - b.t).map((k) => [k.t, g5(k.o), g5(k.h), g5(k.l), g5(k.c), Math.round(k.v)]);
    const w = (await this.api.traders(s.m, 'buy_volume_cur', Math.random() < 0.75)).map((r) => [
      r.address, num(r.addr_type) ?? 0, toSec(num(r.start_holding_at) || 0), toSec(num(r.end_holding_at) || 0), toSec(num(r.last_active_timestamp) || 0),
      g4(num(r.buy_volume_cur)), g4(num(r.sell_volume_cur)), num(r.buy_tx_count_cur) ?? 0, num(r.sell_tx_count_cur) ?? 0, g4(num(r.avg_cost)), g4(num(r.avg_sold)),
      g4(num(r.profit)), g4(num(r.realized_profit)), [...(r.tags || []), ...(r.maker_token_tags || []).map((t) => `~${t}`)].join('|'), toSec(num(r.created_at) || 0), (r.native_transfer?.from_address || r.native_transfer?.address || '').slice(0, 12)]);
    const x = { m: s.m, c, w };
    appendFileSync(this.file, `${JSON.stringify(x)}\n`);
    this.keep(x);
    this.got++;
  }

  // ---- Reading it ----
  // Built once for the coins collected so far; asked for again only with &new=1.
  async build() {
    const list = this.sample.filter((s) => this.coins.has(s.m)), rows = [], charts = new Map();
    for (let i = 0; i < list.length; i++) {
      const s = list[i], x = this.coins.get(s.m);
      charts.set(s.m, unpack(x.c));
      for (const r of hourRows(s, x)) rows.push(r);
      if (i % 10 === 9) await sleep(1); // let the live app answer in between
    }
    const { evs } = walk(trades(list, this.coins), charts);
    addWallets(rows, evs);
    this.built = { at: nowSec(), coins: list.length, rows, evs, charts };
  }

  async ask(q) {
    if (!this.built || q.get('new')) await (this.building ??= this.build().finally(() => { this.building = null; }));
    const { rows, evs, charts } = this.built;
    const kind = q.get('of') || 'hours', set = q.get('set') ?? '0';
    if (set.includes('2') && q.get('final') !== 'yes') throw new Error('Set 2 is for the final test');
    const sets = set.split('+').map(Number), rule = { hours: +(q.get('hours') || 24), target: +(q.get('target') || 1), stop: +(q.get('stop') || 0.5) };
    const keep = parseFilter(q.get('filter'));
    let got = (kind === 'buys' ? evs : rows).filter((r) => sets.includes(r.set) && keep(r));
    const lag = +(q.get('lag') || 0);
    const mark = (r) => ({ ...r, y: outcome(charts.get(r.mint), kind === 'buys' ? r.start + 900 + lag : r.t + lag, rule) });
    if (q.get('first')) got = kind === 'buys' ? firstOnly(got.map((r) => ({ ...r, t: r.start }))) : firstOnly(got);
    got = got.map(mark).filter((r) => r.y);
    const by = q.get('by'), out = { coins: this.built.coins, all: got.length ? stat(got) : null };
    if (by === 'all') out.by = Object.fromEntries(names(got).map((n) => [n, [auc(got, (r) => r[n], (r) => r.y.good), auc(got, (r) => r[n], (r) => r.y.fEnd <= -0.5), ...buckets(got, n, null, 4).map((b) => [b.from, b.n, b.good, b.half, b.net])]]));
    else if (by) out.by = Object.fromEntries(by.split(',').map((n) => [n, buckets(got, n, q.get('cuts')?.split(',').map(Number), +(q.get('k') || 5))]));
    return out;
  }
}
