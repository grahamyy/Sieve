export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const nowSec = () => Math.floor(Date.now() / 1000);

// Number or undefined. Missing data must never silently become 0.
export function num(v) {
  if (v === undefined || v === null || v === '' || typeof v === 'boolean') return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

export function flag(v) {
  if (v === true || v === 1 || v === '1' || v === 'yes' || v === 'true') return true;
  if (v === false || v === 0 || v === '0' || v === 'no' || v === 'false') return false;
  return undefined;
}

export const first = (...vals) => vals.find((v) => v !== undefined && v !== null);
export const toSec = (t) => (t > 1e12 ? Math.floor(t / 1000) : t);
export const pct = (x) => (x === undefined ? '?' : `${(x * 100).toFixed(x < 0.1 ? 1 : 0)}%`);
// A value next to its limit, with enough decimals that the two never print the same.
export function pctVs(value, limit) {
  let d = 0;
  while (d < 3 && (value * 100).toFixed(d) === (limit * 100).toFixed(d)) d++;
  return [`${(value * 100).toFixed(Math.max(d, value < 0.1 ? 1 : 0))}%`, `${+(limit * 100).toFixed(d)}%`];
}
export const usd = (x) => {
  if (x === undefined) return '?';
  if (x >= 1e6) return `$${(x / 1e6).toFixed(2)}M`;
  if (x >= 1e3) return `$${(x / 1e3).toFixed(1)}k`;
  return `$${x.toFixed(0)}`;
};

export const isMint = (s) => typeof s === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s);
export const IGNORED_MINTS = new Set([
  'So11111111111111111111111111111111111111112',
  'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
  'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB',
]);
