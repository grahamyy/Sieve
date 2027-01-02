// Answers questions about the collected data, in a worker so the live app stays quick.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';
import { outcome, stat, spread, buckets, auc, parseFilter, firstOnly, unpack } from './labfit.js';
import { grow, guess, weightOf } from './trees.js';

const HOUR = 3600, { dir, feat, sample } = workerData;
const lines = (f) => { try { return readFileSync(join(dir, f), 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } }); } catch { return []; } };
const setAt = (t) => (t < 1796601600 ? 0 : t < 1797552000 ? 1 : 2); // entries up to Dec 6, Dec 7 to 17, from Dec 18
const med = (xs) => { const s = xs.filter(Number.isFinite).sort((a, b) => a - b); return s.length ? s[s.length >> 1] : null; };
const q = (xs, p) => { const s = xs.filter(Number.isFinite).sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : null; };
const r3 = (x) => (Number.isFinite(x) ? +x.toPrecision(3) : x);
const NORMAL = 85 * 0.2069;

let P;
function pools() {
  if (P) return P;
  const sol = new Map(lines('sol.jsonl').flat().map(([t, p]) => [Math.floor(t / HOUR), p])), solAt = (t) => { for (let i = 0; i < 30; i++) { const p = sol.get(Math.floor(t / HOUR) - i); if (p) return p; } return undefined; };
  const info = new Map(lines('info.jsonl').map((x) => [x.m, x]));
  const [head, ...body] = readFileSync(feat, 'utf8').trim().split('\n'), names = head.split(',');
  const F = new Map(body.map((l) => { const v = l.split(','), o = {}; names.forEach((n, i) => { o[n] = n === 'm' ? v[i] : v[i] === '' ? undefined : +v[i]; }); return [o.m + o.t, o]; }));
  const firstSeen = new Map(); for (const f of F.values()) firstSeen.set(f.m, Math.min(firstSeen.get(f.m) ?? Infinity, f.t));
  const rows = [], charts = new Map();
  for (const x of lines('pools.jsonl')) {
    const f = F.get(x.m + x.t); if (!f || x.c.length < 2) continue;
    const c = x.c.map(([h, o, hi, l, cl, v]) => ({ t: x.t + h * HOUR, o, h: hi, l, c: cl, v: v || 0 })), id = x.m + x.t, i = info.get(x.m);
    const pump = /pump$/.test(x.m) ? 1 : 0, sup = i?.sup > 0 ? i.sup : pump ? 1e9 : undefined;
    charts.set(id, c);
    for (const p of [0, 24, 72]) {
      const T = x.t + (p + 1) * HOUR, past = c.filter((k) => k.t + HOUR <= T); if (!past.length) continue;
      const last = past[past.length - 1]; if (T - last.t > 7 * HOUR || !(last.c > 0)) continue;
      const share = p === 0 ? 1 : p === 24 ? f.l24 : f.l72, liq = f.liq * share, s = solAt(T - HOUR);
      const mc = sup ? last.c * sup : undefined, ago = (h) => { const k = past.filter((z) => z.t + HOUR <= T - h * HOUR); return k.length ? k[k.length - 1].c : undefined; };
      const since = (h) => past.filter((k) => k.t >= T - h * HOUR), vol = (h) => since(h).reduce((a, k) => a + k.v, 0), hi = Math.max(...past.map((k) => k.h));
      const swing = med(since(24).map((k) => k.h / k.l - 1));
      rows.push({ id, mint: x.m, t: T, p, set: setAt(x.t), fresh: firstSeen.get(x.m) >= 1797552000 ? 1 : 0, pump, pad: i?.pad, ex: i?.ex, age: f.age === undefined ? undefined : f.age + p, liq, liqK: liq / 1000, mc, mcK: mc / 1000, price: last.c,
        ratio: liq / mc, depthX: s ? (liq / 2) ** 2 / (mc * s) / NORMAL : undefined, range: last.h / last.l - 1, share,
        vol24: p ? vol(24) : f.vol, turn: (p ? vol(24) : f.vol) / mc, volLiq: (p ? vol(24) : f.vol) / liq, vol1: last.v, ch1: p ? last.c / (ago(1) ?? last.o) - 1 : f.ch1 / 100, ch24: p ? last.c / (ago(24) ?? NaN) - 1 : f.ch24 / 100, off: last.c / hi - 1, swing,
        b1: p ? undefined : f.b1, tx: p ? undefined : f.b1 + f.s1, buyShare: p || !(f.b1 + f.s1 > 0) ? undefined : f.b1 / (f.b1 + f.s1), hold: f.hold, mcHold: mc / f.hold, holdK: f.hold / 1000, top10: f.top10, lp: f.lp, ins: f.ins, bun: f.bun, fre: f.fre, dev: f.dev, grp: f.grp,
        d24: p ? undefined : f.d24 / 100, lnext: p === 0 ? f.l24 : p === 24 ? f.l72 / f.l24 : undefined, pnext: p === 0 ? 1 + f.d24 / 100 : p === 24 ? (1 + f.d72 / 100) / (1 + f.d24 / 100) : undefined });
    }
  }
  // Real hour of entry: an hour later than the reading, so a fast mover is not bought at a price already gone.
  return (P = { rows, charts });
}

