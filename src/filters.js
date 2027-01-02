// The criteria you can change in the app. They control what gets scanned, alerted and listed.
// Each screen's filters apply to that screen only.
import { PAGES } from '../config.js';

// fact: the number stored on each alert that this field is tested against.
// Fields without a fact only steer the scanner.
const field = (section, key, label, unit, min, max, fact, op) =>
  ({ id: `${section}.${key}`, section, key, label, unit, min, max, fact, op });

// Safety limits. Every screen has its own set.
const SAFETY = [
  ['maxSingleHolder', 'Biggest holder', 'pct', 0.005, 1, 'topHolder', 'max'],
  ['maxTop10', 'Top 10 holders', 'pct', 0.01, 1, 'top10', 'max'],
  ['maxBundlerVolume', 'Bundler share of volume', 'pct', 0, 1, 'bundlerVolume', 'max'],
  ['maxBundlerHold', 'Bundlers still hold', 'pct', 0, 1, 'bundlerHold', 'max'],
  ['maxClusterHold', 'Same-funder cluster holds', 'pct', 0, 1, 'cluster', 'max'],
  ['maxBlockZeroTotal', 'Block-zero buys, all', 'pct', 0, 1, 'blockZero', 'max'],
  ['maxBlockZeroSingle', 'Block-zero buy, one wallet', 'pct', 0, 1, 'blockZeroSingle', 'max'],
  ['maxFreshRate', 'Fresh wallets among holders', 'pct', 0, 1, 'freshRate', 'max'],
  ['maxFreshHold', 'Fresh wallets hold', 'pct', 0, 1, 'freshHold', 'max'],
  ['maxDevHold', 'Dev holds', 'pct', 0, 1, 'devHold', 'max'],
  ['maxInsiderHold', 'Suspected insiders hold', 'pct', 0, 1, 'insiderHold', 'max'],
  ['maxSniperHold', 'Snipers still hold', 'pct', 0, 1, 'sniperHold', 'max'],
  ['maxRugRatio', 'Rug score', 'pct', 0, 1],
  ['maxRatTrader', 'Insider share of trading', 'pct', 0, 1],
  ['maxSellTax', 'Sell tax', 'pct', 0, 1],
  ['minLiquidityUsd', 'Liquidity at least', 'usd', 0, 10_000_000, 'liquidity', 'min'],
];
const SOCIAL = (page) => [
  field(page, 'minKols', 'Well-known wallets holding, at least', 'count', 0, 50, 'kols', 'min'),
  field(page, 'maxSocialFlags', 'Social red flags, at most', 'count', 0, 10, 'socialFlags', 'max'),
];

export const FIELDS = [
  field('smart', 'minWallets', 'Smart wallets still holding, at least', 'wallets', 1, 20, 'wallets', 'min'),
  field('smart', 'minBuyUsd', 'Each wallet bought at least', 'usd', 0, 100_000, 'smallestBuy', 'min'),
  field('smart', 'maxMarketCap', 'Market cap at most', 'usd', 1_000, 1_000_000_000, 'marketCap', 'max'),
  field('smart', 'windowMin', 'Look at buys from the last', 'hr', 15, 4320), // stored in minutes
  field('smart', 'minHeldMin', 'Held for at least', 'min', 0, 120),
  field('smart', 'minHoldFraction', 'Still holding at least', 'pct', 0.1, 1),
  ...SOCIAL('smart'),

  field('retrace', 'zoneLow', 'Retrace zone from', 'fib', 0.3, 0.99, 'zoneAt', 'min'),
  field('retrace', 'zoneHigh', 'Retrace zone to', 'fib', 0.3, 0.99, 'zoneAt', 'max'),
  field('retrace', 'minPumpMultiple', 'Ran up at least', 'x', 1, 1000, 'multiple', 'min'),
  field('retrace', 'minVolume24h', '24h volume at least', 'usd', 0, 100_000_000, 'volume24h', 'min'),
  field('retrace', 'highVolume24h', 'Highlight 24h volume from', 'usd', 0, 100_000_000),
  field('retrace', 'maxVolumeVsPeak', 'Volume now vs its peak, at most', 'pct', 0.01, 1, 'volumeVsPeak', 'max'),
  field('retrace', 'minMarketCap', 'Market cap at least', 'usd', 0, 1_000_000_000, 'marketCap', 'min'),
  field('retrace', 'maxMarketCap', 'Market cap at most', 'usd', 1_000, 1_000_000_000, 'marketCap', 'max'),
  field('retrace', 'minSinceHighMin', 'High is at least this old', 'min', 0, 2880, 'sinceHigh', 'min'),
  field('retrace', 'maxSinceHighHours', 'High is at most this old', 'hours', 1, 48),
  field('retrace', 'minFloorAgeMin', 'Low has held for at least', 'min', 0, 720, 'floorAge', 'min'),
  ...SOCIAL('retrace'),

  field('fresh', 'minMarketCap', 'Market cap at least', 'usd', 0, 10_000_000, 'marketCap', 'min'),
  field('fresh', 'maxMarketCap', 'Market cap at most', 'usd', 1_000, 10_000_000, 'marketCap', 'max'),
  field('fresh', 'maxAgeMin', 'Age at most', 'min', 5, 1440, 'ageMin', 'max'),
  field('fresh', 'minVolume1h', '1h volume at least', 'usd', 0, 10_000_000, 'volume1h', 'min'),
  field('fresh', 'minSwaps1h', '1h trades at least', 'count', 0, 100_000, 'swaps1h', 'min'),
  field('fresh', 'minHolders', 'Holders at least', 'count', 0, 100_000, 'holders', 'min'),
  field('fresh', 'minBuyShare', 'Buys share of trades, at least', 'pct', 0, 1, 'buyShare', 'min'),
  field('fresh', 'maxBuyShare', 'Buys share of trades, at most', 'pct', 0, 1, 'buyShare', 'max'),
  ...SOCIAL('fresh'),

  field('alpha', 'minScore', 'Alpha score at least', 'count', 1, 99, 'alpha', 'min'),
  field('alpha', 'minMarketCap', 'Market cap at least', 'usd', 0, 1_000_000_000, 'marketCap', 'min'),
  field('alpha', 'maxMarketCap', 'Market cap at most', 'usd', 1_000, 1_000_000_000, 'marketCap', 'max'),
  field('alpha', 'minAgeH', 'Age at least', 'hours', 0, 720, 'ageH', 'min'),
  field('alpha', 'minVolume24h', '24h volume at least', 'usd', 0, 100_000_000, 'volume24h', 'min'),
  field('alpha', 'minTrades1h', '1h trades at least', 'count', 0, 100_000, 'trades1h', 'min'),
  ...SOCIAL('alpha'),

  ...PAGES.flatMap((page) => SAFETY.map(([key, ...rest]) =>
    ({ ...field(page, key, ...rest), id: `${page}.safety.${key}`, group: 'safety' }))),
];

