// Collects old candles and the biggest buyers of a fixed, shuffled list of past coins (taken
// from a public data set that recorded them at the time, so coins that died are included).
import { readFileSync, writeFileSync, appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { fetchHistory } from './history.js';
import { grow, guess, weightOf } from './trees.js';
import { analyzeRetrace, joinCandles } from './lanes.js';
import { oldRetrace } from './oldretrace.js';
import { CONFIG } from '../config.js';
import { num, toSec, nowSec, sleep } from './util.js';
import { hourRows, youngRows, winnerRows, unpack, outcome, trades, walk, addWallets, parseFilter, firstOnly, stat, buckets, names, auc, setOf, spread } from './labfit.js';

const WALLET_NAMES = ['goodShare', 'good4Share', 'own4', 'lead4', 'led4', 'ownAll', 'leadAll', 'leadHold', 'ownHold', 'stay', 'badShare', 'provHold', 'prov1', 'prov4', 'provSum', 'sum4'];
const HOUR = 3600, SPAN = 100 * HOUR;
const g5 = (x) => Number(x.toPrecision(5));
const g4 = (x) => (Number.isFinite(x) ? Number(x.toPrecision(4)) : null);

export class Lab {
  constructor({ dir, api, sample, hold = false }) {
    Object.assign(this, { api, dir, samplePath: sample, hold, errors: 0, lastError: '', startedAt: nowSec(), got: 0 });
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
    // The collector only remembers which coins it has; the worker that answers questions holds the rest.
    this.coins.set(x.m, this.hold ? { c: Float64Array.from(x.c.flat()), w: x.w } : { c: [], w: [], n: x.c.length });
  }

  status() {
    return { final: this.sample.filter((s) => setOf(s) === 2 && !this.coins.has(s.m)).length, done: this.coins.size, of: this.sample.length, gotNow: this.got, perMin: +(this.got / Math.max(1, (nowSec() - this.startedAt) / 60)).toFixed(1), errors: this.errors, lastError: this.lastError, mb: Math.round(process.memoryUsage().rss / 1e6) };
  }

  async collect(workers = 3) {
    // The final test's coins first, whatever they turned out to do.
    const todo = this.sample.filter((s) => !this.coins.has(s.m)).sort((a, b) => (setOf(b) === 2) - (setOf(a) === 2));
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
    const c = (await fetchHistory(this.api, s.m, s.launch - 2 * HOUR, Math.min(nowSec(), s.launch + SPAN), () => Math.random() < 0.75)).map((k) => [k.t, g5(k.o), g5(k.h), g5(k.l), g5(k.c), Math.round(k.v)]);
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
    // One build at a time in memory; the older kinds of rows only when asked for (&full=1).
    this.built = null;
    const list = this.sample.filter((s) => this.coins.has(s.m)), rows = [], young = [], win = [], charts = new Map();
    for (let i = 0; i < list.length; i++) {
      const s = list[i], x = this.coins.get(s.m);
      charts.set(s.m, unpack(x.c));
      if (this.full) for (const r of hourRows(s, x)) rows.push(r);
      if (this.full) for (const r of youngRows(s, x)) young.push(r);
      for (const r of winnerRows(s, x)) win.push(r);
      if (i % 10 === 9) await sleep(1); // let the live app answer in between
    }
    const all = trades(list, this.coins);
    // Wallets on GMGN's smart money feed these days, to see how their past buys did.
    try { const gm = new Set(readFileSync(join(this.dir, '..', 'trades.jsonl'), 'utf8').split('\n').map((l) => l.match(/"maker":"(\w+)"/)?.[1])); for (const x of all) x.gm = gm.has(x.a) ? 1 : 0; } catch { /* no feed saved */ }
    const { evs, finish } = walk(all, charts);
    addWallets(rows, evs); addWallets(young, evs); addWallets(win, evs);
    this.built = { at: nowSec(), coins: list.length, rows, young, win, evs, charts, finish, list };
  }

  // The live .786 rule run over every hour of every coin, old rule and new, as it would have seen them.
  async pulls(q) {
    const zl = +(q.get('zl') || 0.68), zh = +(q.get('zh') || 0.84), maxH = +(q.get('maxh') || 72), key = [zl, zh, maxH, this.coins.size].join();
    if (this.pulled?.key === key) return this.pulled.rows;
    const old = { ...CONFIG.retrace, zoneLow: 0.74, zoneHigh: 0.84, maxSinceHighHours: 40 }, now = { ...CONFIG.retrace, zoneLow: zl, zoneHigh: zh, maxSinceHighHours: maxH };
    const rows = [], list = this.sample.filter((s) => this.coins.has(s.m));
    let n = 0;
    for (const s of list) {
      const c = unpack(this.coins.get(s.m).c).map((k) => ({ time: k.t, open: k.o, high: k.h, low: k.l, close: k.c, volume: k.v }));
      if (c.length < 12) continue;
      const hours = [];
      for (const k of c) { const t = Math.floor(k.time / HOUR) * HOUR; let h = hours[hours.length - 1]; if (h?.time !== t) hours.push(h = { time: t, open: k.open, high: k.high, low: k.low, close: k.close, volume: 0 }); h.high = Math.max(h.high, k.high); h.low = Math.min(h.low, k.low); h.close = k.close; h.volume += k.volume; }
      for (let t = Math.ceil(Math.max(c[0].time + 3 * HOUR, s.seen) / HOUR) * HOUR; t + 24 * HOUR <= s.launch + SPAN; t += HOUR) {
        const recent = c.filter((k) => k.time + 900 <= t && k.time > t - 25 * HOUR);
        if (recent.length < 8 || t - recent[recent.length - 1].time > 2700) continue;
        const day = recent.reduce((a, k) => a + k.volume, 0), mc = recent[recent.length - 1].close * 1e9;
        if (day < 5000 || mc < 30_000 || mc > 5e6) continue;
        const a = oldRetrace(recent, old, t), b = analyzeRetrace(joinCandles(hours.filter((h) => h.time + HOUR <= t), recent), now, t);
        rows.push({ mint: s.m, t, set: setOf(s), mc, day, hourUsd: b?.lastHour, old: a?.ok ? 1 : 0, new: b?.ok ? 1 : 0, log: b?.ok && b.scale === 'log' ? 1 : 0, retrace: b?.retrace, multiple: b?.multiple, highH: b ? b.minutesSinceHigh / 60 : undefined, floorH: b ? b.floorAgeMin / 60 : undefined, volPeak: b?.volumeVsPeak, higherLow: b?.higherLow ? 1 : 0, reclaim: b?.reclaim ? 1 : 0, ageH: (t - c[0].time) / HOUR });
      }
      if (++n % 10 === 9) await sleep(1);
    }
    this.pulled = { key, rows };
    return rows;
  }

  // Learn on some sets, rank another. &drop= leaves numbers out, &only= keeps a few.
  async learn(q) {
    this.full ||= Boolean(q.get('full'));
    if (!this.built || q.get('new')) await (this.building ??= this.build().finally(() => { this.building = null; }));
    const { charts } = this.built, rows = this.built[{ young: 'young', win: 'win' }[q.get('on2')] ?? 'rows'].filter((r) => !q.get('every') || Math.floor(r.t / HOUR) % +q.get('every') === 0), rule = { hours: +(q.get('hours') || 24), target: +(q.get('target') || 1), stop: +(q.get('stop') || 0.5) };
    const on = (q.get('on') || '0').split('+').map(Number), test = (q.get('test') || '1').split('+').map(Number), keep = parseFilter(q.get('filter'));
    if ([...on, ...test].includes(2) && q.get('final') !== 'yes') throw new Error('Set 2 is for the final test');
    const lag = +(q.get('lag') || 0), mark = (r) => ({ ...r, y: outcome(charts.get(r.mint), r.t + lag, rule) });
    const train = rows.filter((r) => on.includes(r.set) && keep(r)).map(mark).filter((r) => r.y), held = rows.filter((r) => test.includes(r.set) && keep(r)).map(mark).filter((r) => r.y);
    const drop = ['alphaWas', ...(q.get('drop') || '').split(',')], only = q.get('only')?.split(',');
    const use = names(train).concat(WALLET_NAMES).filter((n, i, a) => a.indexOf(n) === i && !drop.includes(n) && !(drop.includes('wallets') && WALLET_NAMES.includes(n)) && (!only || only.includes(n)));
    const aim = q.get('aim') || 'net', target = aim === 'good' ? (r) => r.y.good : aim === 'up' ? (r) => Math.log1p(Math.min(r.y.up, 9)) : aim === 'hold' ? (r) => Math.max(-1, Math.min(3, r.y.fEnd)) : (r) => r.y.net;
    const model = await grow(train, use, target, { trees: +(q.get('trees') || 120), depth: +(q.get('depth') || 3), l2: +(q.get('l2') || 20), minCoins: +(q.get('min') || 40), seed: +(q.get('seed') || 11), pause: () => sleep(1) });
    delete model.fitted;
    for (let b = 1; b < +(q.get('bag') || 1); b++) { const m = await grow(train, use, target, { trees: +(q.get('trees') || 120), depth: +(q.get('depth') || 3), l2: +(q.get('l2') || 20), minCoins: +(q.get('min') || 40), seed: 11 + b * 101, pause: () => sleep(1) }); model.trees.push(...m.trees); model.base += m.base; }
    if (+q.get('bag') > 1) { const n = +q.get('bag'); model.base /= n; for (const t of model.trees) for (const k of t) if (k && k.length === 1) k[0] = Math.round((k[0] / n) * 1e6) / 1e6; }
    for (const r of [...train, ...held]) r.p = guess(model, r);
    const ranked = train.map((r) => r.p).sort((a, b) => b - a), cut = (share) => ranked[Math.floor(ranked.length * share)];
    const top = (list) => Object.fromEntries([0.5, 0.2, 0.1, 0.05, 0.02].map((x) => [x, ((l) => ({ ...stat(l), sure: spread(l), sureHit: spread(l, (r) => r.y.good) }))(firstOnly(list.filter((r) => r.p >= cut(x))))]).concat([['all', stat(firstOnly(list))]]));
    // &save=winner writes the finished model for the live app, with the score each share of hours reached.
    if (q.get('save') === 'winner') {
      const sorted = [...ranked].reverse(), scale = Array.from({ length: 101 }, (_, i) => +sorted[Math.min(sorted.length - 1, Math.floor((i / 100) * sorted.length))].toFixed(5));
      writeFileSync(join(this.dir, '..', 'winnermodel.json'), JSON.stringify({ made: nowSec(), rule, coins: new Set(train.map((r) => r.mint)).size, rows: train.length, use, scale, mid: Object.fromEntries(use.map((n) => { const v = train.map((r) => r[n]).filter(Number.isFinite).sort((a, b) => a - b); return [n, v[v.length >> 1]]; })), model }));
    }
    return { trained: train.length, coins: new Set(train.map((r) => r.mint)).size, tested: held.length, testCoins: new Set(held.map((r) => r.mint)).size,
      auc: { good: auc(held, (r) => r.p, (r) => r.y.good), x2: auc(held, (r) => r.p, (r) => r.y.up >= 1), half: auc(held, (r) => r.p, (r) => r.y.fEnd <= -0.5) }, weight: weightOf(model).slice(0, 25), bands: [[0.05, 0], [0.1, 0.05], [0.3, 0.1], [1, 0.3]].map(([x, y]) => { const l = firstOnly(held.filter((r) => (x === 1 || r.p >= cut(x)) && (!y || r.p < cut(y)))); return { share: [y, x], ...stat(l), sure: spread(l) }; }), train: q.get('both') ? top(train) : undefined, test: top(held) };
  }

  // Questions run as jobs in a worker: ask with &job=name, then read the answer with ?job=name.
  job(q) {
    const name = q.get('job'); this.jobs ??= {};
    if (q.get('of')) {
      const j = this.jobs[name] = { at: nowSec(), running: true };
      if (!this.worker) {
        this.worker = new Worker(new URL('./labworker.js', import.meta.url), { workerData: { dir: this.dir, sample: this.samplePath }, resourceLimits: { maxOldGenerationSizeMb: 700 } });
        this.worker.on('message', ({ id, r, error }) => Object.assign(this.jobs[id], { running: false, took: nowSec() - this.jobs[id].at, r, error }));
        this.worker.on('error', (e) => { for (const x of Object.values(this.jobs)) if (x.running) Object.assign(x, { running: false, error: e.message }); this.worker = null; });
        this.worker.unref();
      }
      this.worker.postMessage({ id: name, q: q.toString() });
    }
    return this.jobs[name] ?? { jobs: Object.keys(this.jobs) };
  }

  async ask(q) {
    this.full ||= Boolean(q.get('full'));
    if (q.get('of') === 'learn') return this.learn(q);
    if (!this.built || q.get('new')) await (this.building ??= this.build().finally(() => { this.building = null; }));
    if (q.get('of') === 'book') { // everything learned, for the live app
      const book = this.built.finish(); book.file = join(this.dir, '..', 'walletbook.json'); book.at = nowSec();
      for (const s of this.built.list) book.coins[s.m] = nowSec();
      const size = book.size; book.save(nowSec());
      const best = book.best(1798000000, { max: 1000, days: 400 });
      return { wallets: size, kept: book.size, proven: best.length, active: book.best(1798000000, { max: 1000, days: 10 }).length, top: best.slice(0, 8), norm: book.norm.map((b) => +(b.net / b.n).toFixed(3)) };
    }
    const { rows, young, win, evs, charts } = this.built;
    const kind = q.get('of') || 'hours', set = q.get('set') ?? '0';
    if (set.includes('2') && q.get('final') !== 'yes') throw new Error('Set 2 is for the final test');
    const sets = set.split('+').map(Number), rule = { hours: +(q.get('hours') || 24), target: +(q.get('target') || 1), stop: +(q.get('stop') || 0.5) };
    const keep = parseFilter(q.get('filter'));
    let got = (kind === 'buys' ? evs : kind === 'pulls' ? await this.pulls(q) : kind === 'young' ? young : kind === 'win' ? win : rows).filter((r) => sets.includes(r.set) && keep(r));
    const lag = +(q.get('lag') || 0);
    // &best=NAME&share=0.1 keeps the hours in the top share of a number.
    if (q.get('best')) { const n = q.get('best'), v = got.map((r) => r[n]).filter(Number.isFinite).sort((a, b) => b - a), at = v[Math.floor(v.length * +(q.get('share') || 0.1))]; got = got.filter((r) => r[n] >= at); }
    const mark = (r) => ({ ...r, y: outcome(charts.get(r.mint), kind === 'buys' ? r.start + 900 + lag : r.t + lag, rule) });
    got = got.filter((r) => charts.has(r.mint));
    if (q.get('first')) got = kind === 'buys' ? firstOnly(got.map((r) => ({ ...r, t: r.start }))) : firstOnly(got);
    got = got.map(mark).filter((r) => r.y);
    const by = q.get('by'), out = { coins: this.built.coins, all: got.length ? { ...stat(got), sure: spread(got), sureHit: spread(got, (r) => r.y.good) } : null };
    if (by === 'all') out.by = Object.fromEntries(names(got).map((n) => [n, [auc(got, (r) => r[n], (r) => r.y.good), auc(got, (r) => r[n], (r) => r.y.fEnd <= -0.5), ...buckets(got, n, null, 4).map((b) => [b.from, b.n, b.good, b.half, b.net])]]));
    else if (by) out.by = Object.fromEntries(by.split(',').map((n) => [n, buckets(got, n, q.get('cuts')?.split(',').map(Number), +(q.get('k') || 5))]));
    return out;
  }
}
