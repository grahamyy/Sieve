// The criteria you can change in the app.
//
// "Scanner rules" change what gets scanned and alerted, for everyone.
// A "phone view" is one person's extra filter: it can only hide coins already caught.
import { createHmac, timingSafeEqual } from 'node:crypto';

// fact: the number stored on each alert that this field is tested against.
// Fields without a fact only steer the scanner, so a phone view cannot use them.
const field = (section, key, label, unit, min, max, fact, op) =>
  ({ id: `${section}.${key}`, section, key, label, unit, min, max, fact, op });

export const FIELDS = [
  field('smart', 'minWallets', 'Smart wallets still holding, at least', 'wallets', 2, 20, 'wallets', 'min'),
  field('smart', 'minBuyUsd', 'Each wallet bought at least', 'usd', 0, 100_000, 'smallestBuy', 'min'),
  field('smart', 'maxMarketCap', 'Market cap at most', 'usd', 1_000, 1_000_000_000, 'marketCap', 'max'),
  field('smart', 'windowMin', 'Look at buys from the last', 'min', 5, 240),
  field('smart', 'minHeldMin', 'Held for at least', 'min', 0, 120),
  field('smart', 'minHoldFraction', 'Still holding at least', 'pct', 0.1, 1),

  field('retrace', 'zoneLow', 'Retrace zone from', 'fib', 0.3, 0.99, 'retrace', 'min'),
  field('retrace', 'zoneHigh', 'Retrace zone to', 'fib', 0.3, 0.99, 'retrace', 'max'),
  field('retrace', 'minPumpMultiple', 'Ran up at least', 'x', 1, 1000, 'multiple', 'min'),
  field('retrace', 'minVolume24h', '24h volume at least', 'usd', 0, 100_000_000, 'volume24h', 'min'),
  field('retrace', 'highVolume24h', 'Highlight 24h volume from', 'usd', 0, 100_000_000),
  field('retrace', 'maxVolumeVsPeak', 'Volume now vs its peak, at most', 'pct', 0.01, 1, 'volumeVsPeak', 'max'),
  field('retrace', 'minMarketCap', 'Market cap at least', 'usd', 0, 1_000_000_000, 'marketCap', 'min'),
  field('retrace', 'maxMarketCap', 'Market cap at most', 'usd', 1_000, 1_000_000_000, 'marketCap', 'max'),

  field('fresh', 'minMarketCap', 'Market cap at least', 'usd', 0, 10_000_000, 'marketCap', 'min'),
  field('fresh', 'maxMarketCap', 'Market cap at most', 'usd', 1_000, 10_000_000, 'marketCap', 'max'),
  field('fresh', 'maxAgeMin', 'Age at most', 'min', 5, 1440, 'ageMin', 'max'),
  field('fresh', 'minVolume1h', '1h volume at least', 'usd', 0, 10_000_000, 'volume1h', 'min'),
  field('fresh', 'minSwaps1h', '1h trades at least', 'count', 0, 100_000, 'swaps1h', 'min'),
  field('fresh', 'minHolders', 'Holders at least', 'count', 0, 100_000, 'holders', 'min'),
  field('fresh', 'minBuyShare', 'Buys share of trades, at least', 'pct', 0, 1, 'buyShare', 'min'),

  field('safety', 'maxSingleHolder', 'Biggest holder', 'pct', 0.005, 1, 'topHolder', 'max'),
  field('safety', 'maxTop10', 'Top 10 holders', 'pct', 0.01, 1, 'top10', 'max'),
  field('safety', 'maxBundlerVolume', 'Bundler share of volume', 'pct', 0, 1, 'bundlerVolume', 'max'),
  field('safety', 'maxBundlerHold', 'Bundlers still hold', 'pct', 0, 1, 'bundlerHold', 'max'),
  field('safety', 'maxClusterHold', 'Same-funder cluster holds', 'pct', 0, 1, 'cluster', 'max'),
  field('safety', 'maxBlockZeroTotal', 'Block-zero buys, all', 'pct', 0, 1, 'blockZero', 'max'),
  field('safety', 'maxBlockZeroSingle', 'Block-zero buy, one wallet', 'pct', 0, 1, 'blockZeroSingle', 'max'),
  field('safety', 'maxFreshRate', 'Fresh wallets among holders', 'pct', 0, 1, 'freshRate', 'max'),
  field('safety', 'maxFreshHold', 'Fresh wallets hold', 'pct', 0, 1, 'freshHold', 'max'),
  field('safety', 'maxDevHold', 'Dev holds', 'pct', 0, 1, 'devHold', 'max'),
  field('safety', 'maxInsiderHold', 'Suspected insiders hold', 'pct', 0, 1, 'insiderHold', 'max'),
  field('safety', 'minLiquidityUsd', 'Liquidity at least', 'usd', 0, 10_000_000, 'liquidity', 'min'),
];