// What a coin with this much trading, this many holders and this age is usually worth; the rest is how cheap it looks.
function fairValue(rows, on) {
  const X = (r) => [1, Math.log(r.vol24 + 100), Math.log((r.hold ?? NaN) + 10), Math.log((r.age ?? NaN) + 1), Math.log((r.tx ?? 0) + 1), r.pump], y = (r) => Math.log(r.mc);
  const train = rows.filter((r) => on.includes(r.set) && X(r).every(Number.isFinite) && Number.isFinite(y(r))), n = 6, A = Array.from({ length: n }, () => new Float64Array(n + 1));
  for (const r of train) { const x = X(r); for (let i = 0; i < n; i++) { for (let j = 0; j < n; j++) A[i][j] += x[i] * x[j]; A[i][n] += x[i] * y(r); } }
  for (let i = 0; i < n; i++) A[i][i] += 1;
  for (let i = 0; i < n; i++) { const d = A[i][i]; for (let j = i; j <= n; j++) A[i][j] /= d; for (let k = 0; k < n; k++) if (k !== i) { const m = A[k][i]; for (let j = i; j <= n; j++) A[k][j] -= m * A[i][j]; } }
  const w = A.map((r) => r[n]); let sse = 0, sst = 0; const m = train.reduce((a, r) => a + y(r), 0) / train.length;
  for (const r of rows) { const g = X(r).reduce((a, v, i) => a + v * w[i], 0); r.cheap = Number.isFinite(g) ? g - y(r) : undefined; }
  for (const r of train) { sse += r.cheap ** 2; sst += (y(r) - m) ** 2; }
  return { n: train.length, w: w.map(r3), r2: r3(1 - sse / sst) };
}

