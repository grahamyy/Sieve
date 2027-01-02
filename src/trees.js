// Small boosted decision trees, no libraries. Learns to rank rows by `target` from many weak
// yes/no questions. A coin sampled many times counts as one coin.
const BINS = 16;

export async function grow(rows, names, target, { trees = 120, depth = 3, rate = 0.06, minCoins = 40, l2 = 20, sub = 0.7, cols = 0.6, seed = 11, pause = async () => {} } = {}) {
  let s = seed; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  const per = new Map(); for (const r of rows) per.set(r.mint, (per.get(r.mint) || 0) + 1);
  const coins = [...per.keys()], ids = new Map(coins.map((m, i) => [m, i]));
  const N = rows.length, w = Float32Array.from(rows, (r) => 1 / per.get(r.mint)), y = Float32Array.from(rows, target), id = Int32Array.from(rows, (r) => ids.get(r.mint));
  // Missing numbers get a bin of their own (0), so "not known" can count for or against.
  const cuts = names.map((n) => { const v = rows.map((r) => r[n]).filter(Number.isFinite).sort((a, b) => a - b); return [...new Set(Array.from({ length: BINS - 1 }, (_, i) => v[Math.floor(((i + 1) * v.length) / BINS)]))].filter((x) => x !== undefined); });
  const binOf = (c, v) => { if (!Number.isFinite(v)) return 0; let i = 0; while (i < c.length && v >= c[i]) i++; return i + 1; };
  const X = names.map((n, j) => Uint8Array.from(rows, (r) => binOf(cuts[j], r[n])));
  let W = 0, base = 0; for (let i = 0; i < N; i++) { W += w[i]; base += w[i] * y[i]; } base /= W;
  const pred = new Float32Array(N).fill(base), out = [];
  for (let t = 0; t < trees; t++) {
    const inBag = Uint8Array.from(coins, () => (rnd() < sub ? 1 : 0)), use = names.map((_, j) => j).filter(() => rnd() < cols);
    const node = new Uint8Array(N), tree = [{}];
    let level = [0];
    for (let d = 0; d <= depth; d++) {
      const G = new Map(level.map((k) => [k, { g: 0, h: 0, n: new Set() }]));
      for (let i = 0; i < N; i++) if (inBag[id[i]]) { const q = G.get(node[i]); if (q) { q.g += w[i] * (y[i] - pred[i]); q.h += w[i]; q.n.add(id[i]); } }
      const next = [];
      for (const k of level) tree[k].v = (rate * G.get(k).g) / (G.get(k).h + l2);
      if (d === depth) break;
      const best = new Map(level.map((k) => [k, { gain: 1e-4 }]));
      for (const j of use) {
        const g = new Float64Array(level.length * (BINS + 2)), h = new Float64Array(g.length), at = new Int16Array(256).fill(-1);
        level.forEach((k, i) => { at[k] = i * (BINS + 2); });
        const xj = X[j];
        for (let i = 0; i < N; i++) if (inBag[id[i]] && at[node[i]] >= 0) { const b = at[node[i]] + xj[i]; g[b] += w[i] * (y[i] - pred[i]); h[b] += w[i]; }
        for (const k of level) {
          const q = G.get(k), o = at[k], whole = (q.g * q.g) / (q.h + l2);
          let gl = 0, hl = 0;
          for (let b = 0; b <= cuts[j].length; b++) {
            gl += g[o + b]; hl += h[o + b];
            const hr = q.h - hl; if (hl < minCoins * 0.5 || hr < minCoins * 0.5) continue;
            const gain = (gl * gl) / (hl + l2) + ((q.g - gl) ** 2) / (hr + l2) - whole;
            if (gain > best.get(k).gain) best.set(k, { gain, j, b });
          }
        }
      }
      for (const k of level) { const b = best.get(k); if (b.j === undefined || G.get(k).n.size < minCoins * 2) continue; tree[k].j = b.j; tree[k].b = b.b; tree[k].c = b.b === 0 ? null : cuts[b.j][b.b - 1]; tree[k].gain = b.gain; for (const c of [2 * k + 1, 2 * k + 2]) { tree[c] = {}; next.push(c); } }
      for (let i = 0; i < N; i++) { const q = tree[node[i]]; if (q.j !== undefined && level.includes(node[i])) node[i] = X[q.j][i] <= q.b ? 2 * node[i] + 1 : 2 * node[i] + 2; }
      level = next; if (!level.length) break;
    }
    for (let i = 0; i < N; i++) pred[i] += tree[node[i]].v;
    out.push(tree.map((q) => (q ? (q.j === undefined ? [Math.round(q.v * 1e5) / 1e5] : [names[q.j], q.c, q.b === 0 ? 1 : 0, Math.round(q.gain * 1e3) / 1e3]) : 0)));
    await pause();
  }
  return { base: Math.round(base * 1e5) / 1e5, trees: out, fitted: pred };
}

// Left when the number is missing or below the cut; "only missing" cuts send every known number right.
export function guess(model, r) {
  let sum = model.base;
  for (const t of model.trees) {
    let k = 0;
    while (t[k].length > 1) { const [n, cut, onlyMissing] = t[k], v = r[n]; k = !Number.isFinite(v) ? 2 * k + 1 : onlyMissing ? 2 * k + 2 : v < cut ? 2 * k + 1 : 2 * k + 2; }
    sum += t[k][0];
  }
  return sum;
}
export function weightOf(model) {
  const by = {}; for (const t of model.trees) for (const q of t) if (q && q.length > 1) by[q[0]] = (by[q[0]] || 0) + q[3];
  const all = Object.values(by).reduce((a, b) => a + b, 0) || 1;
  return Object.entries(by).map(([n, g]) => [n, Math.round((g / all) * 1000) / 1000]).sort((a, b) => b[1] - a[1]);
}