const BY_ID = new Map(FIELDS.map((f) => [f.id, f]));
const PAIRS = [
  ['retrace.zoneLow', 'retrace.zoneHigh', 'Retrace zone'],
  ['retrace.minMarketCap', 'retrace.maxMarketCap', '.786 market cap'],
  ['fresh.minMarketCap', 'fresh.maxMarketCap', 'New coin market cap'],
  ['alpha.minMarketCap', 'alpha.maxMarketCap', 'Alpha market cap'],
];
const WHOLE = new Set(['wallets', 'count', 'min', 'hr', 'hours']);
// A limit the way the app shows it.
const shown = (f, v) => (f.unit === 'pct' ? `${+(v * 100).toFixed(4)}%` : f.unit === 'hr' ? `${v / 60}` : String(v));

// Keep only known fields with sensible numbers. `errors` says what was refused.
export function cleanValues(input) {
  const values = {}, errors = [];
  for (const [id, raw] of Object.entries(input && typeof input === 'object' ? input : {})) {
    const f = BY_ID.get(id);
    if (!f) continue;
    const x = typeof raw === 'number' ? raw : NaN;
    if (!Number.isFinite(x) || x < f.min || x > f.max) errors.push(`${f.label}: enter ${shown(f, f.min)} to ${shown(f, f.max)}${f.unit === 'hr' ? ' hours' : ''}`);
    else values[id] = WHOLE.has(f.unit) ? Math.round(x) : x;
  }
  return { values, errors };
}

const holder = (config, f) => (f.group ? config[f.section][f.group] : config[f.section]);
export const valuesOf = (config) => Object.fromEntries(FIELDS.map((f) => [f.id, holder(config, f)[f.key]]));

// Safety limits used to be one set for every screen. A saved one carries over to each.
export const upgradeRules = (rules = {}) => Object.fromEntries(Object.entries(rules).flatMap(([id, v]) =>
  (id.startsWith('safety.') ? PAGES.map((page) => [`${page}.${id}`, v]) : [[id, v]])));

// What stays changed after putting one screen back to the original.
export const withoutPage = (rules, page) =>
  Object.fromEntries(Object.entries(rules).filter(([id]) => !id.startsWith(`${page}.`)));

// Writes defaults plus your changes into the live config the scanner reads.
export function applyRules(live, defaults, changed) {
  for (const f of FIELDS) holder(live, f)[f.key] = changed[f.id] ?? holder(defaults, f)[f.key];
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

const holds = (f, x, limit) => (f.op === 'max' ? x <= limit : x >= limit);

// Does a stored alert still fit your filters? Alerts saved without a number stay.
export function shows(signal, changed) {
  const facts = signal.facts ?? {};
  return FIELDS.every((f) => {
    const rule = changed[f.id];
    if (rule === undefined || !f.fact || f.section !== signal.lane) return true;
    if (facts[f.fact] === undefined) return true;
    if (f.key === 'minWallets' && facts.yours) return true; // your own wallet plus one other always counts
    return holds(f, facts[f.fact], rule);
  });
}