async function askPools(Q) {
  const { rows, charts } = pools(), sets = (Q.get('set') || '0').split(' ').join('+').split('+').map(Number), on = (Q.get('on') || '0').split(' ').join('+').split('+').map(Number);
  if ([...sets, ...on].includes(2) && Q.get('final') !== 'yes') throw new Error('Set 2 is for the final look');
  const rule = { hours: +(Q.get('hours') || 12), target: +(Q.get('target') || 0.5), stop: +(Q.get('stop') || 0.3) }, lag = +(Q.get('lag') || 0);
  const ps = (Q.get('p') || '0').split(' ').join('+').split('+').map(Number), out = {};
  const mark = (r) => ({ ...r, y: outcome(charts.get(r.id), r.t + lag, rule) });
  const all = rows.filter((r) => ps.includes(r.p));
  if (Q.get('fair')) out.fair = fairValue(all, on);
  let got = all.filter((r) => sets.includes(r.set)).filter(parseFilter(Q.get('filter'))).map(mark).filter((r) => r.y);
  if (Q.get('first')) { const seen = new Set(); got = got.sort((a, b) => a.t - b.t).filter((r) => !seen.has(r.mint) && seen.add(r.mint)); }
  // &within=mc,4 : rank a number inside groups of equal market cap, so "big pool" stops meaning "small coin".
  if (Q.get('within')) {
    const [g, k] = Q.get('within').split(','), name = Q.get('by').split(',')[0], s = got.map((r) => r[g]).filter(Number.isFinite).sort((a, b) => a - b), cuts = Array.from({ length: +k - 1 }, (_, i) => s[Math.floor(((i + 1) * s.length) / +k)]);
    const groups = new Map(); for (const r of got) { if (!Number.isFinite(r[g]) || !Number.isFinite(r[name])) { r.rank = undefined; continue; } const id = cuts.filter((c) => r[g] >= c).length; if (!groups.has(id)) groups.set(id, []); groups.get(id).push(r); }
    for (const list of groups.values()) { list.sort((a, b) => a[name] - b[name]); list.forEach((r, i) => { r.rank = (i + 0.5) / list.length; }); }
    out.within = buckets(got, 'rank', [0.2, 0.4, 0.6, 0.8]).map(brief);
  }
  out.all = got.length ? { ...stat(got), sure: spread(got), sureHit: spread(got, (r) => r.y.good) } : null;
  if (Q.get('desc')) out.desc = Object.fromEntries(Q.get('desc').split(',').map((n) => [n, [0.05, 0.25, 0.5, 0.75, 0.95].map((p) => r3(q(got.map((r) => r[n]), p))).concat(got.filter((r) => Number.isFinite(r[n])).length)]));
  if (Q.get('by')) out.by = Object.fromEntries(Q.get('by').split(',').map((n) => [n, buckets(got, n, Q.get('cuts')?.split(',').map(Number), +(Q.get('k') || 5)).map((b, i, a) => ({ ...brief(b), ...(Q.get('sure') && { sure: spread(got.filter((r) => r[n] >= (b.from === 'min' ? -Infinity : b.from) && r[n] < (a[i + 1]?.from ?? Infinity))) }) }))]));
  if (Q.get('auc')) out.auc = Object.fromEntries(Q.get('auc').split(',').map((n) => [n, [auc(got, (r) => r[n], (r) => r.y.good), auc(got, (r) => r[n], (r) => r.y.fEnd <= -0.5), auc(got, (r) => r[n], (r) => r.y.fEnd > 0)]]));
  if (Q.get('count')) { const m = new Map(); for (const r of got) m.set(r[Q.get('count')], (m.get(r[Q.get('count')]) || 0) + 1); out.count = Object.fromEntries([...m].sort((a, b) => b[1] - a[1]).slice(0, 15)); }
  if (Q.get('learn')) {
    const use = Q.get('learn').split(','), train = all.filter((r) => on.includes(r.set)).filter(parseFilter(Q.get('filter'))).map(mark).filter((r) => r.y);
    const model = await grow(train, use, (r) => r.y.net, { trees: +(Q.get('trees') || 150), depth: +(Q.get('depth') || 2), l2: 40, minCoins: 40, seed: 11 });
    for (const r of [...train, ...got]) r.score = guess(model, r);
    const ranked = train.map((r) => r.score).sort((a, b) => b - a), cut = (s) => ranked[Math.floor(ranked.length * s)];
    out.learn = { n: train.length, weight: weightOf(model).slice(0, 15), auc: [auc(got, (r) => r.score, (r) => r.y.good), auc(got, (r) => r.score, (r) => r.y.fEnd <= -0.5)], top: Object.fromEntries([0.5, 0.2, 0.1].map((s) => { const l = got.filter((r) => r.score >= cut(s)); return [s, { ...brief(stat(l)), sure: spread(l) }]; })) };
  }
  return out;
}
const brief = ({ from, n, coins, good, half, x2, net, med: m, hold }) => ({ from, n, coins, good, x2, half, net, med: m, hold });