const BY_ID = new Map(FIELDS.map((f) => [f.id, f]));
const PAIRS = [
  ['retrace.zoneLow', 'retrace.zoneHigh', 'Retrace zone'],
  ['retrace.minMarketCap', 'retrace.maxMarketCap', '.786 market cap'],
  ['fresh.minMarketCap', 'fresh.maxMarketCap', 'New coin market cap'],
];
const WHOLE = new Set(['wallets', 'count', 'min']);

// Keep only known fields with sensible numbers. `errors` says what was refused.
export function cleanValues(input) {
  const values = {}, errors = [];
  for (const [id, raw] of Object.entries(input && typeof input === 'object' ? input : {})) {
    const f = BY_ID.get(id);
    if (!f) continue;
    const x = typeof raw === 'number' ? raw : NaN;
    if (!Number.isFinite(x) || x < f.min || x > f.max) errors.push(`${f.label}: out of range`);
    else values[id] = WHOLE.has(f.unit) ? Math.round(x) : x;
  }
  return { values, errors };
}

export const valuesOf = (config) => Object.fromEntries(FIELDS.map((f) => [f.id, config[f.section][f.key]]));

// Writes defaults plus your changes into the live config the scanner reads.
export function applyRules(live, defaults, changed) {
  for (const f of FIELDS) live[f.section][f.key] = changed[f.id] ?? defaults[f.section][f.key];
}

// Returns the new set of changes from the defaults, or the reasons it is refused.
export function mergeRules(defaults, current, incoming) {
  const { values, errors } = cleanValues(incoming);
  const changed = { ...cleanValues(current).values, ...values };
  const base = valuesOf(defaults);
  for (const [id, v] of Object.entries(changed)) if (v === base[id]) delete changed[id];
  const next = { ...base, ...changed };
  for (const [low, high, name] of PAIRS) if (next[low] >= next[high]) errors.push(`${name}: the low end must be below the high end`);
  return { changed, errors };
}

const stricter = (f, mine, rule) => (f.op === 'max' ? mine < rule : mine > rule);
const holds = (f, x, limit) => (f.op === 'max' ? x <= limit : x >= limit);

// Does a stored alert belong on screen? `changed` are your scanner rules, `view` one phone's filter.
export function shows(signal, changed, view = {}) {
  const facts = signal.facts ?? {};
  return FIELDS.every((f) => {
    if (!f.fact || (f.section !== 'safety' && f.section !== signal.lane)) return true;
    const rule = changed[f.id];
    const mine = view[f.id];
    // A phone filter is strict: no number means not shown.
    if (mine !== undefined && (rule === undefined || stricter(f, mine, rule))) {
      return facts[f.fact] !== undefined && holds(f, facts[f.fact], mine);
    }
    // Scanner rules hide older alerts that no longer fit. Alerts without the number stay.
    if (rule === undefined || facts[f.fact] === undefined) return true;
    if (f.key === 'minWallets' && facts.yours) return true; // your own wallet plus one other always counts
    return holds(f, facts[f.fact], rule);
  });
}

// ---- The code that protects scanner rules on an open page ----

const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';

export function editCode(secret) {
  const bytes = createHmac('sha256', secret).update('edit-code').digest().subarray(0, 8);
  const code = [...bytes].map((b) => ALPHABET[b % ALPHABET.length]).join('');
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

export function codeMatches(given, code) {
  const norm = (s) => Buffer.from(String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, ''));
  const a = norm(given), b = norm(code);
  return b.length > 0 && a.length === b.length && timingSafeEqual(a, b);
}