// Do wallets that bought big in a dead-on-arrival coin and left within the hour go on to better launches?
let C;
function coins3() {
  if (C) return C;
  const old = new Map(readFileSync(sample, 'utf8').trim().split('\n').slice(1).map((l) => { const [m, launch] = l.split(','); return [m, +launch]; }));
  C = { coins: [], ev: new Map() };
  for (const l of readFileSync(join(dir, 'coins3.jsonl'), 'utf8').split('\n')) {
    let x; try { x = JSON.parse(l); } catch { continue; }
    if (!(x.c?.length > 4)) continue;
    const c = unpack(x.c.flat()), t0 = c[0].t, top = (h) => c.filter((k) => k.t < t0 + h * HOUR).reduce((a, k) => Math.max(a, k.h), 0), i = C.coins.length;
    C.coins.push({ m: x.m, t0, c, set: t0 < 1796688000 ? 0 : t0 < 1797552000 ? 1 : 2, top24: top(24) * 1e9, top1: top(1) * 1e9, end: c[c.length - 1].c * 1e9, launch: old.get(x.m) });
    for (const w of x.w) if (!w[1] && w[2] > 0 && w[5] >= 100 && !/sandwich/.test(w[13])) { if (!C.ev.has(w[0])) C.ev.set(w[0], []); C.ev.get(w[0]).push({ i, st: w[2], en: w[3], buy: w[5], n: w[7] + w[8], late: w[2] - t0, profit: w[11], tag: w[13] }); }
  }
  for (const l of C.ev.values()) l.sort((a, b) => a.st - b.st);
  return C;
}
function askChains(Q) {
  const { coins, ev } = coins3(), num = (k, d) => +(Q.get(k) ?? d), usd = num('usd', 500), win = num('win', 600), exit = num('exit', 3600), dead = num('dead', 60000), days = num('days', 7), next = num('next', 200), nwin = num('nwin', 900), lag = num('lag', 900);
  const sets = (Q.get('set') || '0').split(' ').join('+').split('+').map(Number); if (sets.includes(2) && Q.get('final') !== 'yes') throw new Error('Set 2 is for the final look');
  const rule = { hours: num('hours', 12), target: num('target', 0.5), stop: num('stop', 0.3) };
  const isTest = (e) => e.buy >= usd && e.late <= win && e.en > e.st && e.en - e.st <= exit && coins[e.i].top24 <= dead;
  const groups = { tester: new Map(), other: new Map(), newcomer: new Map() }; let wallets = 0, tests = 0;
  for (const list of ev.values()) {
    const t = list.filter(isTest); if (t.length) { wallets++; tests += t.length; }
    for (const e of list) {
      if (!(e.late <= nwin && e.buy >= next) || !sets.includes(coins[e.i].set)) continue;
      const before = list.filter((z) => z.st < e.st - 60 && z.i !== e.i && e.st - z.st < days * 86400);
      const g = groups[before.some((z) => isTest(z) && z.en < e.st) ? 'tester' : before.length ? 'other' : 'newcomer'], had = g.get(e.i); // one entry a coin: the first such buyer
      if (!had || e.st < had.st) g.set(e.i, e);
    }
  }
  const look = (m) => { const rows = [...m.values()].map((e) => ({ mint: coins[e.i].m, t: e.st, y: outcome(coins[e.i].c, e.st + lag, rule), top: coins[e.i].top24 })).filter((r) => r.y); return rows.length ? { ...brief(stat(rows)), sure: spread(rows), big: r3(rows.filter((r) => r.top >= 500_000).length / rows.length) } : null; };
  const every = new Map(coins.map((c, i) => [i, { i, st: c.t0 + 300 }]).filter(([i]) => sets.includes(coins[i].set)));
  const none = new Map([...every].filter(([i]) => !groups.tester.has(i)));
  return { coins: coins.length, testerWallets: wallets, tests, tester: look(groups.tester), other: look(groups.other), newcomer: look(groups.newcomer), every: look(every), noTester: look(none) };
}

// The recent launches: how often their early big buyers had test buys in the two days before.
function askTests(Q) {
  const num = (k, d) => +(Q.get(k) ?? d), usd = num('usd', 300), age = num('age', 600), exit = num('exit', 3600), dead = num('dead', 15000), hours = num('hours', 48);
  const L = new Map(lines('launches.jsonl').map((x) => [x.m, x])), info = new Map(lines('tested.jsonl').map((x) => [x.m, x])), by = {}, ex = [], unknown = { n: 0, of: 0 };
  for (const x of lines('acts.jsonl')) {
    const l = L.get(x.m), pos = new Map(), rows = x.r.sort((a, b) => a[0] - b[0]), from = Math.max(x.made - hours * HOUR, rows.length && x.pages >= 4 ? rows[0][0] : 0);
    for (const [t, buy, m, u, n] of rows) { if (t >= x.made || t < from || m === x.m) continue; if (!pos.has(m)) pos.set(m, { m, t, buy: 0, sold: 0, got: 0, first: 0, end: 0, nb: 0 }); const p = pos.get(m); if (buy) { p.buy += u || 0; p.got += n || 0; p.nb++; } else { p.sold += n || 0; p.end = t; } }
    const big = [...pos.values()].filter((p) => p.buy >= usd), tests = [];
    for (const p of big) { const i = info.get(p.m); unknown.of++; if (!i) { unknown.n++; continue; } p.age = p.t - (i.made || i.open); p.mc = i.price * i.sup; p.ath = i.ath * i.sup; p.pad = i.pad; if (p.age <= age && p.sold >= 0.8 * p.got && p.end - p.t <= exit && (p.mc || 0) <= dead) tests.push(p); }
    const g = by[`${l?.kind}${x.dev ? ' dev' : ''}`] ??= { wallets: 0, active: 0, withTest: 0, tests: 0, big: 0, cover: 0, launches: new Map(), sizes: [], holds: [], gaps: [], aths: [] };
    g.wallets++; g.active += big.length ? 1 : 0; g.big += big.length; g.tests += tests.length; g.withTest += tests.length ? 1 : 0; g.cover += (x.made - from) / HOUR; g.launches.set(x.m, (g.launches.get(x.m) || 0) + (tests.length ? 1 : 0));
    for (const p of tests) { g.sizes.push(p.buy); g.holds.push(p.end - p.t); g.gaps.push((x.made - p.t) / HOUR); g.aths.push(p.ath); }
    if (tests.length && ex.length < num('ex', 4)) ex.push({ L: l?.s, kind: l?.kind, ath: l?.ath, w: x.a, dev: x.dev, tests: tests.slice(0, 2).map((p) => [p.m, r3(p.buy), p.end - p.t, r3((x.made - p.t) / HOUR), r3(p.ath)]) });
  }
  return { launches: L.size, unknown, by: Object.fromEntries(Object.entries(by).map(([k, g]) => [k, { launches: g.launches.size, launchesWithTester: [...g.launches.values()].filter(Boolean).length, wallets: g.wallets, active: g.active, withTest: g.withTest, perWalletDay: r3(g.tests / (g.cover / 24)), bigPer: r3(g.big / (g.cover / 24)), cover: r3(g.cover / g.wallets), size: med(g.sizes), hold: med(g.holds), gapH: r3(med(g.gaps)), ath: med(g.aths) }])), ex };
}

// Writes the list of test-buy wallets the finished version starts with. Never replaces a list that is there.
function seed(Q) {
  const now = Math.floor(Date.now() / 1000), { coins, ev } = coins3(), w = {}, seen = {}, file = join(dir, '..', 'testers.json'), from = now - (+(Q.get('days') || 30)) * 86400;
  const add = (a, m, at, usd, held) => { const l = w[a] ??= []; if (!l.some((x) => x[0] === m)) l.push([m, at, Math.round(usd), held]); w[a] = l.sort((x, y) => x[1] - y[1]).slice(-6); };
  for (const [a, l] of ev) for (const e of l) if (e.st > from && e.buy >= 500 && e.late <= 600 && e.en > e.st && e.en - e.st <= 3600 && coins[e.i].top24 <= 150_000) add(a, coins[e.i].m, e.st, e.buy, e.en - e.st);
  for (const c of coins) if (c.t0 > from) seen[c.m] = now;
  const old = Object.keys(w).length, info = new Map(lines('tested.jsonl').map((x) => [x.m, x]));
  for (const x of lines('acts.jsonl')) {
    const pos = new Map();
    for (const [t, buy, m, u, n] of x.r.sort((a, b) => a[0] - b[0])) { if (!pos.has(m)) pos.set(m, { t, buy: 0, sold: 0, got: 0, end: 0 }); const p = pos.get(m); if (buy) { p.buy += u || 0; p.got += n || 0; } else { p.sold += n || 0; p.end = t; } }
    for (const [m, p] of pos) { const i = info.get(m); if (!i) continue; const late = p.t - (i.made || i.open); if (p.buy >= 500 && late >= -60 && late <= 600 && p.got > 0 && p.sold >= 0.8 * p.got && p.end > p.t && p.end - p.t <= 3600 && i.ath * i.sup <= 150_000) add(x.a, m, p.t, p.buy, p.end - p.t); }
  }
  const last = Math.max(...Object.values(w).flatMap((l) => l.map((x) => x[1]))), recent = Object.values(w).filter((l) => l.some((x) => x[1] > now - 7 * 86400)).length;
  let wrote = false;
  if (Q.get('write') === 'yes') { try { writeFileSync(file, JSON.stringify({ coins: seen, launches: [], w }), { flag: 'wx' }); wrote = true; } catch (e) { wrote = e.code; } }
  return { wallets: Object.keys(w).length, fromPast: old, recent, last: new Date(last * 1000).toISOString(), wrote };
}

parentPort.on('message', async ({ id, s }) => {
  const Q = new URLSearchParams(s);
  try {
    if (Q.get('new')) P = null;
    const r = Q.get('ask') === 'pools' ? await askPools(Q) : Q.get('ask') === 'chains' ? askChains(Q) : Q.get('ask') === 'seed' ? seed(Q) : askTests(Q);
    parentPort.postMessage({ id, r: { ...r, mb: Math.round(process.memoryUsage().rss / 1e6) } });
  } catch (e) { parentPort.postMessage({ id, r: { error: e.message, at: e.stack?.split('\n')[1] } }); }
});
